# Flying Hammer MAVLink 参数协议

应用固件通过 MAVLink 2 提供参数枚举、读取和修改。使用应用的 USB `usb_data`
CDC 接口或已启用的 MAVLink 串口。参数设置成功后立即保存 FRAM，再返回成功应答。
参数库的普通 `set()` 仍只修改 RAM；启动时读取配置的模块需要重启才能应用新值。

执行器可视化配置的参数表、端口限制和界面校验规则见
[执行器配置说明](../actuator-configuration.md)。
控制增益、限幅及运行时生效规则见 [控制调参说明](../control-parameters.md)。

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
| `offset` | uint32 | 文本、METADATA 或 VALUES 的字节偏移；其他操作必须为 0 |
| `parameter` | uint16 | LIST 时是从 0 开始的目录索引；READ/SET 时是稳定参数 ID |
| `target_system`、`target_component` | uint8 | 目标地址，默认均为 1 |
| `operation` | uint8 | 0=LIST，1=READ，2=SET，3=INFO，4=METADATA，5=SNAPSHOT，6=VALUES |
| `field` | uint8 | 要读取的字段；SET 只能为 VALUE |
| `type` | uint8 | SET 的参数类型；LIST/READ 填 0 |
| `length` | uint8 | SET 的完整数值长度；LIST/READ 填 0 |
| `data` | uint8[224] | SET 的完整数值，未用字节填 0；读取时全填 0 |

读取操作可将目标地址填 0 进行广播。SET 必须明确指定非零 system 和 component；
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
INFO、METADATA、SNAPSHOT、VALUES 是批量操作：请求的 `parameter`、`field`、`type`、
`length` 均为 0，`data` 全填 0。应答的 `parameter`、`type`、`element_count`、
`value_size` 为 0，`param_count` 仍携带参数数量。

## 快速下载全表

首次连接下载压缩静态元数据和一份完整当前值；以后静态元数据哈希相同时只刷新当前值。
每条链路仍然只需一个未完成请求，不要求并发请求或逐参数查询。

### 1. INFO：查询格式、长度和内容哈希

发送 `operation=3`、`offset=0`。成功应答的 `length=total_size=48`，data 布局为：

| 字节偏移 | 编码 | 含义 |
| --- | --- | --- |
| 0 | uint16，小端 | 元数据格式版本，目前为 1 |
| 2 | uint8 | 编码，1=gzip 压缩的 UTF-8 JSON |
| 3 | uint8 | 保留，为 0 |
| 4 | uint32，小端 | 压缩元数据的字节数 |
| 8 | uint32，小端 | 解压后的 JSON 字节数 |
| 12 | uint32，小端 | 完整当前值快照的字节数 |
| 16 | uint8[32] | **解压后 JSON 原始字节**的 SHA-256 |

上位机按格式版本和 SHA-256 缓存静态元数据。哈希覆盖参数定义、顺序和快照布局；
名称、说明、默认值、范围或布局改变都会使缓存失效。运行时数值不属于静态元数据，
每次连接都应刷新当前值。

### 2. METADATA：读取压缩静态元数据

缓存未命中时发送 `operation=4`，从 `offset=0` 开始。每条应答返回至多 224 字节，
`total_size` 为整个 gzip 数据长度。将下一次 offset 设为 `offset + length`，直到收齐。
任意缺失块都可按原 offset 重读，重试不会改变数据。offset 等于总长时返回长度 0；
超过总长返回 INVALID_REQUEST。

收齐后解压，核对 INFO 的 JSON 长度和 SHA-256，再解析 UTF-8 JSON。格式示例：

```json
{
  "format_version": 1,
  "value_size": 16,
  "parameters": [
    {
      "id": 1,
      "name": "control.gain",
      "type": 6,
      "count": 3,
      "value_size": 12,
      "offset": 0,
      "unit": "",
      "description": "Control gains",
      "default": [1, 1, 1],
      "minimum": [0, 0, 0],
      "maximum": [10, 10, 10],
      "norm_minimum": null,
      "norm_maximum": null
    }
  ]
}
```

示例省略了后续参数。`parameters` 的顺序与参数注册表一致，所有 `offset` 从 0 连续
排列，没有填充字节。字段含义如下：

- `id` 是稳定参数 ID；`type` 使用下文的 HAMMER_PARAM_TYPE 数值。
- `count`、`value_size` 与单项协议一致；`offset` 定位该参数在当前值快照中的字节位置。
- 数值默认值和上下限统一用数组表示，包括标量；BOOL 使用 JSON 布尔值。
- INT64/UINT64 的默认值和上下限使用**十进制字符串数组**，避免 JavaScript 等语言的
  JSON 数值精度丢失；例如 UINT64 默认值可为 `["18446744073709551615"]`。
- STRING 默认值是普通 JSON 字符串；BYTES 默认值是字节数值数组。
- 未定义的上下限、模长边界使用 `null`，名称、单位和说明是 UTF-8 字符串。
- 整型标量或数组参数可带可选 `enum` 对象：键为整数值的十进制字符串，值为显示名称。
  例如 `motor.dshot_rate` 的定义可以包含：

```json
"enum": {"150": "DShot150", "300": "DShot300", "600": "DShot600", "1200": "DShot1200"}
```

选项名称只用于显示；选择 DShot600 时，SET 仍按该参数的 UINT32 类型编码数值 600。
INT64/UINT64 的选项值在 IPC 和编辑器中仍保留十进制字符串，避免精度丢失。
此扩展不改变外层格式版本、参数 ID、快照布局或 SET 编码。

数组的每个元素共用同一份枚举。例如 `control.rc_map.mode_map` 为 UINT32[6]，
`enum` 将 0～5 映射到 Rate、Attitude、Altitude、Position、Onboard、Offboard；
上位机按元素提供选择，保存时仍一次发送完整的六个 UINT32，共 24 字节。
选项按单个元素的类型和字节宽度解释，不能要求参数 count=1 或用整个数组长度校验单个选项。
异常的可选枚举应局部诊断并保留数值读写，不影响其他参数和当前值快照；
参数类型、数组长度、字节布局和数值边界等必要校验仍然生效。

JSON 顶层可以包含与 `parameters` 同级的 `actuator_capabilities`，详见
[执行器输出能力](../actuator-configuration.md#6-输出硬件能力)。能力是只读定义，不分配参数 ID，
不参与参数计数、当前值快照或用户配置保存。能力内容变化会改变整个元数据 SHA-256。
解析器忽略未知的可选 JSON 字段；能力块缺失、版本不支持或内容无效不妨碍普通参数读写。

构建产物 `hammer_paramgen/<namespace>/parameters.metadata.json.gz` 与固件提供的 gzip
数据相同，可供上位机离线预置。不要将带生成器内部字段的 `parameters.json` 当作此格式。

### 3. SNAPSHOT / VALUES：下载一致的当前值

选择一个新的 `request_id`，发送 `operation=5`、`offset=0`。飞控在一个注册表锁下
复制全部当前值，并直接返回前至多 224 字节；`total_size` 是完整快照长度。

之后发送 `operation=6`，使用**同一个 request_id**，按 offset 读取剩余块。
应答长度、边界和补传规则与 METADATA 相同。所有块都来自同一次采集，即使下载期间
参数被其他模块或 shell 修改，也不会混入新的数值。数值编码与下文单项协议一致。
按元数据中的 `offset` 和 `value_size` 提取每个参数；数组元素连续排列。
批量快照可包含 225～256 字节的参数，即使其单项整值读写返回 TOO_LARGE。

每条链路保存一份快照，并绑定发送者 system/component 和 request_id：

- 重发同一 SNAPSHOT 请求会返回原快照的首块，不会重新采集，避免丢失首个应答后混用数据。
- VALUES 可读取任意 offset，包括 offset=0，用于补传。
- 刷新当前值时，使用**新的 request_id** 发起 SNAPSHOT；这会替换该链路的旧快照。
- 其他链路的快照互不影响。同链路另一个发送者创建新快照会替换原快照。
- 不匹配的发送者或 request_id 返回 STALE_SNAPSHOT。此时丢弃未完成的数据，使用新编号
  重新开始，不把新旧快照拼在一起。
- 快照保留到被替换或服务关闭；无需定时续期或显式释放。USB 断连本身不清除它。

通常全表刷新只需一次 INFO、首次的元数据块以及每次的快照块。首连的元数据可以预先
缓存，但当前值必须从本次连接的飞控读取。

目前 Flying Hammer 的 234 个参数生成 5,487 字节压缩元数据和 1,037 字节当前值，
分别需要 25 块和 5 块。包含 INFO，首次下载共 31 次请求，缓存命中后刷新共 6 次。
这是当前定义的构建统计，不是协议中的固定长度或 USB 实测耗时。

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

## 单项读写流程

1. 等待 HEARTBEAT，取得飞控 system/component。
2. 发送 LIST，parameter=0、field=NAME。取得 param_count、稳定 ID、类型和长度。
3. 按索引 1 到 param_count-1 继续枚举；按稳定 ID 用 READ 拉取 VALUE、DEFAULT 和说明等。
4. 修改时按类型编码完整数值，发送 SET；type 必须匹配，length 必须等于 value_size。
5. 收到 SET 的 OK 才显示“已保存”。应答 data 是这次提交的精确数值。

索引只用于当前固件的目录遍历；收藏或配置文件中保存稳定参数 ID，不能保存索引。
每条链路保持一个未完成请求。除同一 SNAPSHOT 的分块读取外，不同事务使用递增的
request_id。重新连接时继续之前的编号，
或选择新的编号起点，避免复用本次飞控运行中最近的 SET 编号。

读取的超时应按链路往返时间设置；USB CDC 可以从 200 ms 开始实测调整。
SET 包含 FRAM 保存，可从 2 秒开始设置重试间隔。超时均重发同一 request_id 和相同内容。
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
| 11 | STALE_SNAPSHOT | 丢弃未完成的值表，使用新 request_id 发起 SNAPSHOT |

## 固件实现

[`ParameterServer`](../applications/flying_hammer/app/src/mavlink/parameter_server.hpp)
是一个 `WorkItem`，实现集中在同名 `.cpp`。`Mavlink` 负责地址过滤和收发分发，
为参数服务提供独立的 4096 字节栈工作队列。接收回调只排队，存储 I/O 不占用
同时处理遥控输入的 normal 队列。请求队列固定容纳 4 条，无动态分配。

参数生成器额外提供 `<namespace/parameter_metadata.hpp>`，其中的压缩数据和哈希是只读
Flash 数据。只有使用该头文件的组件才会链接它；固件不执行压缩或解压。
`Mavlink` 显式持有每条链路一份完整值表的缓冲，大小由 `ValueStorageBytes` 决定，
无需为每个参数分配最大容量。快照和所有快照身份信息只由参数工作队列访问。

普通应答遇到本机 TX 队列忙时，在参数工作队列中保留同一应答，最多等待 100 ms，
每隔 1 ms 再尝试入队。不会重新执行 SET 或存储操作；关闭服务会结束等待。
永久链路错误或等待到期仍通过日志报告，线上丢包由上位机按原请求补传。
接收队列满时的 BUSY 应答保持不等待，接收回调不会被 TX 等待阻塞。

`ParameterRuntime` 提供已绑定 FRAM 的 `Persistence`，其生命周期覆盖 `Mavlink`。
`Persistence::SetAndCommit()` 在同一注册表锁下校验、修改并捕获待保存值，
释放注册表锁后执行 I/O。保存期间新的 RAM 修改会保留，并继续标记为未保存；
应答回显这次提交的快照，避免把后来修改的 RAM 值误报为已经保存。
本次保存不包含其他参数尚未保存的 RAM 修改。

`Mavlink::Shutdown()` 拒绝新请求，取消排队工作，等待正在进行的保存，然后关闭链路。
关闭是终止操作，实例不能再次启动。
