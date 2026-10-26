# Flying Hammer 执行器测试协议

用于上位机临时调节电机输出和舵机角度，不修改参数。
字段定义见 [development.xml](param_mavlink/development.xml)。

地面站已接入 Actuator test 面板和周期发送；飞控端需实现目标处理、ACK 和超时停止。

## 消息

使用 MAVLink 2，两条消息：

| ID | 消息 | 方向 | payload 长度 |
| ---: | --- | --- | ---: |
| 200010 | `HAMMER_ACTUATOR_TEST` | 上位机 → 飞控 | 136 B |
| 200011 | `HAMMER_ACTUATOR_TEST_ACK` | 飞控 → 上位机 | 3 B |

### HAMMER_ACTUATOR_TEST

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `motor_value` | float[16] | 电机归一化指令，范围 0～1，0 表示停转 |
| `servo_angle` | float[16] | 逻辑舵机轴角度，单位 rad |
| `motor_mask` | uint16 | 需要测试的电机，bit 0 对应 M1，依此类推 |
| `servo_mask` | uint16 | 需要测试的舵机，bit 0 对应 S1，依此类推 |
| `timeout_ms` | uint16 | 本次目标的有效时间，1～3000 ms；0 表示停止全部测试 |
| `target_system` | uint8 | 目标飞控 system ID |
| `target_component` | uint8 | 目标飞控 component ID |

数组下标 `i` 对应逻辑编号 `i+1`，与物理 OUT 端口无关。未选中的数组项忽略，
发送端填 0 即可。舵机值沿用现有逻辑轴方向，飞控处理 trim、reverse 和限速，
上位机只需把界面的度数转换为 rad，不叠加传动比。

### HAMMER_ACTUATOR_TEST_ACK

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `target_system` | uint8 | 请求方 system ID |
| `target_component` | uint8 | 请求方 component ID |
| `result` | uint8 enum | 0 ACCEPTED：接受；1 INVALID_ARGUMENT：输出编号、数值或时限无效；2 DENIED：当前状态不允许测试 |

每条请求回复一次 ACK，沿请求链路返回。ACK 表示请求处理结果，不表示机械运动完成。

## 使用规则

1. 直接发送目标即可开始或更新测试，无需先查询或申请会话。
2. 每帧给出完整测试集合，新帧替换上一帧；移除某个 bit 后，对应电机停转、
   舵机按已有的限速回逻辑零位。未参与测试的执行器保持原来的上锁输出。
3. 接受新目标时重新计时。建议每 50 ms 发送一次，`timeout_ms=500`。
   点击停止时先停止周期发送，再发送 `timeout_ms=0`；此时掩码和数组不参与处理。
   超时也执行同样的停止动作：电机停转，参与测试的舵机回逻辑零位。
4. 飞控按目标地址处理，只允许在上锁状态测试。选中输出须存在，电机值须有限且在
   0～1 内，舵机角度须有限且在已配置的范围内。请求无效时整帧拒绝，不更新目标或时限。
   测试期间若解锁，结束测试并清除测试目标。

这保留了标准 [MAV_CMD_ACTUATOR_TEST](https://mavlink.io/en/messages/common.html#MAV_CMD_ACTUATOR_TEST)
的目标值、超时和上锁约束，并使用数组同时控制多个输出、用 rad 表达舵机角度。

## 示例

同时测试 M1 和 S3：

```text
target_system = 1
target_component = 1
motor_mask = 0x0001
servo_mask = 0x0004
motor_value[0] = 0.1
servo_angle[2] = 0.523599   # 30°
timeout_ms = 500
其余数组项 = 0
```

持续发送即可保持目标。停止时向同一目标发送 `timeout_ms=0`，掩码和数组填 0。

## 编码验证

```sh
# pymavlink 生成样本；--check-c 额外比较 C 编码结果。
python3 tools/generate-actuator-test-vectors.py --check --check-c
cargo test --manifest-path src-tauri/Cargo.toml --lib actuator_test_messages --offline
```

有意修改 XML 后，去掉 `--check` 重新生成样本，不手改生成文件。
原生发送逻辑另有 `actuator_test` 测试，覆盖周期更新、停止、无应答、页面更新中断和解锁。
自动化与页面模拟不替代飞控实机联调。

## 地面站入口

Actuator 页模型下方的测试条默认只做本地预览。点击 **Send to flight controller** 后，
Rust 每 50 ms 发送最新目标，使用 500 ms 的飞控超时。UI 每 100 ms 更新原生任务，
500 ms 无 UI 更新时停止；飞控拒绝或 1 s 无 ACK 也会停止并报告原因。
关闭发送、离开页面或切换设备时停止周期发送并发送停止帧，不自动恢复。
所有已分配端口的输出进入测试集合，未分配端口的输出只预览。发送原始滑块目标，
不发送本地限速后的值；飞控使用自身已生效的标定与限速。

相关文档：[执行器参数](actuator-configuration.md)、[控制遥测](mavlink-telemetry.md)。
