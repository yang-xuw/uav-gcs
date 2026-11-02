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

HLOG 的 `schema.rs` 解析内嵌格式与记录，解析器分批输出全部数值样本；`messages.rs` 按需读取原始消息详情。ULG 的 `schema.rs` 负责嵌套字段解码，`flight.rs` 负责飞行概览派生通道。Bootloader 的 `wire.rs`、`detection.rs`、`flash.rs` 分别负责线协议、发现设备、刷写流程。

`session/events.rs` 是事件边界：在这里补上 session/peer 标识、给通道和消息键加来源前缀、批量发送。通用 worker 不需要知道参数表或日志目录的字段。

## 一次连接或关闭

组件调用 `services/sessionActions.ts`，由这个服务协调后端命令与前端状态。组件负责确认框、按钮状态和 Toast。

- 创建：后端确认创建成功，再添加前端会话定义。
- 连接：前端显示过渡状态，后端确认 transport/解析器就绪后发送连接状态。
- 关闭：等待 worker 完成断开，再删除后端定义和前端数据。清理失败时保留会话，便于重试。
- 文件加载：在读取块和解析器排空批次之间检查取消，不等到 EOF 才处理关闭。

Rust 管理器负责定义和 worker 注册；worker 独占 transport、解析器与命令接收端。定义与 worker 注册的锁顺序为“定义 → worker”。等待协议命令结果时不持有管理器锁，也不阻塞 Tauri 主线程。

前端收到生命周期事件时，先提交此前排队的数据批次，再改变状态。这样 `ready` 对应前面的采样已经进入 Store，重新加载也不会把旧批次追加到已清空的缓存。所有事件 reducer 忽略已经删除的会话。关闭期间拒绝重新连接，重复关闭共用同一次清理；较早的异步操作失败不会覆盖后来操作的状态。

所有会话事件通过同一个 `session-event` IPC 入口发送，信封为 `{ sessionId, generation, name, payload, deliveryId? }`。`generation` 来自后端 worker ID；前端拒绝旧代次事件，接收新代次前提交已有批次。非状态事件的 `deliveryId` 用于应用后确认，约束后端到前端的积压；旧事件也归还额度。原始帧 ID 包含代次，保留跨连接历史时不会重号。`lifecycleState.ts` 集中定义开始、停止和删除时的清理规则；删除覆盖从初始状态派生的全部会话映射。

## 三种会话来源

| 来源 | 数据在哪里 | 后端 worker | 可发送命令 |
| --- | --- | --- | --- |
| Live | 持续接收，前端保留有界历史 | 有 | 连接成功后可以 |
| 日志文件 | Rust 解析文件，前端保留全部数值样本 | 有 | 不可以 |
| UGS 归档 | 直接恢复前端快照 | 无 | 不可以 |

`models/sessionSource.ts` 集中判断来源。归档虽然使用文件路径，也不应触发连接或索引查询。例如由 HLOG 保存的 UGS 使用快照里的样本，不向不存在的文件 worker 请求数据。

协议的 `sourceKind`、文件扩展名和 `messageHistory` 能力由 Rust 注册表提供。创建会话窗口、文件选择器和消息面板读取这些信息。

## 日志消息历史

ULG、HLOG、HLG 共用 `protocol/message_history.rs` 的记录索引，按消息键保存原始微秒时间戳和文件偏移。解析完成后，仅对发生乱序的消息类型排序；相同时间戳按文件顺序排列。ULG 在最终消息摘要中携带每种消息及实例的实际 `recordCount`，前端不再把每个摘要算作一条消息。

`query_session_message` 接收会话、连接代次、消息键，以及记录序号或时间戳。管理器检查文件 worker 和代次，文件 worker 通过 `ProtocolAdapter::query_message` 读取一条记录。按时间查询选择不晚于请求时刻的最后一条，超出范围时落到首尾。读取前检查源文件长度和修改时间，文件丢失或变化时返回明确错误。

各格式的 `messages.rs` 负责按原格式解码。ULG 保留格式及订阅的共享版本，HLOG 保留各段 schema，查询早期数据时使用当时的定义。HLG 继续验证 CRC，只有完整参数快照中的记录进入历史索引。加载和历史查询复用字段解码，前端不解析文件。

`GenericDecodedMessagesPanel` 为所有文件提供同一消息列表和字段详情；原始日志使用 `LogMessageDetail` 的时间条和逐条按钮。详情保留数量、频率、时间和字段类型；日志的 Avg. rate 按 `(记录数 − 1) / 首尾时间跨度` 计算，仅一条记录或所有记录时间相同时显示未知。实时连接继续显示滚动窗口频率。

`MessageHistoryReader` 使用 `LatestRequestQueue`：每个视图最多一个正在执行的读取和一个最新待处理位置，下一次读取按动画帧调度，不等待用户停止拖动。连续移动期间显示已完成的同一来源结果，避免每次新位置都使结果失效；切换来源、连接代次或卸载仍会使旧结果失效。前端只保存当前展开的一条记录；消息选择、时间和序号放在 `workspaceSlice`，切换类型时沿用时间，返回同一详情时恢复精确序号。UGS 没有完整消息历史，显示带 Snapshot 标记的最新字段详情。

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
| `cacheBudget` / `cacheMemory` | 按会话估算保留量、回收实时历史、拒绝超限加载 |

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

## 应用启动

主界面直接挂载，解析器列表、连接配置恢复、内存预算和恢复记录通过各自服务异步初始化。设置与连接弹窗、刷机与诊断工具按首次使用加载；局部 Suspense 提供加载反馈，主界面保持可用。刷机工具打开后继续保留组件实例，导航不会中断任务。

Vite 使用依赖图自动分包。原先的手工 `leaflet` 分包把共用 React 代码也吸入地图包，使主入口不得不加载地图；已删除这组规则，并把 Leaflet CSS 移到 `FlightMap`。Rust 在后台准备文档目录，各文件操作仍自行确保目标目录存在，避免磁盘或重定向目录拖住原生启动回调。

`startup` 诊断记录页面导航到 React 界面挂载的耗时；它不包含 exe 进程启动到 WebView 开始导航之前的时间。

## MAVLink Overview

`MavlinkFlightPanel` 组织状态卡片、地图和姿态仪。`flightOverview.css` 使用工作区容器宽度切换双栏与纵向布局，双栏高度限制在 340–520px。详情复用 `AnchoredPopover` 跟随所点控件，地图用 `ResizeObserver` 响应窗口及侧栏尺寸变化。

`FlightHud` 使用 SVG 绘制航向带、滚转刻度、俯仰刻度线和固定机翼符号。俯仰平移放在滚转变换内，缺少任一姿态轴时不绘制地平线。`format.ts` 统一 GPS 枚举名称与数值的显示。旧 `FlightTelemetryPanel`、高度/速度弹层及仅供该表格使用的派生状态已删除；原始消息和 Plot 通道继续由遥测数据层持有。

## 串口终端与 PX4 Shell

`TerminalPanel` 和 `Px4ShellPanel` 共用 `terminal/TerminalView`。该组件管理 xterm、尺寸适配、输出游标和串行输入队列。输出 ID 按完整字符串比较，不能对 `generation:sequence` 使用 `parseInt`。会话、连接代次或来源变化会创建新终端；断连和卸载使旧输入队列及迟到错误失效。串口打开时显式启用 DTR，支持等待主机就绪的 USB CDC 控制台；此行为与 [Zephyr 的 CDC 控制台用法](https://docs.zephyrproject.org/latest/services/connectivity/usb/device/usb_device.html#console-over-cdc-acm-uart)对应。

PX4 Shell 从实时 MAVLink 会话的 Overview 打开，作为动态页签注册。`services/mavlink/px4/shell.ts` 串行化打开、输入和关闭操作，携带连接代次、peer、飞控地址和独立 Shell ID。后端管理器拒绝旧代次命令，解析器用 Shell ID 拒绝旧输入和过期关闭。多客户端或同一来源存在多架 PX4 时，需要明确选择目标。

PX4 识别依赖 HEARTBEAT 的 `autopilot` 字段。rust-mavlink 将枚举序列化为 `{"type": "MAV_AUTOPILOT_PX4"}` 这样的单字段对象，`mavlink/codec.rs` 将其转换为解码模型中的字符串，保留同类的机型、状态和命令结果字段。Shell 在身份缺失或 INVALID 时等待心跳，只有明确识别到其他飞控类型才显示不支持提示。Rust 契约测试用实际二进制心跳经过解析器生成前端样本，前端使用该样本验证终端开启。

Rust `mavlink/px4/shell.rs` 按 [PX4 MAVLink Shell](https://docs.px4.io/main/en/debug/mavlink_shell) 的 SERIAL_CONTROL 协议收发：70 字节分包，打开时请求提示符，保持 GCS 心跳，关闭时释放 Shell；启用 MAVLink 2 扩展字段以传递目标地址。接收时校验设备、回复标志、源地址、目标地址和长度，输出进入独立业务事件，不展开为绘图通道。前端为 NSH 将 Enter 转成 LF，并处理仅带 LF 的输出。

Shell 历史最多保留 4096 个输出块，计入统一缓存预算，内存紧张时可回收。它只服务当前交互，不进入 UGS 快照；连接重新开始和删除会话时一起清理。

## 采样、绘图与归档

`ChannelSampleBuffer` 使用不可变的 Float64 数据块保存时间戳和值，同一块内共享会话、通道与 peer 信息，读取时才构造采样对象。追加数据时共享已经完成的历史块；实时会话超过内存预算时回收最早的数据块。旧快照不会被新采样修改，数值保留 JavaScript 双精度，保留范围内不抽掉 ULG 样本。缓存估算包含完整数组分配及共享身份信息，部分丢弃但尚未释放的数据块仍计入预算。

绘图模块按职责组织：

| 模块 | 职责 |
| --- | --- |
| `PlotChartPanel` | 2D／3D 切换，二维字段选择、工具栏、图例和界面组装 |
| `usePlotController` / `PlotController` | React 输入同步、uPlot 实例、帧调度和资源释放 |
| `PlotViewport` / `interactions` | 坐标范围、跟随、缩放和平移 |
| `sampleWindow` / `data` | 时间窗口查找、跨通道合并、自定义 X 插值 |
| `gpu/webglPlugin` | 曲线缓存与 uPlot 绘制钩子、系列增删、Canvas 回退 |
| `gpu/WebglLineRenderer` / `lineGeometry` / `shaders` | 共享 WebGL 上下文、相对坐标编码、显存缓冲和抗锯齿线段 |
| `cursor` / `PlotTooltip` | 光标数据与浮层渲染 |
| `plot3d/useSpatialData` / `frames` | 从共享原始缓存取数、同时间戳帧组装、增量 Float64 帧缓存 |
| `plot3d/pose` / `SpatialPlayback` | 坐标与单位转换、位置和姿态插值、播放时钟与实时跟随 |
| `plot3d/SpatialScene` / `SceneSurface` | 三维相机、轨迹缓冲、机体模型和共享 WebGL 渲染 |

有序采样通过二分定位可见窗口，保留左右相邻点以维持边界插值；随后合并有序序列，避免每帧建立全量时间戳集合和映射。偶发乱序数据先排序其不可变快照。实时缩放根据完整保留数据确定跟随边界；暂停时保持上一次显示的采样快照，平移可查看该快照内的其他历史。重置视图重新捕获并显示全部保留数据，运行中的时间图随后按此跨度跟随新数据，自定义 X 图则恢复自动适配完整范围。文件解析完成后显示全部保留样本。

HLOG、ULG、HLG 统一在解析过程中分批输出全部数值样本，前端使用不可变 Float64 缓存。数值时间戳允许小数毫秒，保留源日志的微秒；同时间戳的多个值在曲线合并时仍逐个保留。二维时间图、自定义 X 和三维图都从这份缓存取数。

缩放或平移到已加载数组覆盖的范围时复用数组，不重新合并相同的日志采样。GPU 根据当前视口提交可见线段；没有摘要／原始点切换，也没有缩放触发的磁盘查询。旧 HLOG 的预览抽样、多层摘要、绘图文件偏移索引、查询 IPC 和三维分段读取器已删除。设置区统一显示保留样本数；静态文件不显示实时绘图暂停按钮。

滚轮和平移在每个动画帧合并提交，连续输入基于待提交坐标累计，保留每一步缩放和平移效果。重置、模式或来源改变、图表销毁时取消待提交手势。

曲线优先由 WebGL 2 绘制，uPlot 继续负责坐标轴、网格和交互。所有图表共享一个离屏 WebGL 画布与着色器，各图表持有自己的曲线缓冲，绘制后立即合成到该图表现有的 Canvas。这样多个图表共用一个上下文，合成也有实际耗时，需要计入性能评估。共享画布只在尺寸不足时扩大，裁剪和复制使用设备像素坐标。

GPU 缓冲按不可变 X/Y 数组引用复用；数据变化时更新，曲线删除或图表销毁时释放。时间轴通过二分只提交可见线段及边界邻点，自定义 X 保持原始连接顺序。GPU 坐标先减去源数据原点，再拆成高低两个 Float32；视口变换也使用拆分后的偏移，避免直接把大时间戳转为单精度。原始 Float64 样本继续用于光标、归档和统计。线段采用带抗锯齿圆端点的三角形，保留缺失数据的断开或跨越规则。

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

日志的完整数值缓存受系统可用内存预算管理，内存不足时明确停止加载。原始消息详情继续通过记录索引按需读取，保留各记录当时的 schema／订阅定义。实时普通时间图仅整理可见窗口；完整文件和任意自定义 X 视图首次整理仍有随样本量增长的成本。

缓存条数配置统一放在 `SessionConfig.limits`。Rust 的 `session/memory.rs` 读取系统可用内存并计算增长余量，前端缓存与解析器共用动态预算；`useMemoryBudget` 在应用级持续更新，事件确认同时反馈前端占用。实时历史可回收，新增文件数据超限则停止加载，不为预算抽样，也不因预算读数下降清空已加载日志。具体公式、确认机制和统计范围见 [缓存与流量限制](resource-limits.md)。I/O 的 `RawTextIndex` 增量维护逻辑行，参数表通过 `VirtualParameterList` 只渲染可见行；两者共用前缀和索引 `RowHeightIndex`。

UGS v1 的持久化格式仍使用普通 JSON 数组。保存流程捕获 Store 的不可变引用，逐块生成 JSON，定期让出前端执行时间，不把所有缓存展开为一个大数组。Rust `archive.rs` 接收分块、限制大小、流式检查完整 JSON，成功后以临时文件替换目标；失败保留原文件并清理临时文件。普通保存与自动恢复共用这条路径，单个归档上限为 256 MiB。

打开时在 Web Worker 中解析并校验嵌套字段：原始帧、消息、采样、图表范围、peer 和远程日志状态。校验通过后分批恢复缓存，再检查预算，最后一次性写入 Store，避免出现半个归档会话。归档任务串行执行，排队任务尚未捕获快照或解析文件。旧版可选字段使用默认值，旧版单个下载进度仍可读取。无效浮点值在解码消息中可表示为 `null`，不能绘制的采样不进入曲线缓存。

## 验证边界

测试文件统一放在根目录的 `test/frontend/` 和 `test/rust/`，分别镜像
`src/` 和 `src-tauri/src/` 的目录结构。生产源码中只保留 Rust 测试模块加载声明。
前端测试拥有独立的 TypeScript 配置，并通过 `@src/` 别名引用被测模块。
手动联调模拟器位于 `test/simulators/`，性能基准位于 `test/benchmarks/`。

本轮验证范围和可复现命令见 [重构验收记录](refactor-verification.md)。

前端测试包含多 peer 快照、目标参数命令、删除后的迟到事件、生命周期批处理顺序、归档往返、缓存保留与绘图交互。Rust 测试包含解析器、取消文件加载、目录事件序列化、协议目标选择和 TCP/UDP 回环通信。

涉及真实串口断连、飞控参数写入、固件升级或长期高频采样时，再进行对应的设备验证。
