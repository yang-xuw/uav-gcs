# CDC 固件升级协议：上位机实现指南

当前使用 **FWUP v1，24 字节帧头**。上位机通过 USB CDC 串口发送二进制请求，
bootloader 应答后再发送下一条。最小升级流程是：

```text
GET_INFO → BEGIN → DATA ... → END → REBOOT
```

## 1. 连接设备与准备文件

- Flying Hammer bootloader 的 USB VID/PID 为 `cafe:1004`，产品名为
  `Flying Hammer Bootloader`。这个 VID/PID 也用于旧 Flying，连接后用
  `GET_INFO.target_id` 区分；Flying Hammer 为 **1919**，硬件版本为 **1**。
- 串口可沿用 `fwtool.py` 的设置：115200、8N1、无流控，实际数据经 USB 传输。
  使用 bootloader 的 CDC 端口，应用运行时的 Shell/MAVLink 端口不提供该协议。
- 有 VBUS 时，Flying Hammer 从启用 USB 起等待 **3 秒**。上位机应提前选好文件、
  监听设备出现，复位设备后立即打开端口并发送 `GET_INFO`。有效握手会保持升级模式；
  仅枚举或打开串口不会延长窗口。无有效固件时，恢复模式不设启动超时。
- 跟踪运行中的设备时，上位机在复位前读取已选串口的 USB 身份。Windows 使用同一
  物理 USB 连接位置，缺少位置时使用两种模式都提供的 USB 序列号。复位期间保持设备
  使用原 USB 连接。该连接上新出现的端口逐个用 `GET_INFO` 确认，不依赖 VID/PID。
  [Windows USB 位置路径说明](https://learn.microsoft.com/en-us/windows-hardware/drivers/install/locationpath-registry-subkey)
- 上传构建生成的 `flying_hammer_app.pkg`。文件分成 `header = file[0:512]` 和
  `body = file[512:]`；包头原样交给 `BEGIN`，正文通过 `DATA` 发送。
  H743 正文开头含向量表前的对齐填充，**必须保留**。

包头中的常用字段如下，偏移从 `.pkg` 文件起点计算，多字节整数均为小端：

| 偏移 | 字节数 | 字段 |
| ---: | ---: | --- |
| 0 | 4 | ASCII `FWPK` |
| 4 | 2 | 包格式版本，当前为 1 |
| 6 | 2 | 包头长度，当前为 512 |
| 12 | 4 | `target_id` |
| 16 | 4 | 最低硬件版本，含边界 |
| 20 | 4 | 最高硬件版本，含边界 |
| 24 | 8 | 固件版本 |
| 32 | 4 | 正文长度 `N`，应等于文件长度减 512 |
| 36 | 4 | 正文 CRC32 |
| 48 | 32 | 正文 SHA-256 原始字节 |
| 508 | 4 | 包头前 508 字节的 CRC32 |

上传前校验文件长度、CRC32、SHA-256，并将目标 ID、硬件范围、正文大小与设备信息
比较。完整的包头合法性检查可参考 [`fwtool.py` 的 `load_package()`](../scripts/fwtool.py)。
设备也会校验；默认拒绝低于已安装固件的版本，同版本不同内容允许更新。

## 2. 帧格式与 CRC

以下偏移从 **FWUP 帧起点**计算；整数都按小端编码。没有换行、转义或额外结束符。

| 偏移 | 字节数 | 字段 | 含义 |
| ---: | ---: | --- | --- |
| 0 | 4 | magic | ASCII `FWUP`，即 `46 57 55 50` |
| 4 | 1 | version | 固定为 1 |
| 5 | 1 | command | 请求命令；应答为请求命令 `OR 0x80` |
| 6 | 2 | payload_size | 本帧数据区长度，不含 24 字节帧头 |
| 8 | 4 | sequence | 请求序号，应答原样回显 |
| 12 | 4 | transfer_id | 升级会话 ID，规则见命令表 |
| 16 | 4 | payload_crc32 | 本帧完整数据区的 CRC32；空数据区为 0 |
| 20 | 4 | header_crc32 | 帧头前 20 字节，即 `[0:20]` 的 CRC32 |
| 24 | payload_size | payload | 本帧数据区 |

CRC 使用 **CRC-32/ISO-HDLC（IEEE）**：反射多项式 `0xEDB88320`，初值和最终异或值
均为 `0xFFFFFFFF`，输入/输出反射；等价于 Python `zlib.crc32(data)`。
校验向量：`CRC32("123456789") = 0xCBF43926`。CRC 结果也按小端写入帧。

CDC 是字节流，一次读取可能只有半帧，也可能有多帧。接收端先缓存数据并找到 `FWUP`，
凑齐 24 字节后检查帧头 CRC，再按长度接收数据区并检查其 CRC。
帧头不可信时逐字节重新找帧；合法帧头的数据区按长度消费。
当前应答数据区最多 144 字节。校验应答版本、命令、序号及会话 ID，忽略不匹配的旧应答。

## 3. 命令与通用应答

| 命令 | 请求值 / 应答值 | 请求 transfer_id | 请求数据区 |
| --- | --- | --- | --- |
| GET_INFO | `0x01` / `0x81` | 0 | 空 |
| BEGIN | `0x02` / `0x82` | 0 | `.pkg` 的完整 512 字节包头 |
| DATA | `0x03` / `0x83` | BEGIN 返回的 ID | `uint32 offset` + `n` 字节正文 |
| END | `0x04` / `0x84` | 当前 ID | 空 |
| ABORT | `0x05` / `0x85` | 当前 ID | 空 |
| REBOOT | `0x06` / `0x86` | 当前 ID；从未开始过升级时为 0 | 空 |

`DATA.offset` 从 **正文起点**计算，不包含 512 字节包头，也不是 Flash 地址。
`1 <= n <= GET_INFO.maximum_chunk_size`，当前默认最大值为 **1024**，不含 4 字节 offset。
因此默认最大 DATA 帧为 `24 + 4 + 1024 = 1052` 字节。
数据区 CRC 覆盖 **offset 和正文数据一起组成的全部字节**。

例如第一块发送 `LE32(0) + file[512:1536]`，其成功应答的 `next_offset` 应为 **1024**。
块大小不需要按 Flash 写入粒度对齐，最后一块直接发送剩余字节。

所有应答的数据区都以以下 12 字节开头，偏移从 **应答数据区起点**计算：

| 偏移 | 类型 | 字段 | 含义 |
| ---: | --- | --- | --- |
| 0 | uint32 | status | 本条命令的结果，0 表示成功 |
| 4 | uint32 | state | 设备升级状态 |
| 8 | uint32 | next_offset | 已接收的正文长度，也是下一块应发送的 offset |

普通应答的数据区为 12 字节。**GET_INFO 成功应答为 144 字节，失败应答仍为 12 字节**，
应先检查 `status`，再解析扩展字段。
GET_INFO/BEGIN 应答帧头返回当前/分配的 `transfer_id`；其他命令应答回显请求 ID。
只有成功的 BEGIN 返回的非零 ID 才能用于后续 DATA/END。

状态编号：`0 IDLE`、`1 WAITING`、`2 RECEIVING`、`3 ERASING`、`4 WRITING`、
`5 VERIFYING`、`6 SUCCESS`、`7 ERROR`。DATA 成功以 `status=0` 且 `next_offset`
符合预期为准，其 `state` 可能处于不同写入阶段。

## 4. GET_INFO 字段

以下偏移仍从 **应答数据区起点**计算，不含帧头；前 12 字节为上面的通用应答。

| 偏移 | 字节数 | 字段 | 用途 |
| ---: | ---: | --- | --- |
| 12 | 4 | target_id | 核对产品 |
| 16 | 4 | hardware_revision | 核对硬件版本 |
| 20 | 4 | bootloader_version | Bootloader 版本 |
| 24 | 4 | flags | bit0：有有效固件；bit1：有未完成升级 |
| 28 | 4 | payload_capacity | 可接收的正文最大长度 |
| 32 | 4 | maximum_chunk_size | 每条 DATA 的正文数据上限 |
| 36 | 4 | flash_write_alignment | Flash 写入粒度，主机无需据此补齐数据 |
| 40 | 4 | active_source | 0 无来源，1 文件，2 CDC，3 MSC |
| 44 | 4 | boot_session_id | 本次启动的诊断 ID |
| 48 | 4 | transfer_id | 当前会话 ID，应与应答帧头一致 |
| 52 | 4 | active_payload_size | 本次升级的正文长度 |
| 56 | 8 | active_firmware_version | 本次升级的固件版本 |
| 64 | 32 | active_payload_sha256 | 本次升级的正文 SHA-256 原始字节 |
| 96 | 4 | installed_payload_size | 已安装固件的正文长度 |
| 100 | 4 | reserved | 当前为 0 |
| 104 | 8 | installed_firmware_version | 已安装固件的版本 |
| 112 | 32 | installed_payload_sha256 | 已安装固件的正文 SHA-256 原始字节 |

`installed_*` 仅在 flags bit0 为 1 时有效。`active_*` 在升级中和 `state=6` 时有效；
提交成功后 flags bit1 会清零，`active_*`、会话 ID 和完成偏移仍保留。
`boot_session_id` 仅供诊断；能否续传以重新 GET_INFO、BEGIN 的结果为准。

## 5. 上位机升级流程

1. **GET_INFO**：握手，核对产品、硬件范围、容量，读取块大小。每台设备只保留一个
   未完成请求；升级时的状态查询也应排在上一个应答之后。
2. **BEGIN**：发送原始 512 字节包头，检查 `status=0`、ID 非零和
   `0 <= next_offset <= N`，保存 ID，并从该偏移发送正文。BEGIN 本身不擦除 Flash。
3. **DATA 循环**：发送 `LE32(offset) + body[offset:offset+n]`。收到成功应答后，
   检查 `next_offset == offset+n`，再推进 offset。以 `next_offset/N` 显示传输进度。
4. **END**：全部正文发送完成后，用当前 ID 发送空数据区。
   只有收到 **`status=0, state=6, next_offset=N`**，才表示固件已校验并提交成功。
   DATA 的应答可能对应尚在 RAM 中的尾块，传输进度 100% 后仍需等待 END。
5. **REBOOT**：确认提交成功后，用当前 ID 发送空数据区。收到成功应答后关闭升级连接，
   等待应用启动。Flying Hammer 重启后有 VBUS 时仍会等待 3 秒；此时应停止自动握手，
   让启动窗口正常超时。

Flash 擦除、写入和最终校验同步执行，没有主动进度推送。需要查看阶段时，
在请求完成后发送 GET_INFO；不要在等待 DATA/END 的过程中并发查询。

## 6. 超时、续传和取消

| 情况 | 上位机处理 |
| --- | --- |
| 等待应答 | 与现有工具一致：GET_INFO/ABORT/REBOOT 用 2 秒，BEGIN/DATA/END 用 30 秒 |
| 短暂枚举 | 跟踪模式用一次短时 GET_INFO 探测，未应答时继续枚举。相同端口的下一次探测至少间隔 600 ms |
| 超时、短写或协议损坏 | 停发至少 600 ms，再原样重发同一请求，含相同 sequence；总共最多尝试 3 次 |
| 收到旧应答 | 检查 sequence、command 和 ID 后丢弃，继续等待当前请求的应答 |
| CDC 断线后重连 | GET_INFO，再用同一个包头 BEGIN，采用返回的 ID 与 next_offset |
| 设备复位或掉电 | 会话和续传缓存已丢失；重新 GET_INFO、BEGIN，从设备返回的偏移开始 |
| END 应答丢失 | 重发 END，或查询 GET_INFO 核对成功状态及该包的长度、版本、SHA-256 |
| REBOOT 应答丢失 | 保留“固件已提交”的结果，单独报告“重启确认丢失”；不要据此判定写入失败 |

设备在接收空闲 **500 ms** 后丢弃半帧，这不会取消升级；重试前的 600 ms 留出了解析器
复位时间。sequence 可从 1 递增并按 uint32 回绕，重连后可重新计数；它只匹配应答，
实际续传依靠 `transfer_id` 和 offset。

同一会话中，重复 BEGIN 必须携带完全相同的 512 字节包头；重复 DATA 仅允许重发最近
一块，并核对其 offset、长度和数据 CRC。不要并发或乱序发送 DATA。
断线保留会话的前提是设备继续供电且没有复位；单槽升级没有旧固件回滚。

取消未完成升级时发送 **ABORT + 当前 ID**。擦除前取消可保留原固件，擦除后取消不会
恢复原固件，需要重新上传。重复 ABORT 可接受，但成功提交后 ABORT 返回 INVALID_STATE。
未完成会话使用不同包头 BEGIN 会返回 BUSY，可先显式 ABORT；已经提交的会话需先 REBOOT。
取消后若要退出恢复模式，可根据 GET_INFO 确认是否仍有有效固件，再发送 REBOOT。

END 不自动重启，提交成功后拔线也不重启。设备接受 REBOOT 后，会在应答进入 UART
发送队列后预留约 200 ms 再复位；这不保证主机已经收到应答。

| status | 名称 | 含义或处理 |
| ---: | --- | --- |
| 0 | OK | 成功 |
| 1 | PROTOCOL_ERROR | 帧协议或 CRC 错误，可按重试规则重发 |
| 2 | INVALID_COMMAND | 命令不支持 |
| 3 | INVALID_PAYLOAD | 数据区长度、内容或请求参数不合法 |
| 4 | INVALID_STATE | 当前状态不允许，例如未收全就 END、升级中 REBOOT |
| 5 | BUSY | 另一包占用会话，或已提交/已请求重启 |
| 6 | INVALID_FIRMWARE | 包头非法、格式不支持或超过槽位容量 |
| 7 | POLICY_REJECTED | 目标、硬件版本不匹配，或版本降级被拒绝 |
| 8 | FLASH_ERROR | Flash 更新失败，当前未完成会话终止 |
| 9 | VERIFY_ERROR | END 校验/提交失败，当前未完成会话终止 |
| 10 | OFFSET_ERROR | 偏移不匹配，检查范围后按 next_offset 校准；限制校准次数 |
| 11 | INTERNAL_ERROR | 设备内部错误，停止并报告 |
| 12 | STALE_SESSION | ID 已过期，重新 GET_INFO、BEGIN 获取会话 |
| 13 | DATA_CONFLICT | 重发的最近一块数据不一致，停止并检查所选文件和缓存 |

收到明确的业务错误时按错误处理；上述自动重试针对传输错误。
帧头 CRC 错误可能没有应答；帧头可信但数据区 CRC 错误会返回 PROTOCOL_ERROR。

## 7. 编码示例与联调

下面的 Python 函数展示编码顺序，可对照移植到上位机语言：

```python
import struct
import zlib


def build_frame(command, sequence, transfer_id=0, payload=b""):
    prefix = struct.pack(
        "<4sBBHIII", b"FWUP", 1, command, len(payload),
        sequence, transfer_id, zlib.crc32(payload),
    )
    return prefix + struct.pack("<I", zlib.crc32(prefix)) + payload


print(build_frame(0x01, 1).hex(" "))  # GET_INFO，sequence=1，ID=0
```

该请求的完整 24 字节为：

```text
46 57 55 50 01 01 00 00 01 00 00 00
00 00 00 00 00 00 00 00 27 4d 8f 1c
```

已有完整主机实现为 [`scripts/fwtool.py`](../scripts/fwtool.py)，可用它先联调设备：

```sh
scripts/zephyr-env python scripts/fwtool.py status --port /dev/ttyACM0
scripts/zephyr-env python scripts/fwtool.py upload \
  build/applications/flying_hammer/app/h743-v1c/flying_hammer_app.pkg --port /dev/ttyACM0
```

产品构建/烧录见 [Flying Hammer bootloader](../applications/flying_hammer/bootloader/README.md)，
完整共享设计见 [firmware-update.md](firmware-update.md)。
