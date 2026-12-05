# 新增协议

本文面向已经能运行工程、希望增加协议或文件解析器的开发者。通用消息和曲线通常无需新增前端面板。

## 1. 实现解析器

在 `src-tauri/src/protocol/` 添加模块并实现 `ProtocolAdapter`，在 `protocol/mod.rs` 声明模块。

- `on_rx` 接受任意分块。半包留在解析器内部；一次输入可能产生零个或多个消息。
- 输出 `DecodedMessage`、`ChannelDescriptor` 和数值采样。来源字段由会话事件边界补齐，不在解析器里绑定 session/peer。
- 数值采样写入 `ProtocolOutput.channel_samples`（`protocol/samples.rs` 的 `ChannelSamples`），按通道追加时间戳/值对，不能绘制的非有限值直接丢弃。日志文件动辄上千万个采样，记录类型固定的格式应在解析 schema 或格式时一次生成通道键，每批只用 `slot` 解析一次通道位置，再用 `push_to` 追加；不要为每条记录拼接键字符串或构造完整消息。最终消息摘要可保留每种消息的最新记录，在文件结束时再解码。
- 不支持发送时，`build_tx` 返回明确错误。
- 文件解析器实现 `on_input_closed`，区分完整文件与可用的截断尾部。
- 单次解析工作要有界。有完整记录留在内部时，`has_pending_input` 返回 true；这保证 worker 能继续排空，也能及时取消。

可以参考 `line_csv.rs` 的流式半包处理，以及 `hlg.rs` 的文件 schema/记录解析。

## 2. 在注册表声明能力

在 `protocol/registry.rs` 的 `PARSERS` 中添加一项：

| 字段 | 用途 |
| --- | --- |
| `id` / `name` | 稳定 ID 与展示名称 |
| `source` | `Live` 或 `File` |
| `extensions` | 文件来源支持的扩展名；不含点 |
| `decoded` / `numeric` | 是否显示 Messages / Plots |
| `panel` | 可选的协议专用面板 ID |
| `tx` | 是否提供协议发送模板 |
| `indexed_plot` | 是否实现按时间范围查询曲线 |
| `message_history` | 是否实现原始日志按序号或微秒时间戳读取消息；对应 `query_message` |
| `create` | 创建独立解析器实例 |

创建窗口、文件打开入口和来源校验都读取这个注册信息。普通新协议可使用 `ParserConfig::Custom` 的 ID。

当前工厂只提供默认配置。显式的非空 options 会返回不支持错误。若要增加选项，应同时实现校验、解析器构造和 peer 解析器构造，并补上行为测试。

## 3. 需要业务事件时扩展明确的契约

普通遥测继续使用通用消息和通道。参数或文件传输等业务有额外状态时：

1. 在 `protocol/events.rs` 定义业务事件。
2. 在 `session/events.rs` 处理事件、附加来源并发送 IPC。
3. 同步 Rust 的 `session/types.rs` 和前端 `models/session.ts`。
4. 在 `models/sessionEvents.ts` 声明事件名与载荷关系，接入 `useSessionEvents.ts` 与对应 reducer。所有事件继续经 `SessionEmitter` 的有序事件流发送，使用 JSON 信封并保留连接代次；数值采样已使用二进制帧，不要再为逐点数据新增 JSON 事件。
5. 在 `test/rust/session/events.rs` 扩充序列化契约样本，更新样本后运行前端类型检查和事件桥测试。

快照必须在最外层携带来源，即使内容为空也能正确更新。不要用“非空列表中的第一项”推断 session/peer。

## 4. 确实需要专用 UI 时注册面板

在 `components/session/` 下添加面板，并在 `workspace/sessionPanelRegistry.ts` 注册可用条件和面板 ID。通过 `sessionPanelModules.ts` / `sessionPanelViews.tsx` 接入懒加载。

使用 `sessionActions.ts` 进行会话操作，使用 `SessionBridge.ts` 发送协议命令。设备操作必须保留当前 peer；不要让面板卸载决定下载、重复发送等后台任务的生命周期。

## 5. 验证

新增测试放在 `test/`，按被测源码的相对路径组织。例如，协议模块
`src-tauri/src/protocol/example.rs` 的单元测试放在
`test/rust/protocol/example.rs`；前端组件测试放在 `test/frontend/components/`。
Rust 模块通过 `#[cfg(test)]` 和 `#[path]` 加载外置单元测试，前端测试通过
`@src/` 导入业务模块。

至少覆盖：拆包、连续多帧、坏输入后继续解析、不同 peer 的独立状态。文件协议还要覆盖空文件、尾部截断、分批排空与取消。

```sh
cargo test --manifest-path src-tauri/Cargo.toml --lib
npm run typecheck
npm run test:run
npm run lint
npm run build
```

添加带有跨端载荷的新事件时，同时测试 Rust 序列化结构和前端应用结果。新增文件格式可通过 `sessionSource` 的元数据测试验证入口，不需要复制一份前端扩展名判断列表。

更新已审核的 IPC 契约样本：

```sh
UPDATE_SESSION_CONTRACTS=1 cargo test --manifest-path src-tauri/Cargo.toml --lib typescript_session_contract
npm run typecheck
npm run test:run -- test/frontend/services/useSessionEvents.test.tsx
```

`test/frontend/fixtures/sessionContracts.generated.ts` 只由该 Rust 测试生成，不手动修改。
