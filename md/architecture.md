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

HLOG 的 `schema.rs` 解析内嵌格式与记录，`index.rs` 维护 Min/Max 索引，`query.rs` 按视口读取源文件。ULG 的 `schema.rs` 负责嵌套字段解码，`flight.rs` 负责飞行概览派生通道。Bootloader 的 `wire.rs`、`detection.rs`、`flash.rs` 分别负责线协议、发现设备、刷写流程。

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
| 日志文件 | Rust 解析文件，前端保存样本或按视口查询 | 有 | 不可以 |
| UGS 归档 | 直接恢复前端快照 | 无 | 不可以 |

`models/sessionSource.ts` 集中判断来源。归档虽然使用文件路径，也不应触发连接或索引查询。例如由 HLOG 保存的 UGS 使用快照里的样本，不向不存在的文件 worker 请求数据。

协议的 `sourceKind`、文件扩展名和 `indexedPlot` 能力由 Rust 注册表提供。创建会话窗口和文件选择器读取这些信息。

## 三层身份

- `sessionId`：一次连接配置或打开的文档。
- `peerId`：同一 TCP Server/UDP 会话里的某个远端。
- MAVLink `systemId/componentId`：远端内部的逻辑设备地址。

发送参数时同时保留 peer 和 MAVLink 地址。多个 peer 存在时，协议命令必须选定目标；Raw 字节广播仍由 transport 的独立发送路径处理。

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
| `workspaceSlice` | 当前面板、动态标签、图表配置 |
| `mavlinkStats` | 心跳摘要、来源统计和丢包统计 |
| `peerFilters` / `selectors` | 读取和筛选状态 |
| `cacheBudget` / `cacheMemory` | 按会话估算保留量、回收实时历史、拒绝超限加载 |

IPC 类型放在 `models/session.ts`，图表配置放在 `models/plot.ts`。Store 不从 React 组件导入类型。IPC 调用放在 `SessionBridge.ts`；它不承担会话业务流程。事件名与载荷的对应关系由 `models/sessionEvents.ts` 的可辨识联合类型约束。

类型仍由 Rust 与 TypeScript 分别声明。`test/rust/session/events.rs` 用真实 Rust 序列化生成契约样本，普通 Rust 测试检查样本是否过期；前端通过 `satisfies` 检查类型，并将样本送入实际事件桥与 Store。这能发现样本覆盖的字段命名、可空性和枚举变化。协议变化时需要扩充样本，不能只更新快照绕过检查。

## 串口终端与 PX4 Shell

`TerminalPanel` 和 `MavlinkShellPanel` 共用 `terminal/TerminalView`。该组件管理 xterm、尺寸适配、输出游标和串行输入队列。输出 ID 按完整字符串比较，不能对 `generation:sequence` 使用 `parseInt`。会话、连接代次或来源变化会创建新终端；断连和卸载使旧输入队列及迟到错误失效。串口打开时显式启用 DTR，支持等待主机就绪的 USB CDC 控制台；此行为与 [Zephyr 的 CDC 控制台用法](https://docs.zephyrproject.org/latest/services/connectivity/usb/device/usb_device.html#console-over-cdc-acm-uart)对应。

PX4 Shell 从实时 MAVLink 会话的 Overview 打开，作为动态页签注册。`services/MavlinkShell.ts` 串行化打开、输入和关闭操作，携带连接代次、peer、飞控地址和独立 Shell ID。后端管理器拒绝旧代次命令，解析器用 Shell ID 拒绝旧输入和过期关闭。多客户端或同一来源存在多架 PX4 时，需要明确选择目标。

Rust `mavlink/shell.rs` 按 [PX4 MAVLink Shell](https://docs.px4.io/main/en/debug/mavlink_shell) 的 SERIAL_CONTROL 协议收发：70 字节分包，打开时请求提示符，保持 GCS 心跳，关闭时释放 Shell；启用 MAVLink 2 扩展字段以传递目标地址。接收时校验设备、回复标志、源地址、目标地址和长度，输出进入独立业务事件，不展开为绘图通道。前端为 NSH 将 Enter 转成 LF，并处理仅带 LF 的输出。

Shell 历史最多保留 4096 个输出块，计入统一缓存预算，内存紧张时可回收。它只服务当前交互，不进入 UGS 快照；连接重新开始和删除会话时一起清理。

## 采样、绘图与归档

`ChannelSampleBuffer` 使用不可变的 Float64 数据块保存时间戳和值，同一块内共享会话、通道与 peer 信息，读取时才构造采样对象。追加数据时共享已经完成的历史块；实时会话超过内存预算时回收最早的数据块。旧快照不会被新采样修改，数值保留 JavaScript 双精度，保留范围内不抽掉 ULG 样本。缓存估算包含完整数组分配及共享身份信息，部分丢弃但尚未释放的数据块仍计入预算。

绘图模块按职责组织：

| 模块 | 职责 |
| --- | --- |
| `PlotChartPanel` | 字段选择、工具栏、图例和界面组装 |
| `usePlotController` / `PlotController` | React 输入同步、uPlot 实例、帧调度和资源释放 |
| `PlotViewport` / `interactions` | 坐标范围、跟随、缩放和平移 |
| `IndexedPlotSource` | 索引查询、防抖和迟到响应失效 |
| `sampleWindow` / `data` | 时间窗口查找、跨通道合并、自定义 X 插值 |
| `cursor` / `PlotTooltip` | 光标数据与浮层渲染 |

有序采样通过二分定位可见窗口，保留左右相邻点以维持边界插值；随后合并有序序列，避免每帧建立全量时间戳集合和映射。偶发乱序数据先排序其不可变快照。实时缩放根据完整保留数据确定跟随边界；暂停时保持上一次显示的采样快照，平移可查看该快照内的其他历史。重置视图重新捕获并显示全部保留数据，运行中的时间图随后按此跨度跟随新数据，自定义 X 图则恢复自动适配完整范围。文件解析完成后显示全部保留样本。

HLOG 的时间图按视口查询 Rust 索引，放大后读取原始样本；原始文件路径需要保持可读。ULG 分批输出采样，后端不再复制保留全量数值历史。其他来源和自定义 X 图使用前端保留的样本。实时普通时间图仅处理可见窗口；完整文件视图和任意自定义 X 视图仍需处理全部选定数据，成本随样本量增长。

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
