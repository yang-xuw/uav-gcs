# Flying Hammer MAVLink 参数协议

应用固件通过 MAVLink 2 提供参数枚举、读取和修改。使用应用的 USB `usb_data`
CDC 接口或已启用的 MAVLink 串口。参数设置成功后立即保存 FRAM，再返回成功应答。
参数库的普通 `set()` 仍只修改 RAM；启动时读取配置的模块需要重启才能应用新值。

协议定义在
[`development.xml`](development.xml)。
上位机应从同一个 XML 生成编解码代码；MAVLink 会重排字段并裁剪尾部零字节，
不要把 XML 中的顺序直接当作线上的字节布局。参见
[MAVLink 消息定义说明](https://mavlink.io/en/guide/define_xml_element.html)和
[序列化说明](https://mavlink.io/en/guide/serialization.html)。
这两个消息使用产品私有 ID，未申请全局分配；不会自动兼容通用地面站的标准参数面板。

## 消息

| ID | 名称 | 方向 |
| --- | --- | --- |
| 200000 | `HAMMER_PARAM_REQUEST` | 上位机 → 飞控 |
| 200001 | `HAMMER_PARAM_RESPONSE` | 飞控 → 上位机 |

请求字段：

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `request_id` | uint32 | 事务编号，应答原样返回；与 MAVLink 帧序号不同 |
| `offset` | uint32 | 文本字段的字节偏移；数值和 SET 必须为 0 |
| `parameter` | uint16 | LIST 时是从 0 开始的目录索引；READ/SET 时是稳定参数 ID |
| `target_system`、`target_component` | uint8 | 目标地址，默认均为 1 |
| `operation` | uint8 | 0=LIST，1=READ，2=SET |
| `field` | uint8 | 要读取的字段；SET 只能为 VALUE |
| `type` | uint8 | SET 的参数类型；LIST/READ 填 0 |
| `length` | uint8 | SET 的完整数值长度；LIST/READ 填 0 |
| `data` | uint8[224] | SET 的完整数值，未用字节填 0；读取时全填 0 |

LIST/READ 可将目标地址填 0 进行广播。SET 必须明确指定非零 system 和 component；
广播 SET、发给其他设备的请求会被忽略。

应答原样返回 `request_id`、`operation`、`field`、`offset`，通过收到请求的链路发回，
`target_system`、`target_component` 指向请求帧的发送者。其余字段：

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `result` | uint8 | 结果码，见下表 |
| `param_count` | uint16 | 目录总数；LIST 越界的 NOT_FOUND 应答也携带总数 |
| `parameter` | uint16 | 解析后的稳定参数 ID；未解析到参数时为 0 |
| `type` | uint8 | 参数数值类型 |
| `element_count` | uint16 | 数组元素数量；字符串为缓冲容量 |
| `value_size` | uint16 | 完整数值所占字节数 |
| `total_size` | uint32 | 当前请求字段的完整字节数 |
| `length` | uint8 | 本条应答中有效 data 字节数 |
| `data` | uint8[224] | 请求字段的数据，或 SET 所提交的值 |

`type`、`element_count`、`value_size` 始终描述参数本身。
例如读取 DESCRIPTION 时，data 是 UTF-8 说明文字，type 仍可能为 UINT32。
错误应答中的元数据可能不完整；上位机先判断 `result`，再解释数据。

## 读取字段和数值编码

| field | 枚举后缀 `HAMMER_PARAM_FIELD_*` | data 内容 |
| --- | --- | --- |
| 0 | VALUE | 当前 RAM 数值 |
| 1 | NAME | UTF-8 参数名称，不含终止符 |
| 2 | UNIT | UTF-8 单位，不含终止符；可为空 |
| 3 | DESCRIPTION | UTF-8 说明，不含终止符；可为空 |
| 4 | DEFAULT | 默认数值，编码与 VALUE 相同 |
| 5 | MINIMUM | 每个元素的下限，编码与 VALUE 相同 |
| 6 | MAXIMUM | 每个元素的上限，编码与 VALUE 相同 |
| 7 | NORM_LIMITS | 两个小端 float32，依次为向量模长下限和上限 |

未定义的范围返回 NO_FIELD，不用零代替。名称、单位和说明可以分页：从 offset=0
开始，下一次请求的 offset 为上次的 `offset + length`，直到等于 `total_size`。
偏移是 UTF-8 字节偏移；收齐后再解码文本。

| type | 枚举后缀 `HAMMER_PARAM_TYPE_*` | 单元素编码 |
| --- | --- | --- |
| 1 | BOOL | 1 字节，只允许 0 或 1 |
| 2 | INT32 | 4 字节，小端补码 |
| 3 | UINT32 | 4 字节，小端无符号整数 |
| 4 | INT64 | 8 字节，小端补码 |
| 5 | UINT64 | 8 字节，小端无符号整数 |
| 6 | FLOAT32 | 4 字节，小端 IEEE 754 binary32 |
| 7 | BYTES | 原始字节 |
| 8 | STRING | 固定容量缓冲，必须包含 NUL 终止符，剩余字节填 0 |

数组按元素顺序紧密排列。例如 float32[3] 一次读写 12 字节。
数值整值传输，最大 224 字节；目前 Flying Hammer 最大参数为 28 字节。
参数库支持的 225～256 字节数值仍可本地使用，但本服务对其整值读写返回 TOO_LARGE。
这个限制是固定消息容量，没有增加配置项或分片写入状态。

## 上位机流程

1. 等待 HEARTBEAT，取得飞控 system/component。
2. 发送 LIST，parameter=0、field=NAME。取得 param_count、稳定 ID、类型和长度。
3. 按索引 1 到 param_count-1 继续枚举；按稳定 ID 用 READ 拉取 VALUE、DEFAULT 和说明等。
4. 修改时按类型编码完整数值，发送 SET；type 必须匹配，length 必须等于 value_size。
5. 收到 SET 的 OK 才显示“已保存”。应答 data 是这次提交的精确数值。

索引只用于当前固件的目录遍历；收藏或配置文件中保存稳定参数 ID，不能保存索引。
每条链路保持一个未完成请求。使用递增的 request_id，重新连接时继续之前的编号，
或选择新的编号起点，避免复用本次飞控运行中最近的 SET 编号。

若应答超时，可从 2 秒开始设置上位机重试间隔，重发同一 request_id 和相同内容。
BUSY 也重试原请求。不同请求必须使用新编号。
服务保留每条链路最后一次已执行 SET 的结果，并校验发送者 system/component：
丢失应答后的重试只重发结果，不重新设置或写存储。同一编号换成其他 SET 内容会被拒绝。
同一链路由一个上位机顺序操作；开始后续 SET 后，不再重放旧请求。
缓存保留到服务关闭，断开 USB 本身不会清除缓存。

保存失败后 RAM 可能已更新，但没有持久化成功保证。服务会缓存这次失败应答；
处理错误后，需要再次尝试保存时使用**新的 request_id**。
若上位机完全收不到应答，不能据此断言写入失败，应恢复连接后读取并核实。

## 结果码

| result | 枚举后缀 `HAMMER_PARAM_RESULT_*` | 处理方式 |
| --- | --- | --- |
| 0 | OK | 读取成功，或指定 SET 数值已保存 |
| 1 | NOT_FOUND | 参数 ID 不存在或索引越界 |
| 2 | INVALID_REQUEST | 字段、长度、偏移或编号复用有误 |
| 3 | TYPE_MISMATCH | SET 类型与定义不符 |
| 4 | OUT_OF_RANGE | 范围、模长、NaN、BOOL 或字符串终止符校验失败 |
| 5 | NOT_READY | 参数注册表或持久化服务尚未就绪；未应用 SET |
| 6 | STORAGE_ERROR | RAM 已接受值，存储失败；data 回显提交值 |
| 7 | TOO_LARGE | 完整数值超过 224 字节 |
| 8 | BUSY | 请求队列已满，稍后重试 |
| 9 | UNSUPPORTED | 不支持的操作码 |
| 10 | NO_FIELD | 未定义所请求的边界 |

## 固件实现

[`ParameterServer`](../applications/flying_hammer/app/src/mavlink/parameter_server.hpp)
是一个 `WorkItem`，实现集中在同名 `.cpp`。`Mavlink` 负责地址过滤和收发分发，
为参数服务提供独立的 4096 字节栈工作队列。接收回调只排队，存储 I/O 不占用
同时处理遥控输入的 normal 队列。请求队列固定容纳 4 条，无动态分配。

`ParameterRuntime` 提供已绑定 FRAM 的 `Persistence`，其生命周期覆盖 `Mavlink`。
`Persistence::SetAndCommit()` 在同一注册表锁下校验、修改并捕获待保存值，
释放注册表锁后执行 I/O。保存期间新的 RAM 修改会保留，并继续标记为未保存；
应答回显这次提交的快照，避免把后来修改的 RAM 值误报为已经保存。
本次保存不包含其他参数尚未保存的 RAM 修改。

`Mavlink::Shutdown()` 拒绝新请求，取消排队工作，等待正在进行的保存，然后关闭链路。
关闭是终止操作，实例不能再次启动。
