# UAV GCS

基于 Tauri、Rust、React 的桌面地面站。通过串口、TCP Client、TCP Server、UDP 连接设备，解析协议并显示消息、曲线和协议专用面板。

- 实时协议：Raw、Terminal、MAVLink、Line CSV。
- 日志文件：HLG、HLOG、PX4 ULG；UGS 用于保存和恢复会话快照。
- MAVLink 工具：飞行状态、参数读写、设备日志下载与删除、PX4 NSH Shell。
- 应用工具：PX4 Bootloader 固件刷写、诊断日志、连接配置恢复。

## 开发启动

需要 Node.js/npm、Rust，以及当前操作系统的 Tauri 开发依赖。

```sh
npm install
npm run tauri dev
```

`npm run dev` 只启动前端开发服务器；设备连接、文件和原生窗口功能需要 Tauri 进程。

本地模拟器：

```sh
python3 test/simulators/mock_line_csv_tcp.py
python3 test/simulators/mock_drone_tcp.py
```

按模拟器输出的地址创建对应的 TCP Client 会话。MAVLink 模拟器还需要 Python 的 `pymavlink` 包。

## 设备终端

Zephyr 等设备的 USB 串口控制台使用 **Terminal** 协议。打开串口时会拉起 DTR；终端保留原始字节，支持设备返回的 ANSI 控制序列。

PX4 使用 **MAVLink** 连接，在 **Overview → Shell** 打开 NSH。收到 PX4 心跳后自动请求提示符；多客户端连接需要先选定客户端。离开 Shell 时释放远端终端，回来后重新打开；无响应或报错时可用右上角的重启按钮重试。

## 从哪里读代码

| 想了解的内容 | 入口 |
| --- | --- |
| 创建、连接、关闭会话 | [sessionActions.ts](src/services/sessionActions.ts) |
| 前后端数据契约 | [session.ts](src/models/session.ts)、[types.rs](src-tauri/src/session/types.rs) |
| 协议注册和支持的来源 | [registry.rs](src-tauri/src/protocol/registry.rs) |
| 设备收发和解析循环 | [worker.rs](src-tauri/src/session/worker.rs) |
| 协议数据如何变成前端事件 | [events.rs](src-tauri/src/session/events.rs) |
| 前端事件订阅与批处理 | [useSessionEvents.ts](src/services/useSessionEvents.ts) |
| 缓存配置、估算预算与 IPC 额度 | [bufferLimits.ts](src/models/bufferLimits.ts)、[cacheBudget.ts](src/store/session/cacheBudget.ts)、[delivery.rs](src-tauri/src/session/delivery.rs) |
| 状态仓库的组成 | [useSessionStore.ts](src/store/useSessionStore.ts)、[session/](src/store/session/) |
| 绘图实例、视口和数据窗口 | [PlotController.ts](src/components/session/plot/PlotController.ts)、[plot/](src/components/session/plot/) |
| 归档校验和分块保存 | [archiveSchema.ts](src/services/archiveSchema.ts)、[archive.rs](src-tauri/src/archive.rs) |
| 添加或选择会话面板 | [sessionPanelRegistry.ts](src/components/session/workspace/sessionPanelRegistry.ts) |

进一步阅读：

- [架构与状态归属](md/architecture.md)：会话、peer、协议和 UI 如何协作。
- [重构验收记录](md/refactor-verification.md)：回归范围、性能测量和实机验收事项。
- [缓存与流量限制](md/resource-limits.md)：预算、超限行为、配置归属和诊断信息。
- [新增协议指南](md/adding-protocol.md)：需要改哪些地方，以及如何验证。
- [HLG v1 格式](md/hlg-v1.md)与 [HLOG 格式](md/hlog解析方式.md)。
- [PX4 参数元数据维护](tools/px4-parameter-metadata.md)。

## 检查与构建

测试集中放在仓库根目录的 `test/`，按源码目录结构组织：

```text
test/
├── frontend/     # 前端单元测试、组件测试和 setup.ts
├── rust/         # Rust 单元测试与回环场景测试
├── benchmarks/   # 绘图与 I/O 文本处理性能基准
└── simulators/   # 手动联调用的 TCP 模拟器
```

前端测试通过 `@src/` 引用业务代码，由 `tsconfig.test.json` 单独进行类型检查。
Rust 测试通过 `#[cfg(test)]` 和 `#[path]` 从原模块加载，继续测试原实现的私有成员。

```sh
npm run typecheck
npm run lint
npm run test:run
npm run test:bench
npm run build
cargo test --manifest-path src-tauri/Cargo.toml --lib
cargo fmt --manifest-path src-tauri/Cargo.toml --check
```

打包桌面应用：

```sh
npm run tauri build
```

串口设备和飞控联调需要真实硬件。自动化测试覆盖解析、会话状态、TCP/UDP 回环通信和前端交互，但不替代硬件验证。
