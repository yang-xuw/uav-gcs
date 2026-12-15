# 架构与状态归属

本文面向维护这个工程的开发者。建议先理解一次数据接收和一次会话关闭，再阅读协议或 UI 的具体实现。

## 一次数据接收

```mermaid
flowchart TD
    Transport[Transport 读取字节和 peer] --> Worker[SessionWorker]
    Worker --> Parser[ProtocolAdapter]
    Parser --> Output[通用遥测 + ProtocolEvent + 待发送帧]
    Output --> Events[SessionEmitter 补齐来源与连接代次]
    Events --> Listener[useSessionEvents 过滤旧连接事件并批处理]
    Listener --> Store[按职责拆分的 Zustand reducers]
    Store --> UI[React 面板]
    Store --> Ack[应用后确认 / 超限拒绝]
    Ack --> Credits[EventDelivery 归还额度或停止 worker]
    Credits --> Events
    Archive[UGS 归档恢复] --> Store
```

`Transport` 只处理字节和通信端点。串口/TCP Client 是单流来源；TCP Server/UDP 能返回 peer 标识。worker 为每个 peer 保留独立解析器，避免不同设备的半包互相拼接。

`ProtocolAdapter` 解析协议，输出通用消息、数值通道、日志，以及参数/远程日志/Shell 字节等业务事件。MAVLink 的参数、目录、下载、删除、文件管理和 Shell 分别放在 `protocol/mavlink/`。协议模块不依赖 React 或 Tauri 事件发送。MAVLink 帧在反序列化前验证 v1/v2 CRC，坏帧不会进入遥测状态。

Vehicle Logs 根据已确认的设备类型选择协议：Hammer 使用 `protocol/mavlink/ftp/` 的目录分页、串行请求及 burst 下载，PX4 使用原有 LOG 消息。两者共用偏移缺口统计、本地临时文件和进度事件。FTP 按目录中的原始名称操作 `@MAV_LOG`，UI 的 `logId` 仅用于关联目录项，不代表飞控文件编号。打开后固定设备地址和 FTP session；收齐字节并确认关闭后才发布完成事件。前端命令保留连接代次和 peer，目录及进度保留 system/component；断开时中止任务并清理临时文件，不能将旧目录项的本地路径复用给另一设备或文件。

HLOG 的 `schema.rs` 解析内嵌格式，并为每个数值字段一次生成通道键；解析器分批输出全部数值样本，最终消息摘要在文件结束时由各类记录的最新值生成；`messages.rs` 按需读取原始消息详情。ULG 的 `schema.rs` 负责嵌套字段解码，`layout.rs` 为每个订阅一次展开嵌套格式、生成通道键与飞行概览派生通道，之后每条记录只读取数值；无法按布局读取的记录（截断、未知嵌套类型等）交给 `messages.rs` 的精确解码，由其报告原因。最新记录保存原始字节，文件结束时以精确解码生成消息摘要。`flight.rs` 以声明式表格描述派生通道，两条路径共用。HLG 的 `layout.rs` 在 schema 校验后为每个主题一次展开嵌套类型，记录各标量的偏移、通道键和单位；加载、历史查询和文件结束摘要共用这份布局，每条记录只读取数值，不再逐条生成消息。解析器按通道分组输出采样（`protocol/samples.rs`），事件边界无需再逐点分组。Bootloader 的 `wire.rs`、`detection.rs`、`flash.rs` 分别负责线协议、发现设备、刷写流程。

`session/events.rs` 是事件边界：在这里补上 session/peer 标识、给通道和消息键加来源前缀、批量发送。通用 worker 不需要知道参数表或日志目录的字段。数值采样在这里按通道分组，由 `session/sample_frame.rs` 编码为二进制帧；文件加载时 `file_source.rs` 先合并相邻的解析批次，使每帧接近 64K 个采样。

## 一次连接或关闭

组件调用 `services/sessionActions.ts`，由这个服务协调后端命令与前端状态。组件负责确认框、按钮状态和 Toast。

- 创建：后端确认创建成功，再添加前端会话定义。
- 连接：前端显示过渡状态，后端确认 transport/解析器就绪后发送连接状态。
- 关闭：等待 worker 完成断开，再删除后端定义和前端数据。清理失败时保留会话，便于重试。
- 文件加载：在读取块和解析器排空批次之间检查取消，不等到 EOF 才处理关闭。

Rust 管理器负责定义和 worker 注册；worker 独占 transport、解析器与命令接收端。定义与 worker 注册的锁顺序为“定义 → worker”。等待协议命令结果时不持有管理器锁，也不阻塞 Tauri 主线程。

前端收到生命周期事件时，先提交此前排队的数据批次，再改变状态。这样 `ready` 对应前面的采样已经进入 Store，重新加载也不会把旧批次追加到已清空的缓存。所有事件 reducer 忽略已经删除的会话。关闭期间拒绝重新连接，重复关闭共用同一次清理；较早的异步操作失败不会覆盖后来操作的状态。

所有会话事件经同一个有序的 Tauri Channel 发送：页面启动时 `SessionBridge` 调用一次 `subscribe_session_events`，页面重载后的新订阅替换旧订阅，并释放旧页面无法确认的额度。Tauri 事件会把 JSON 作为脚本在 WebView 主线程执行，大文件的逐点对象因此非常慢；Channel 让大载荷经 IPC 协议传输，并按发送顺序交付 JSON 与二进制消息，`ready` 等状态仍排在之前的采样之后。JSON 事件的信封为 `{ sessionId, generation, name, payload, deliveryId? }`。`session-channel-samples` 是二进制帧，头部携带同样的会话、代次、确认 ID 和 peer，随后按通道存放小端 Float64 时间戳/值对，布局见 `sample_frame.rs`；`services/channelSampleFrame.ts` 解码后由 `ChannelSampleBuffer.appendNumeric` 直接复制进数值块，不为每个采样创建对象。采样批次除 16 ms 定时提交外，累计达到原生单 worker 确认窗口一半（256K 个采样）时立即提交并确认，文件加载不必每个窗口等待定时器。`generation` 来自后端 worker ID；前端拒绝旧代次事件，接收新代次前提交已有批次。非状态事件的 `deliveryId` 用于应用后确认，约束后端到前端的积压；旧事件也归还额度。原始帧 ID 包含代次，保留跨连接历史时不会重号。`lifecycleState.ts` 集中定义开始、停止和删除时的清理规则；删除覆盖从初始状态派生的全部会话映射。

## 三种会话来源

| 来源 | 数据在哪里 | 后端 worker | 可发送命令 |
| --- | --- | --- | --- |
| Live | 持续接收，前端保留有界历史 | 有 | 连接成功后可以 |
| 日志文件 | Rust 解析文件，前端保留全部数值样本 | 有 | 不可以 |
| UGS 归档 | 直接恢复前端快照 | 无 | 不可以 |

`models/sessionSource.ts` 集中判断来源。归档虽然使用文件路径，也不应触发连接或索引查询。例如由 HLOG 保存的 UGS 使用快照里的样本，不向不存在的文件 worker 请求数据。

协议的 `sourceKind`、文件扩展名和 `messageHistory` 能力由 Rust 注册表提供。创建会话窗口、文件选择器和消息面板读取这些信息。

## 日志消息历史

ULG、HLOG、HLG 共用 `protocol/message_history.rs` 的记录索引，按消息键保存原始微秒时间戳和文件偏移。解析完成后，仅对发生乱序的消息类型排序；相同时间戳按文件顺序排列。ULG 与 HLG 在最终消息摘要中携带每种消息（ULG 含实例）的实际 `recordCount`，前端不再把每个摘要算作一条消息；HLG 的丢失记录（`hlg.loss`）仍逐条发布。

`query_session_message` 接收会话、连接代次、消息键，以及记录序号或时间戳。管理器检查文件 worker 和代次，文件 worker 通过 `ProtocolAdapter::query_message` 读取一条记录。按时间查询选择不晚于请求时刻的最后一条，超出范围时落到首尾。读取前检查源文件长度和修改时间，文件丢失或变化时返回明确错误。

各格式的 `messages.rs` 负责按原格式解码。ULG 保留格式及订阅的共享版本，HLOG 保留各段 schema，查询早期数据时使用当时的定义。HLG 继续验证 CRC，参数记录独立于消息历史。加载和历史查询复用字段解码，前端不解析文件。

HLG 的 `parameters.rs` 解码带类型的参数值；整份快照完成后才发布 `LogParameterSnapshot`。事件边界按字节数和参数数量分块，通过 `session-log-parameter-snapshot` 保留连接代次、文件偏移标识及精确微秒时间。`logParameterSlice` 收齐分块后一次性发布到日志会话，重载清理旧快照，关闭清理暂存数据。完整及暂存快照都计入共享内存预算；UGS 只保存完整快照。64 位整数使用十进制字符串，FLOAT32 负零使用 `"-0"`，避免展示与导出损失精度。

`ParameterWorkspace` 负责共用的分组、搜索、虚拟列表和详情布局，接受不含设备地址的 `ParameterRecord` 与展示插槽。实时 `ParameterBrowser` 注入设备选择、刷新和保存逻辑，`LogParameterPanel` 注入快照选择和只读详情，通过现有参数文件服务导出。日志参数与 MAVLink 设备参数使用独立状态，不触发设备识别或通信。

`GenericDecodedMessagesPanel` 为所有文件提供同一消息列表和字段详情；原始日志使用 `LogMessageDetail` 的时间条和逐条按钮。详情保留数量、频率、时间和字段类型；日志的 Avg. rate 按 `(记录数 − 1) / 首尾时间跨度` 计算，仅一条记录或所有记录时间相同时显示未知。实时连接继续显示滚动窗口频率。

`MessageHistoryReader` 使用 `LatestRequestQueue`：每个视图最多一个正在执行的读取和一个最新待处理位置，下一次读取按动画帧调度，不等待用户停止拖动。连续移动期间显示已完成的同一来源结果，避免每次新位置都使结果失效；切换来源、连接代次或卸载仍会使旧结果失效。前端只保存当前展开的一条记录；消息选择、时间和序号放在 `workspaceSlice`，切换类型时沿用时间，返回同一详情时恢复精确序号。UGS 详情显示带 Snapshot 标记的最新字段。实时会话还用不可变的 `RecordBuffer<DecodedMessage>` 分块保留逐条记录，遵循共享预算、按 peer 清空和连接代次重置；UGS 的可选 `data.messageHistory` 保存并恢复这份历史。

Messages 导出捕获当前来源和范围。实时和归档读取内存快照，原始日志通过 `query_message_export_page` 按序号分批读取，单次最多 128 条并检查响应体积。前端逐条格式化为 JSON、JSONL 或 CSV，使用与 UGS 共用的临时文件事务分块写入，完成后才替换目标。

## 三层身份

- `sessionId`：一次连接配置或打开的文档。
- `peerId`：同一 TCP Server/UDP 会话里的某个远端。
- MAVLink `systemId/componentId`：远端内部的逻辑设备地址。

发送参数时同时保留 peer 和 MAVLink 地址。多个 peer 存在时，协议命令必须选定目标；Raw 字节广播仍由 transport 的独立发送路径处理。

### 飞控功能边界

`components/session/mavlink/common/` 放标准消息界面、参数浏览控件和响应图；`px4/` 放 NSH 与 PX4 参数元数据适配；`hammer/` 放执行器、遥控和调参配置。服务与自研参数模型也有对应目录。根层的 `MavlinkParameterPanel`、`useVehicleTargets` 和 `vehicleTools` 组合这些模块。ESLint 限制跨飞控依赖，通用组件通过属性接收专属行为。

`vehicleProfiles` 以 peer/system/component 为单位区分 PX4、Hammer 和普通 MAVLink。PX4 由心跳确认；自研扩展由已接收的参数或元数据确认，发出探测请求不构成证据。`hammerDevicesBySession` 缓存已识别功能，刷新时不会随当前参数暂时清空而消失，完成下载后重新核对，重新连接则清除。功能入口检查参数名称、类型和形状；具体控件继续做值、范围、只读及硬件能力校验。连接就绪并收到设备心跳后，应用层的 `useAutomaticParameters` 自动读取参数，不依赖配置页面挂载。`parameters/requests` 共用后台与手动请求逻辑，按 peer 串行化参数操作，跨页面复用已完成或进行中的下载。失败和取消需要手动 Refresh；重新连接后再次自动读取。

标准遥测读取和绘图可供两类飞控复用：`common/controlTelemetry` 保持 FRD/NED 语义，Hammer 调参适配负责 FLU 显示转换。暂时未收到消息只影响数据状态，不改变已经确认的设备功能。PX4 参数定义只由 `Px4ParameterBrowser` 提供；其他标准参数设备使用自身元数据或 Uncategorized 分组。

Rust 共用 MAVLink 编解码、标准参数、消息频率和日志服务。`protocol/mavlink/px4.rs` 与 `px4/shell.rs` 管理 PX4 身份、版本和 NSH；`hammer/` 管理扩展参数及自研遥测。`hammer/telemetry.rs` 使用 XML 生成的消息类型，将三条控制遥测交给共用的 `mavlink/telemetry.rs` 发布字段和数值通道，保持原有通道命名和接收时间契约。坐标转换与目标可视化不进入线协议解析层。

[执行器测试协议](actuator-test-protocol.md)的 200010/200011 消息从同一 XML 生成。`ActuatorTestPanel` 汇集电机／舵机滑块，`useActuatorTest` 管理当前页面的发送开关；`services/mavlink/hammer/actuators/testing.ts` 将原始目标转换成完整数组，经现有带 generation/peer/设备地址的协议命令 IPC 更新 `hammer/actuator_test.rs`。Rust 按 20 Hz 发送最新目标，页面每 100 ms 更新目标及活跃意图；500 ms 无页面更新、1 s 无 ACK、飞控拒绝或心跳解锁／过期时停止。停止先取消周期发送，再发 `timeout_ms=0`。切换页面或目标会关闭发送，断线不恢复；飞控仍独立负责其 500 ms 超时停止。ACK 不表示真实运动反馈，舵机模型继续采用本地限速模拟。

消息频率由 `services/mavlink/messageIntervals.ts` 协调来源校验、Hz 换算及 Hammer 最小间隔；公共右键组件只接收已确定的目标。Rust `message_interval.rs` 持有 COMMAND_LONG/ACK 事务，通过 `session-mavlink-message-interval` 同步到 `messageIntervalSlice`。ACK 不包含消息 ID，因此一个链路只允许一个待确认频率操作；超时只能重试相同设置，发生重试后的最终回复还会开启短暂等待期，降低重复 ACK 与后续操作串线的风险。前端关闭弹窗不取消原生事务，重新连接清除临时状态，文件归档不保存这些控制状态。

Hammer 参数文件由 `services/mavlink/hammer/parameters/profile.ts` 负责有版本的 JSON 契约、默认值比较和兼容性检查。差异文件沿用 `uav-gcs-parameter-diff`，全部参数文件使用 `uav-gcs-parameters`，条目结构与恢复流程共用。`profileActions.ts` 校验会话/连接/peer，在导出预览前同时捕获当前值和默认值，保存时使用该快照；导入时重新校验当前设备，并将用户勾选的参数交给现有原生批量保存。

`MavlinkParameterPanel` 向公共浏览器注入 Hammer 文件控件。保存和加载均使用 `ParameterProfileDialog` 的大预览与 `ParameterProfileTable`，表格独立滚动，搜索、分页与底部操作不挤占主参数页；过滤不会减少导出范围，长值按需展开。预览和选择不发送参数命令，应用进度保留在 `parameterBatchesBySession`，关闭预览后由页内进度组件继续显示。文件不保存可直接复用的设备地址或 ID，应用时按名称绑定当前设备。`parameter_files.rs` 在后台执行有大小限制的本地读写，用临时文件完成替换，文件解析或写入失败不覆盖已有备份。FLOAT32 比较按实际编码精度，64 位整数以及负零经 JSON 保留精确表示。

日志目录使用明确的快照载荷：

```json
{
  "sessionId": "connection-1",
  "peerId": "udp-2",
  "entries": []
}
```

空数组表示该来源的目录为空。前端只替换这个 peer 的目录，并保留其他 peer 的数据。下载/删除进度也按 peer 保存。

## 前端状态分工

`useSessionStore.ts` 组合 reducers，并在状态写入边界执行统一缓存预算。具体逻辑放在 `store/session/`：

| 模块 | 职责 |
| --- | --- |
| `runtimeSlice` | 会话定义、连接状态、peer、关闭后的清理 |
| `telemetrySlice` | 原始帧、消息聚合、采样与缓存上限 |
| `parameterSlice` | MAVLink 参数和写入确认 |
| `shellSlice` | 按会话保留有界的 MAVLink Shell 字节历史 |
| `remoteLogSlice` | 目录快照、下载和删除进度 |
| `workspaceSlice` | 当前面板、动态标签、图表配置、消息详情位置 |
| `mavlinkStats` | 心跳摘要、来源统计和丢包统计 |
| `peerFilters` / `selectors` | 读取和筛选状态 |
| `cacheBudget` / `data/estimatedBytes` | 按会话估算保留量、回收实时历史、拒绝超限加载 |

IPC 类型放在 `models/session.ts`，图表配置放在 `models/plot.ts`。Store 不从 React 组件导入类型。IPC 调用放在 `SessionBridge.ts`；它不承担会话业务流程。事件名与载荷的对应关系由 `models/sessionEvents.ts` 的可辨识联合类型约束。

类型仍由 Rust 与 TypeScript 分别声明。`test/rust/session/events.rs` 用真实 Rust 序列化生成契约样本，普通 Rust 测试检查样本是否过期；前端通过 `satisfies` 检查类型，并将样本送入实际事件桥与 Store。这能发现样本覆盖的字段命名、可空性和枚举变化。协议变化时需要扩充样本，不能只更新快照绕过检查。

## 右键菜单与剪贴板

`ContextMenuHost` 在应用级拦截默认浏览器菜单，用 `useContextMenuStore` 保存当前菜单及所属元素。各区域通过 `services/contextMenu.ts` 的 `openContextMenu` 注册操作。菜单使用主题颜色并约束在窗口内；关闭、滚动、失焦或所属区域卸载时清理，支持键盘选择和焦点恢复。

`documentContextMenu.ts` 为 Logs 文件、最近记录、恢复记录和已下载的飞控日志提供文件定位菜单，使用右键所点文件的路径且不改变当前会话。`SessionBridge.revealDocumentLocation` 调用 `documents.rs` 的异步命令，在阻塞任务中检查文件并通过 Tauri Opener 的 Rust API 打开系统文件管理器；错误沿用菜单 Toast。

Console 的 `consoleClipboard.ts` 只提取选中的数据单元格，拼回软换行；整帧和全部缓存直接读取 `RawFrameEvent` 的文本或十六进制内容。`RawTextIndex` 的可见行保留文本片段与源帧的对应关系，避免一行合并多帧后复制了错误的帧。操作捕获菜单打开时的当前区域快照，沿用 RX/TX、peer 筛选和暂停范围。

Messages 的 `useMessageContextMenu` 直接捕获当前展示的 `DecodedMessage` 和原始记录时间，复制与添加曲线不再读取消息组的最新一帧。`messagePlot.ts` 依据消息名称、原始字段键和 peer 匹配实际通道；没有曲线、来源有歧义时不提供绘图入口。选择目标图表后再次校验连接代次、通道和图表是否存在，添加字段并保留其他序列及配置。时间图表暂停并定位到记录附近，自定义 X 图表保持视图；`plotRevealBySession` 是工作区临时状态，负责切入 Plot 后滚动到相应图表，不写入归档。

列表与详情通过 `messageCopyMenu.ts` 共用 JSON 序列化。`LogMessageDetail` 向父组件发布当前已渲染记录的引用，列表右键选中项时直接使用该帧；其他项按这一原始时间查询，保留当前选择。磁盘读取完成后才启用复制项，剪贴板写入直接发生在用户点击中。菜单 ID、所属元素和会话代次防止迟到结果更新已关闭或已替换的菜单；读取失败保留错误提示，不退回最后一帧摘要。

数组名称统一由 `models/fieldNames.ts` 转换：先剥离消息前缀，再将字段的 `.1`、`.2` 显示为 `[0]`、`[1]`。该规则用于详情、复制的路径和 JSON 字段键、搜索以及 Plot 标签。内部键保持稳定，原始日志索引、已保存图表和飞行预设不需要迁移；peer 地址和消息实例标识不参与数组转换。

`inputContextMenu.ts` 保留输入框焦点与选区，使用 Clipboard API 读写文本；编辑命令用于保留原生撤销历史和输入验证。`execCommand` 已废弃，但目前直接改 DOM 不能保留相同的撤销历史，因此只在这个编辑适配层使用，并验证实际 WebView 行为，参见 [MDN 的使用说明](https://developer.mozilla.org/en-US/docs/Web/API/Document/execCommand)。迟到的粘贴会检查输入框是否仍存在、可写、聚焦且内容未变。xterm 使用自己的选择和粘贴接口，避免将隐藏输入框当作普通文本编辑器。

## AI 接入

Rust 在当前 Tauri 进程内通过 `127.0.0.1:32123` 提供 Streamable HTTP 服务。**AI access** 管理服务的启停、客户端凭证和功能权限，不授权文件夹。客户端授权和凭证哈希随应用数据原子保存，撤销后立即取消该客户端的请求并更新持久记录。授权记录带 `scope_revision`：加载时，持有此前全部权限的凭证一次性获得之后新增的权限。原生入口检查请求来源和权限，将应用工具调用发往主 WebView。WebView 用登记的 schema 校验参数，文件输入和输出经 Rust `mcp_resolve_path` 规范化：路径必须是绝对路径，读取的目标须为普通文件，写入的父目录须已存在，且不经符号链接写出。

使用说明 `md/mcp-guide.md` 由 `include_str!` 编入原生服务：第一个二级标题之前的概要作为初始化应答的 `instructions`，客户端连接时即交给模型；无需权限的原生工具 `guide` 返回全文。说明与工具目录分开维护，前端测试检查其中提到的工具名都存在。

Rust 原生登记和处理 `client_request_permissions` 及 `access_client_list`、`access_client_create`、`access_client_update`、`access_client_revoke`、`access_request_decide`。前者供当前凭证查询权限及申请变更，每个有效凭证在运行期间保留最新一项申请。后者需要 `access` 权限，与设置页共用保存逻辑，成功后发出 `mcp-access-changed`，设置页随之刷新。批准申请时用原 ID 和令牌哈希原子保存所申请的权限。编辑按凭证修订号保存，改动生效后结束原来待处理的申请。移除权限会取消该凭证的在途请求及可取消任务。

`services/automation/` 调用应用服务和 Zustand 查询。工作区和图表动作写入当前会话，设备操作带会话、连接代次及目标地址并进入现有 IPC 与 worker。工具按功能授权，设备是否支持该动作由当前会话能力和运行状态决定。工具目录不设数量上限。每个工具声明作用类型（`read`、`additive`、`idempotent`、`destructive`、`destructive-idempotent`），`runtime.ts` 将其转换为 MCP 工具注解 `readOnlyHint`、`destructiveHint` 和 `idempotentHint`；作用于设备或其他电脑的权限（连接、设备、局域网传输）另标 `openWorldHint`。主窗口异步注册监听器并恢复连接配置后，按本地启动设置加载工具定义并启动 MCP，首次默认启用。

MCP 发起的长操作持有独立任务 ID，结果和取消请求按客户端关联。参数、配置和消息频率写入在提交前重新校验客户端授权、设备目标和适用的基线数据，校验通过即提交。任务状态读取既有设备进度，保留部分完成和未确认结果。停止服务或撤销客户端会取消可取消的任务。已提交的不可取消事务由原业务流程完成。

Terminal 与 Console 写入经会话 worker 完成，不经桌面端确认。多客户端连接核对 peer ID 和连接时间。Raw 和 Line CSV 的重复发送共用桌面端的调度和事件，次数为 0 时持续发送直到停止；worker 在每次写入前核对目标，停止按代次和 run ID 匹配。参数读取按请求 ID 停止，车辆日志下载按当前目标与日志 ID 停止。

`device_px4_shell_run` 执行一条 NSH 命令并等待提示符返回。该设备的 PX4 Shell 页签已打开时，命令经同一 Shell ID 和串行队列写入页签，操作员能看到输入与输出；否则打开独占当前链路 Shell 入口的临时 Shell，结束后关闭，原生租约 30 秒到期自动释放。`device_px4_shell_send` 在 `deviceViews` 记录目标设备，打开或复用 Shell 页签后直接写入。

Hammer 执行器测试使用已有执行器协议，以任务 ID 作为测试 ID。worker 以 20 Hz 重发目标，每帧带 500 ms 飞控超时，到截止时间停止；`device_actuator_test_update` 替换目标或顺延截止时间。worker 记录该设备的 ACK，出现拒绝、ACK 中断 1 秒或失去上锁心跳时停止；取消按任务 ID 匹配并发送停止命令。

MCP 和本地面板共用固件升级的原生 worker。PX4 在指定端口擦除前核对板卡 ID。CDC 可在复位前捕获运行时 USB 串口，监听设备重新枚举并验证 FWUP 握手，获取实际 bootloader 端口后再执行包和设备校验。Windows 从 USB 父设备读取连接位置。原生进度同时记录源端口和握手确认后的端口；识别 bootloader 只依据 FWUP 握手，不依据 USB VID/PID。CDC 单独中止传输或重启时，以状态修订号和后续握手校验目标。原生进度含任务 ID 和递增修订号，应用关闭保护和工具面板也能看到在后台启动的升级。任务根据设备验证结果报告完成、取消、部分完成或未确认。[Windows 设备位置属性](https://learn.microsoft.com/en-us/windows-hardware/drivers/install/devpkey-device-locationpaths)

缓存清理沿用会话 store 的范围与数据保留策略。源日志重载使用解析后的路径，保留工作区会话 ID，由新 worker 分配连接代次。单图 3D 回放控制使用已挂载图表的时钟。计算曲线采样和统计共用分析 worker 与样本预算。

`lan_*` 工具复用 `services/lanTransfer` 和原生局域网命令，发送文件时按绝对路径交给原生服务。浏览器分享替换局域网面板的分享选择，等该请求的修订号落定后返回链接。

## 局域网传输

`lan_transfer` 在 Tauri 进程中持有 HTTP/1.1 监听、mDNS 浏览与公告、对话记录、传输任务及浏览器下载链接。启动时恢复接收设置，首次默认启用。TCP 端口由系统分配，服务检查连接目标地址和来源是否在同一直连 IPv4 子网。接收开关撤销 mDNS 公告，并拒绝新的消息和传输请求。浏览器分享可独立启停。监听、磁盘操作和任务进度都归应用级 worker 管理，飞控会话与 MCP 各自使用自己的入口。

每台电脑的设备 ID 保存在应用配置目录 `lan-transfer-id`，跨重启不变。同一台电脑上的每个进程用文件锁 `lan-transfer-N.lock` 占用一个实例槽：第一个进程使用默认的 ID 文件、接收设置，记录直接放在 `lan/`；第 N 个进程使用带 `-N` 后缀的 ID 文件和接收设置，记录放在 `lan/instances/N/`，名称加 `(N)`。锁随进程退出释放，所以不会有两个进程共用身份或写同一份 `contacts.json` 和历史。所有进程共用 `lan/received/`：建文件夹以 `create_dir` 原子占名，文件以不覆盖的原子重命名保存，并发写入也不会互相覆盖。mDNS TXT 记录发布 `id`、`name` 和 `chat=1`。`GET /v1/identity` 返回同样的身份，供按地址添加。`POST /v1/messages` 接收最多 10,000 字符的文本消息，限制请求体大小和每个来源地址的速率，并按消息 ID 去重，因此发送端可以用同一 ID 重试。文件传输沿用原有清单协议；只有对方公告 `chat=1` 时，清单才附带 `senderId` 和 `replyPort`，旧版接收端仍拒绝未知字段。没有设备 ID 的旧版发送方按 `ip-a-b-c-d` 归档，只能收发文件。

`chat.rs` 持有联系人、对话历史和传输与对话的关联。记录根目录为 `Documents/uav-gcs/lan/`（第 N 个进程为 `lan/instances/N/`）：`contacts.json` 原子替换保存联系人、显示名、自动接收、已知地址、未读数和最后一条摘要；`history/<联系人>.jsonl` 只追加记录，包括消息、送达结果、传输开始和传输结束，读取时以同一 ID 的最新记录折叠出当前状态。所有磁盘操作经同一个记录线程按顺序执行，历史读取排在之前的追加之后。记录目录不可用或 `contacts.json` 无法解析时，服务不覆盖已有文件，新记录只保留在内存中并在界面提示。

收到清单时，服务按发送方 ID 建立或更新联系人，在对话中追加传输记录；联系人开启自动接收时，直接批准到 `received/<显示名>/`。批准后传输内容直接写入所选文件夹：顶层文件夹在批准时创建以占用名称，顶层文件以不覆盖方式提交，重名时依次改用 `name (2)`、`name (3)`；提交时才发现同名的顶层文件同样改用下一个空闲名称。传输阶段变化唤醒记录任务，每个终止阶段只追加一次结束记录；退出前补记已结束的任务。历史中没有结束记录且当前进程也没有对应任务的传输，界面显示为中断。发送中的消息只保存在内存集合中，重启后没有送达记录的消息显示为未送达，可手动重发。

接收端在传输决定中公告 `trailerDigest`。此时发送方以分块 PUT 只读一遍文件，边读边计算 SHA-256，并在请求体之后以 `x-content-sha256` 尾部字段发送摘要；读取期间文件长度或修改时间变化时不发送摘要，该文件失败并可重试。接收端仍校验长度和摘要；已保存文件的重试要读完请求体才能比对尾部摘要。较旧的接收端不公告该能力，发送方先完整计算摘要，再随 Content-Length 在请求头中发送。等待批准时首次轮询间隔 100 ms，逐次加倍到 600 ms。

上传期间发送方在独立 HTTP 请求中读取接收端报告的累计写入量，作为发送进度及超时判断的依据。等待保存时采用单独的确认期限。较旧的接收端省略写入量，发送进度随逐文件保存确认更新。界面从进度样本计算近期速度。打开位置时先使用当前任务，再从历史记录取接收目录或第一个源路径。

浏览器下载令牌对应一次本机选择与网络地址。草稿增删路径后，链接按请求修订号替换，避免迟到的目录扫描发布旧链接。新链接和过期只影响之后的请求，已开始的下载继续沿用原选择。手动停止通过取消令牌结束浏览器响应。HTTP 连接记录已发送字节、响应结束和异常中断，单文件知道总长度，流式 ZIP 只记录发送量。

`services/lanTransfer.ts` 订阅原生状态变化，向 `useLanTransferStore` 更新联系人、传输和浏览器下载。状态中的每个联系人带有修订号，对话只在修订号变化时重新读取历史；实时传输进度按 ID 合并到历史中的传输条目。未读数增加且对应对话不可见时，播放原生系统提示音并弹出通知，点击后通过主窗口导航到对应对话。`LanTransferPanel` 自成一体，可以从 Tools 移到独立入口；窄宽度下列表和对话分屏切换。

## 应用启动

主界面直接挂载，解析器列表、连接配置恢复、内存预算和恢复记录通过各自服务异步初始化。设置与连接弹窗、刷机与诊断工具按首次使用加载；局部 Suspense 提供加载反馈，主界面保持可用。刷机工具打开后继续保留组件实例，导航不会中断任务。

Vite 使用依赖图自动分包。原先的手工 `leaflet` 分包把共用 React 代码也吸入地图包，使主入口不得不加载地图；已删除这组规则，并把 Leaflet CSS 移到 `FlightMap`。Rust 在后台准备文档目录，各文件操作仍自行确保目标目录存在，避免磁盘或重定向目录拖住原生启动回调。

`startup` 诊断记录页面导航到 React 界面挂载的耗时；它不包含 exe 进程启动到 WebView 开始导航之前的时间。

## MAVLink Overview

`MavlinkFlightPanel` 组织状态卡片、地图和姿态仪。`flightOverview.css` 使用工作区容器宽度切换双栏与纵向布局，双栏高度限制在 340–520px。详情复用 `AnchoredPopover` 跟随所点控件，地图用 `ResizeObserver` 响应窗口及侧栏尺寸变化。

`FlightHud` 使用 SVG 绘制航向带、滚转刻度、俯仰刻度线和固定机翼符号。俯仰平移放在滚转变换内，缺少任一姿态轴时不绘制地平线。`format.ts` 统一 GPS 枚举名称与数值的显示。旧 `FlightTelemetryPanel`、高度/速度弹层及仅供该表格使用的派生状态已删除；原始消息和 Plot 通道继续由遥测数据层持有。

## 串口终端与 PX4 Shell

`TerminalPanel` 和 `Px4ShellPanel` 共用 `terminal/TerminalView`。该组件管理 xterm、尺寸适配、输出游标和串行输入队列。输出 ID 按完整字符串比较，不能对 `generation:sequence` 使用 `parseInt`。会话、连接代次或来源变化会创建新终端；断连和卸载使旧输入队列及迟到错误失效。串口打开时显式启用 DTR，支持等待主机就绪的 USB CDC 控制台；此行为与 [Zephyr 的 CDC 控制台用法](https://docs.zephyrproject.org/latest/services/connectivity/usb/device/usb_device.html#console-over-cdc-acm-uart)对应。

PX4 Shell 从实时 MAVLink 会话的 Overview 打开，作为动态页签注册。MCP 请求的目标设备记在 `deviceViews` 的 `shellTargets` 中，页签直接为该设备打开 Shell；操作员改选车辆时清除该请求。`services/mavlink/px4/shell.ts` 串行化打开、输入和关闭操作，携带连接代次、peer、飞控地址和独立 Shell ID。后端管理器拒绝旧代次命令，解析器用 Shell ID 拒绝旧输入和过期关闭。多客户端或同一来源存在多架 PX4 时，需要明确选择目标。

PX4 识别依赖 HEARTBEAT 的 `autopilot` 字段。rust-mavlink 将枚举序列化为 `{"type": "MAV_AUTOPILOT_PX4"}` 这样的单字段对象，`mavlink/codec.rs` 将其转换为解码模型中的字符串，保留同类的机型、状态和命令结果字段。Shell 在身份缺失或 INVALID 时等待心跳，只有明确识别到其他飞控类型才显示不支持提示。Rust 契约测试用实际二进制心跳经过解析器生成前端样本，前端使用该样本验证终端开启。

Rust `mavlink/px4/shell.rs` 按 [PX4 MAVLink Shell](https://docs.px4.io/main/en/debug/mavlink_shell) 的 SERIAL_CONTROL 协议收发：70 字节分包，打开时请求提示符，保持 GCS 心跳，关闭时释放 Shell；启用 MAVLink 2 扩展字段以传递目标地址。接收时校验设备、回复标志、源地址、目标地址和长度，输出进入独立业务事件，不展开为绘图通道。前端为 NSH 将 Enter 转成 LF，并处理仅带 LF 的输出。

Shell 历史最多保留 4096 个输出块，计入统一缓存预算，内存紧张时可回收。它只服务当前交互，不进入 UGS 快照；连接重新开始和删除会话时一起清理。

## 采样、绘图与归档

`ChannelSampleBuffer` 使用不可变的 Float64 数据块保存时间戳和值，同一块内共享会话、通道与 peer 信息，读取时才构造采样对象。追加数据时共享已经完成的历史块；数值追加在末块预留容量中原地写入，前提是当前缓冲恰好结束在该块的 `filled` 位置，否则先复制末块，旧快照和分叉出的缓冲都看不到之后写入的数据。实时会话超过内存预算时回收最早的数据块。旧快照不会被新采样修改，数值保留 JavaScript 双精度，保留范围内不抽掉 ULG 样本。缓存估算包含完整数组分配及共享身份信息，部分丢弃但尚未释放的数据块仍计入预算。

绘图模块按职责组织：

| 模块 | 职责 |
| --- | --- |
| `PlotChartPanel` | 2D／3D 切换，二维字段选择、工具栏、图例和界面组装 |
| `usePlotController` / `PlotController` | React 输入同步、uPlot 实例、帧调度和资源释放 |
| `PlotViewport` / `interactions` | 坐标范围、跟随、缩放和平移 |
| `sampleWindow` / `data` | 时间窗口查找、逐序列数组缓存、自定义 X 插值 |
| `lineDetail` | 分块极值索引、按像素列选择绘制点、区间极值 |
| `xyDetail` | 自定义 X 的分块包围盒绘制选择、按 X 分桶的区间极值和最近点查找 |
| `gpu/webglPlugin` | 按视图打包绘制点、uPlot 绘制钩子、系列增删、Canvas 回退 |
| `gpu/WebglLineRenderer` / `lineGeometry` / `shaders` | 共享 WebGL 上下文、相对坐标编码、显存缓冲和抗锯齿线段 |
| `cursor` / `PlotTooltip` | 光标数据与浮层渲染 |
| `plot3d/useSpatialData` / `frames` | 从共享原始缓存取数、同时间戳帧组装、增量 Float64 帧缓存 |
| `plot3d/pose` / `SpatialPlayback` | 坐标与单位转换、位置和姿态插值、播放时钟与实时跟随 |
| `plot3d/SpatialScene` / `SceneSurface` | 三维相机、轨迹缓冲、机体模型和共享 WebGL 渲染 |

有序采样通过二分定位可见窗口，保留左右相邻点以维持边界插值；窗口是共享数据块的视图，不逐点构造对象。二维图使用 uPlot mode 2，每条曲线保留自己的 X/Y 数组，不把多个通道合并成共用行，因此采样时刻不同的通道不会产生空洞或成倍增加的行。`PlotSeriesCache` 按通道缓存数组：来源缓冲不变且已有窗口覆盖新视口时直接复用（窗口到达历史末端时视为覆盖其后的范围），添加字段只构建新字段，缩放和平移不重建数据。`lineDetail` 为每个绘图数组建立一次分层（每 8、64、512… 点一块）的最小／最大值下标索引，自动 Y 范围和提示框宽度从中读取区间极值，只在区间两端逐点扫描。数据持续变化时，数据驱动的刷新最多占用约四分之一主线程时间（计入 uPlot 延后的绘制），保留历史很大的图表在加载期间降低刷新频率，不拖慢事件处理；数据停止变化 100 ms 后立即按正常帧率显示最终结果。偶发乱序数据先排序其不可变快照。实时缩放根据完整保留数据确定跟随边界；暂停时保持上一次显示的采样快照，平移可查看该快照内的其他历史。重置视图重新捕获并显示全部保留数据，运行中的时间图随后按此跨度跟随新数据，自定义 X 图则恢复自动适配完整范围。文件解析完成后显示全部保留样本。

HLOG、ULG、HLG 统一在解析过程中分批输出全部数值样本，前端使用不可变 Float64 缓存。数值时间戳允许小数毫秒，保留源日志的微秒；同时间戳的多个值在曲线合并时仍逐个保留。二维时间图、自定义 X 和三维图都从这份缓存取数。

缩放或平移到已加载数组覆盖的范围时复用数组，不重新构建相同的日志采样，也没有缩放触发的磁盘查询。

时间有序曲线按像素列绘制：视图内每个设备像素列不超过 4 个采样时绘制全部可见采样；超过时每列只绘制第一个、最小、最大和最后一个采样（按源顺序），并保留视图两侧各一个相邻点。列与列之间的连线就是相邻的真实采样，每列仍覆盖准确的最小到最大值，因此画出的像素与逐段绘制全部采样一致，尖峰不会丢失；一帧的工作量取决于图宽而不是采样数。列内的 NaN 断点作为单独下标返回，曲线在与完整数据相同的位置断开。WebGL 和 Canvas 回退共用这套选择；GPU 只上传当前 X 范围和宽度下选出的点，只改 Y 范围时复用缓冲。绘图数组、光标数值、区间统计和归档始终保留全部采样。

自定义 X 曲线的 X 不单调，不能按列选择。`xyDetail` 为每对数组建立一次分层包围盒（每 16、128、1024… 个连续采样一块），按源顺序遍历：块内没有断点且完全位于视图外（含 4 像素边距）或整体小于一个设备像素时，只绘制块内首尾两个采样，这条替代线段与被替代的线段位于同一包围盒内，要么不可见，要么落在同一像素；连续绘制点落在同一像素，或都位于视图同一侧之外时，同样只保留首尾。进出视图的线段始终是相邻的真实采样，所以画出的像素与逐段绘制一致。轨迹一类连续曲线的绘制量降到与图面大小相当；噪声散点放大后几乎每条线段都穿过视图，选择会保留一半以上采样，此时直接返回“全部绘制”。打包全部采样的缓冲在之后的视图改回选点时仍然保留，直到采样变化，所以来回缩放不会重新打包全部采样。稀疏曲线和无效视图同样全部绘制。“全部绘制”的门槛没有因为 GPU 变快而降低：GPU 只能跳过已被同一曲线完全覆盖的像素，静止时堆在同一处、没有其他线段穿过的亚像素线段仍会逐个混合（32.5 万点的轨迹全部绘制要 16 ms，选点后 0.3 ms），而这种堆积只有选点时才能发现。选点遍历的状态放在对象字段中，保留的下标写入可增长的 Uint32Array，避免逐采样访问闭包变量和数组扩容。自动 Y 范围和光标最近点使用按 X 计数排序的分桶（每桶约 32 个采样），只逐点扫描区间两端的桶，最近点从所在桶向两侧扩展，直到剩余桶不可能更近。旧 HLOG 的预览抽样、多层摘要、绘图文件偏移索引、查询 IPC 和三维分段读取器已删除。设置区统一显示保留样本数；静态文件不显示实时绘图暂停按钮。

滚轮和平移在每个动画帧合并提交，连续输入基于待提交坐标累计，保留每一步缩放和平移效果。重置、模式或来源改变、图表销毁时取消待提交手势。

曲线优先由 WebGL 2 绘制，uPlot 继续负责坐标轴、网格和交互。所有图表共享一个离屏 WebGL 画布与着色器，各图表持有自己的曲线缓冲，绘制后立即合成到该图表现有的 Canvas。这样多个图表共用一个上下文，合成也有实际耗时，需要计入性能评估。共享画布只在尺寸不足时扩大，裁剪和复制使用设备像素坐标。

一条曲线只有一种颜色，线段以预乘 alpha 混合，所以一个像素一旦被这条曲线的某条线段以完全不透明的方式覆盖，之后的线段都不会再改变它。不透明且宽于抗锯齿边缘的曲线先绘制每条线段完全覆盖的中心带（距线段不超过半宽减 0.55 像素，不含圆端），写入深度缓冲；再带深度测试绘制抗锯齿线段，GPU 在着色和混合之前就跳过已被覆盖的像素。深度缓冲在每条曲线开始前清空，所以后画的曲线仍然覆盖先画的曲线。半透明、过细的曲线或没有深度缓冲的上下文只画一遍，结果不变，只是不加速。噪声散点在同一像素上叠加上千条线段，逐个混合时 GPU 耗时 150 ms 以上，跳过后约 7 ms。结果与逐个混合一致：部分覆盖的像素不变；完全覆盖的像素保持精确的线条颜色，逐个混合时这些像素会因 8 位取整偏离 2–8 级。

曲线缓冲使用 `STATIC_DRAW`。ANGLE 的 D3D11 后端可能把 `DYNAMIC_DRAW` 缓冲放在 GPU 读取较慢的位置，261 万条线段两遍绘制时实测慢 4 倍左右。

GPU 缓冲按不可变 X/Y 数组引用复用；数据变化时更新，曲线删除或图表销毁时释放。时间轴提交按像素列选出的点，自定义 X 提交包围盒选出的点并保持原始连接顺序；自定义 X 的选择同时取决于 Y 范围和高度。自定义 X 曲线的选点缓冲和全部采样缓冲分开保存：全部绘制时释放选点缓冲，选点时保留未过期的全部采样缓冲。GPU 坐标先减去源数据原点，再拆成高低两个 Float32；视口变换也使用拆分后的偏移，避免直接把大时间戳转为单精度。原始 Float64 样本继续用于光标、归档和统计。线段采用带抗锯齿圆端点的三角形，保留缺失数据的断开或跨越规则。

WebGL 不可用、初始化或分配失败、坐标超出支持范围时，二维图恢复原有 Canvas 路径；上下文丢失会通知所有二维图表回退。最后一张 GPU 图表释放后销毁共享上下文。初始化所用设备及回退原因写入 `plot` 诊断日志。

三维图通过独立的延迟加载模块使用 Three.js，不增加应用启动时的渲染库加载。多张三维图共用一个离屏 WebGL 上下文，每张图保留自己的相机和场景，绘制后合成到可见画布。`OrbitControls` 在可见画布接收旋转、缩放和平移。轨迹使用相对第一个位置样本的 Float32 顶点及共享实例缓冲，保留的源帧继续使用 Float64；已走过的轨迹只改变实例数，不随播放时间重复上传完整路径。手动相机使用未偏移的世界坐标保存，因此历史回收导致原点变化时视角仍能保持。

`PlotChartConfig.spatial` 保存独立的位置、姿态绑定，以及时间、倍速、实时跟随和相机。位置支持本地 NED／ENU 与长度单位；姿态支持 ZYX 欧拉角、Hamilton WXYZ 四元数、FRD／FLU 机体轴和旋转方向。每个参考内部只组合同一时间戳的完整分量，再沿各自时间线做线性位置插值与四元数球面插值。不同参考采用时间范围并集；长缺口不插值，实时末端仅在有限时效内保持最新值，缺失参考明确提示。

`services/spatialCoordinates.ts` 是绘图坐标转换的唯一入口：世界坐标转为场景 ENU，姿态输出模型 FLU→场景 ENU 的 Hamilton 四元数，推力和力矩转为机体 FLU。姿态关系为 `R_scene,model = C_scene,world · R_world,body · C_body,model`；逆向输入先取逆，欧拉角采用 `Rz(yaw) Ry(pitch) Rx(roll)`。模型不再通过额外的 180° 父节点旋转补偿 FRD/FLU。舵机角度是绕其关节轴的标量，不随坐标换基改变符号。

`services/mavlink/common/spatialConventions.ts` 仅根据原生 MAVLink 通道识别标准位置／姿态约定，不能凭原始日志的话题同名套用。新选标准消息优先采用协议定义，未知消息使用用户默认值；已保存图表不迁移坐标含义，仅在设置中提供显式恢复入口。`POSITION_TARGET_LOCAL_NED` 的帧和有效轴还取决于逐帧字段，不能仅凭名称推断为绝对 NED。

三维图从共享完整样本缓存增量组帧；完成后的文件帧通过弱引用缓存复用，切换页面无需重新组装。会话代次、清空操作或参考字段改变时使旧帧缓存失效。读取链路与日志格式无关；旧 UGS 只能恢复归档中实际保留的样本。

期望位置／姿态保存在 `SpatialPlotConfig.desired`，与实际参考独立，复用 `PoseReferenceSettings`、坐标转换及播放时钟。`desired/DesiredTrack` 以消息时钟或有效位通道驱动组帧，保留无效记录和缺失分量；不能因为 NaN 分量未发布就跳过取消目标的时刻。分量必须同时间戳，迟到分量触发修复，历史回收触发重建。目标采用前值保持，重复采样时钟保留原元组和首次接收时间，过期目标不继续显示。

原生 MAVLink 发布 `ATTITUDE_TARGET.type_mask`、`POSITION_TARGET_LOCAL_NED.type_mask/coordinate_frame` 数值通道，Messages 继续保留枚举和标志名称；通道沿用现有会话、peer 与标准遥测键契约。目标绑定显式保存有效位键，缺少这些字段时不假定有效。仅完整 XYZ 的 LOCAL_NED 位置和未屏蔽的姿态参与绘制，原始日志的自定义目标按用户选择的字段和坐标解释。

`PositionTrail` 共用增量 GPU 顶点缓冲绘制实际路径及期望位置序列，虚线距离也增量计算，播放只修改已走过路径的实例数。无效记录断开路径，相机包围范围包含两者。期望姿态仍通过 `ActuatorModel` 绘制，使用统一的半透明橙色外观，保持相同几何、米制尺寸和关节布局；关节固定在模型零位，`SpatialScene` 仅更新其整体位姿，不向期望模型传递执行器目标。舵机目标继续驱动当前姿态模型。仅期望姿态时跟随实际位置；没有选位置参考时使用原点，不把已配置但缺失的位置当作有效零值。

三维控制目标保存在 `SpatialPlotConfig.actuation`，向量、数组、有效数量、单位和采样时钟各自绑定通道。`plot3d/actuation` 增量组装同帧分量，按游标取前值；重复设备时间戳保留原始元组和首次接收时间，超过有效期则隐藏目标。它与位置／姿态的时间范围取并集，复用播放和跨视图时间联动。实时跟随额外检查本机时钟，使整个链路停止后也能标出过期；不会把开机时间直接当作本机时间轴。

`services/actuatorGeometry.ts` 统一计算 FLU、米、弧度的倾转链；Actuator 编辑器在入口转换角度单位，Plot 按目标角直接使用。`components/session/scene/ActuatorModel` 是两处唯一的机体绘制实现，负责圆盘、旋转箭头、机臂、关节、机体轴及屏幕标签。ActuatorScene 负责编辑选择与归一化相机；Plot 的 ActuationObjects 使用同一 FLU 机体系，负责真实尺寸与控制目标图层，每次更新都关闭执行器编号标注，保留机体 XYZ。SpatialScene 负责轨迹和世界姿态。

Actuator 的舵机标定转换由 `services/mavlink/hammer/actuators/kinematics.ts` 统一处理：标定端点减去 trim 得到完整逻辑行程，滑块、曲线、预览和测试发送共用这一范围。限速从上一次已应用逻辑角度计算，再叠加 trim 映射 PWM；模型使用扣回 trim 的逻辑角度，reverse 仅影响 PWM。复位将逻辑 0° 限制到可达范围，不在端点外保留额外限速状态。

模型几何与控制目标的可用性独立。未收到、过期或数量不足的舵机目标保持为空，ActuationObjects 只在绘制时使用受影响关节的模型零位，ActuationReadout 标明示意状态；未知关节角不用于电机目标方向箭头。已捕获设备模型在配置的位置／姿态参考缺失时继续显示，SpatialScene 使用原点／零姿态作为缺失分量的示意，SpatialTimeline 同步提示；完整配置位姿到来后才绘制世界空间目标箭头。未选择位姿参考的机体坐标视图沿用原有行为。

默认模型通过 `models/vehicleModel.ts` 的 `DefaultVehicleModel` 定义稳定 ID、名称、参考尺寸、几何和可选机身线条，再加入 `models/vehicleModels/registry.ts`。模型选项直接来自注册表，新增定义无需修改绘图或下拉框分支。默认模型的 XY 外廓按参考尺寸缩放；设备模型直接使用米制坐标。`Quadrotor(default)` 参考尺寸为 20 cm。UGS 保存 `defaultModelId`；旧归档缺少 ID 时选择默认四旋翼，未知 ID 保留并提示回退。旧实体模型与 Plot 专用四旋翼绘制已移除。

`services/mavlink/actuationGeometry.ts` 组合自研参数读取与通用几何快照，组件不解释参数 ID。模型只读取已确认参数或用户选择的参数文件，副本随图表保存，不订阅未保存草稿。无几何时目标值按逻辑编号显示，不将其映射到默认模型的示意旋翼。新 Hammer 数值通道以 system/component 区分，并通过 descriptor 标签保留来源；数值 unit 通道保存电机单位变化，解码详情仍保留枚举名称。

播放按实际经过时间推进，图形逐帧更新，只有时间条订阅播放状态；暂停、拖动结束和卸载时保存 UI 状态，不逐帧修改会话仓库。退出时保存当前游标，回来保持暂停；实时跟随按原选择恢复。2D／3D 切换时，旧渲染器清理只能合并自己的视图状态，不能把新选择的图表类型覆盖。三维图遇到 WebGL 错误会明确显示提示，上下文恢复后重新绘制；销毁时释放相机控制器、几何体、材质、贴图和共享上下文租约。

日志的完整数值缓存受系统可用内存预算管理，内存不足时明确停止加载。原始消息详情继续通过记录索引按需读取，保留各记录当时的 schema／订阅定义。实时普通时间图仅整理可见窗口；完整文件和任意自定义 X 视图首次整理仍有随样本量增长的成本，自定义 X 的包围盒和分桶索引也在首次使用时按样本量建立一次。

原始帧通过 `RawFrameBuffer` 分块保存。追加、暂停与归档快照共享已经完成的块，RX/TX 和 peer 筛选按块复用。实时原始帧默认由动态内存预算管理。可选的手动条数配置放在 `SessionConfig.limits`。Rust 的 `session/memory.rs` 读取系统可用内存并计算增长余量，前端缓存与解析器共用动态预算；`useMemoryBudget` 在应用级持续更新，事件确认同时反馈前端占用。实时历史可回收，新增文件数据超限则停止加载，不为预算抽样，也不因预算读数下降清空已加载日志。具体公式、确认机制和统计范围见 [缓存与流量限制](resource-limits.md)。I/O 的 `RawTextIndex` 增量维护逻辑行，参数表通过 `VirtualParameterList` 只渲染可见行；两者共用前缀和索引 `RowHeightIndex`。

UGS v1 的持久化格式仍使用普通 JSON 数组。保存流程捕获 Store 的不可变引用，逐块生成 JSON，定期让出前端执行时间，不把所有缓存展开为一个大数组。Rust `archive.rs` 接收分块、限制大小、流式检查完整 JSON，成功后以临时文件替换目标；失败保留原文件并清理临时文件。普通保存与自动恢复共用这条路径，单个归档上限为 500 MiB。

打开时通过二进制 IPC 将 UTF-8 文件内容转移到 Web Worker 中解码、解析并校验嵌套字段：原始帧、消息、采样、图表范围、peer 和远程日志状态。校验通过后分批恢复缓存，再检查预算，最后一次性写入 Store，避免出现半个归档会话。归档任务串行执行，排队任务尚未捕获快照或解析文件。旧版可选字段使用默认值，旧版单个下载进度仍可读取。无效浮点值在解码消息中可表示为 `null`，不能绘制的采样不进入曲线缓存。

## 验证边界

测试文件统一放在根目录的 `test/frontend/` 和 `test/rust/`，分别镜像
`src/` 和 `src-tauri/src/` 的目录结构。生产源码中只保留 Rust 测试模块加载声明。
前端测试拥有独立的 TypeScript 配置，并通过 `@src/` 别名引用被测模块。
手动联调模拟器位于 `test/simulators/`，性能基准位于 `test/benchmarks/`。

本轮验证范围和可复现命令见 [重构验收记录](refactor-verification.md)。

前端测试包含多 peer 快照、目标参数命令、删除后的迟到事件、生命周期批处理顺序、归档往返、缓存保留与绘图交互。Rust 测试包含解析器、取消文件加载、目录事件序列化、协议目标选择和 TCP/UDP 回环通信。

涉及真实串口断连、飞控参数写入、固件升级或长期高频采样时，再进行对应的设备验证。
