# Flying Hammer 日志下载接入

使用标准 [MAVLink FTP](https://mavlink.io/en/services/ftp.html)，通过 MAVLink 2
`FILE_TRANSFER_PROTOCOL`（消息 ID **110**）完成请求和应答。日志目录为
`@MAV_LOG`，文件格式为 HLG。

## 封包

`target_network=0`，`target_system/component` 填飞控地址（默认 `1/1`）。
应答的目标地址为请求方的 system/component。一次下载保持上位机地址和链路不变，
请求串行发送；飞控同时只允许打开一个文件。

`payload[251]` 的布局如下，多字节整数均为小端；未使用字段填零。
使用 MAVLink 生成的解码器补齐 MAVLink 2 裁掉的尾部零字节。

| 字节偏移 | 字段 | 类型 / 含义 |
| --- | --- | --- |
| 0～1 | `seq_number` | uint16，FTP 序号，独立于 MAVLink 帧序号 |
| 2 | `session` | uint8，打开文件前填 0，之后使用 Open 应答返回值 |
| 3 | `opcode` | uint8，操作码；应答为 ACK=128 或 NAK=129 |
| 4 | `size` | uint8，有效 data 长度；读请求中表示期望读取长度 |
| 5 | `req_opcode` | uint8，请求填 0；应答中为原请求操作码 |
| 6 | `burst_complete` | uint8，请求填 0；1 表示本批读取结束 |
| 7 | `padding` | uint8，填 0 |
| 8～11 | `offset` | uint32，目录条目偏移或文件字节偏移 |
| 12～250 | `data` | 最多 239 字节 |

路径直接放入 `data`，`size` 填路径字节数，不含结尾 `\0`。

## 操作流程

| 操作 | opcode | 请求 / 应答 |
| --- | --- | --- |
| 列目录 `ListDirectory` | 3 | `data="@MAV_LOG"`、`offset=0`；解析 ACK 的条目后，按收到的条目数增加 offset，再请求下一页 |
| 打开 `OpenFileRO` | 4 | `data="@MAV_LOG/000001.hlg"`；ACK 返回 session，`size=4`，data 为 uint32 文件总字节数 |
| 批量读 `BurstReadFile` | 15 | 使用返回的 session，`offset` 为起始字节，`size=239`；请求 data 填零 |
| 补读 `ReadFile` | 5 | 同上，指定缺失区域的 offset 和长度（1～239）；一个 ACK 返回一块数据 |
| 关闭 `TerminateSession` | 1 | 使用当前 session；成功打开后，无论下载完成、取消或失败都关闭会话 |
| 删除 `RemoveFile` | 8 | `data` 为完整虚拟路径；先关闭这个文件的下载会话，ACK 表示删除成功 |

目录 ACK 在 `data[0:size]` 中包含多个 `\0` 分隔条目。
例如 `F000001.hlg\t1329101\0`（转义表示）：`F` 为文件，制表符后为十进制字节数。
直接使用列表中的文件名；扩展名可能是 `.hlg` 或 `.HLG`。
列目录收到 **NAK / EOF=6** 表示正常结束，第一页即 EOF 表示没有可列出的日志。

**Burst 的第一包 ACK 就包含文件数据，没有单独的长度 ACK。**
每批最多 32 包，按每包的 `offset` 将 `data[0:size]` 写入本地文件，不逐包发送 ACK。
`burst_complete=1` 仅表示本批结束；补齐缺口后，从下一未接收字节继续请求。
收齐 `[0, 文件总字节数)` 才算下载完成，进度按唯一已接收字节数计算。

## 超时与限制

- 普通应答序号为请求序号 +1；burst 从请求序号 +1 逐包递增，uint16 回绕。
  新请求使用新序号；重发同一请求时保留原序号和全部内容。
- 建议 1 秒超时、最多重试 3 次。burst 丢包或超时按 offset 补读，重复包按偏移覆盖。
- NAK 的 `size=1`，`data[0]` 为错误码：1=失败（含 SD I/O 错误），3=长度无效，
  4=会话无效，5=会话占用，6=EOF，7=操作不支持，9=文件受保护，10=文件不存在。
  读取时提前遇到 EOF，仍需检查是否收齐文件。
- 正在记录的文件不出现在列表中，也不能打开或删除；停止记录后刷新列表。
- `ResetSessions`（2）会关闭会话并清空所有客户端槽位，仅用于恢复，正常结束用
  `TerminateSession`。当前没有 `CalcFileCRC32`（14），收到 NAK=7 时不要循环重试。

下载后按 [HLG v1](../src/lib/hlg/hlg-v1.md) 解析并检查内嵌 CRC；参考读取脚本：

```sh
python3 scripts/hlg/read.py 000001.hlg
```
