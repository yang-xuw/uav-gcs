# Flying Hammer 控制遥测

消息定义在 [`development.xml`](param_mavlink/development.xml)。
上位机应使用同一 XML 及其引用的 `common.xml` 生成 MAVLink 2 编解码代码。
字段的线序由 MAVLink 生成器决定，不要直接按 XML 顺序拼接字节。
自定义 ID 属于本产品私有范围，未向 MAVLink 全局注册。

## 消息与数据来源

| ID | 消息 | 核心数据 | 来源 |
| --- | --- | --- | --- |
| 32 | `LOCAL_POSITION_NED` | 实际估计位置 `x/y/z`、速度 `vx/vy/vz` | `VehicleLocalPosition` |
| 85 | `POSITION_TARGET_LOCAL_NED` | 控制器期望位置、实际使用的速度目标、有效轴掩码 | `LocalPositionSetpoint` |
| 200002 | `HAMMER_THRUST_TORQUE_SETPOINT` | `thrust[3]`、`torque[3]` | `ControlAllocationSetpoint` |
| 200003 | `HAMMER_MOTOR_SETPOINT` | `count`、`unit`、`value[16]` | `ActuatorMotors` |
| 200004 | `HAMMER_SERVO_SETPOINT` | `count`、`angle[16]` | `ActuatorServos` |

每条消息只有一个 `time_boot_ms`。位置、速度和控制器指令使用反馈采样时间；
电机、舵机使用分配输出时间。时间单位是开机后的毫秒，按 MAVLink 的 `uint32` 规则回绕。
重复发送缓存数据不会刷新这个时间。尚无有效数据的 stream 不发送；
电机或舵机数量为零时也不发送。停用控制后可能继续收到最后一条目标的缓存，
上位机应结合时间戳和飞行状态判断它是否仍在更新。

这些消息都是只读遥测，不是上位机控制电机或舵机的输入接口。

运行时执行器测试另见[执行器测试协议](actuator-test-protocol.md)，使用独立的目标和应答
消息；本文的 SETPOINT 消息继续作为只读遥测。

## 坐标和单位

- 位置、速度采用本地 **NED** 约定，单位分别为 m、m/s。
- 推力、力矩指令采用机体 **FRD**：X 向前、Y 向右、Z 向下。
- 飞控内部使用机体 FLU 和本地 Z-up；发出时转换为 `(x, -y, -z)`。
  这与现有姿态消息使用相同的本地 X 航向参考，不进行地理 ENU/NED 的 X/Y 交换。
  没有绝对航向参考时，这个本地 North 参考不代表已经对准地理北。
- 推力是**归一化控制指令**，正升力对应 FRD 的负 Z。
  力矩字段是角速度控制器的原始输出，由分配器应用几何尺度，**不是 N·m**，
  也不能假设每轴范围是 `[-1, 1]`。
- 舵机角度在线上使用 **rad**；内部 topic 的 deg 在发送时转换。
  角度是逻辑舵机轴的目标，不包含硬件 trim、reverse 或 PWM 换算。
  坐标基变换同时变换关节轴，逻辑轴角自身不翻转符号。

本地坐标原点与估计器及设定值生成器一致。这里的“实际”是估计器状态，不是外部真值。
标准消息语义参考 [LOCAL_POSITION_NED](https://mavlink.io/en/messages/common.html#LOCAL_POSITION_NED)、
[POSITION_TARGET_LOCAL_NED](https://mavlink.io/en/messages/common.html#POSITION_TARGET_LOCAL_NED)
和 [MAV_FRAME](https://mavlink.io/en/messages/common.html#MAV_FRAME)。

## 期望位置和速度

速度字段取位置控制器本次实际使用的参考值：

```text
velocity_target = clamp(velocity_feedforward + Kp * position_error, -max_velocity, max_velocity)
```

未开启位置反馈的轴省略位置误差项；未开启速度控制的轴没有速度参考。
上位机不应把 `TrajectorySetpoint.velocity` 的前馈值当作速度 PID 的完整目标。

`POSITION_TARGET_LOCAL_NED.coordinate_frame` 固定为 `MAV_FRAME_LOCAL_NED`。
位置或速度未控制的轴使用 NaN，并设置对应 `POSITION_TARGET_TYPEMASK` ignore 位。
仅定高模式的 X/Y 轴也按此处理。加速度和航向不在这条遥测范围内，
其字段保持零并设置 ignore 位；上位机必须应用 `type_mask`，不能将这些零当作目标。

## 电机和舵机编号

数组下标 `i` 表示逻辑电机或舵机编号 `i+1`，不表示硬件 `OUT` 端口。
只使用前 `count` 项，其余项填零。当前上限为 16；数量由实际发布指令的模块提供，
不读取可能尚未重启应用的参数新值。硬件端口映射使用已有执行器参数。

电机包中 `unit` 使用 `HAMMER_MOTOR_SETPOINT_UNIT`，对整个数组生效：

| 值 | 枚举 | 含义 |
| --- | --- | --- |
| 0 | `HAMMER_MOTOR_SETPOINT_UNIT_NORMALIZED` | `[0, 1]` 归一化电机指令 |
| 1 | `HAMMER_MOTOR_SETPOINT_UNIT_RPM` | 非负目标转速，rpm |

**当前固件只发送 `unit=0`**。RPM 表示已经定义，当前没有转速换算模型，
不生成 RPM 数值。归一化值不代表转速比例，不能乘一个假定最大转速换算。
这些都是分配目标，尚未经过输出模块的解锁、安全限幅及协议转换，也不是 ESC 转速反馈。

## 频率和调度

新增五条 stream 默认在 `mavlink.default_link` 指定链路以 **50 Hz** 发送。
没有新增频率参数。上位机通过标准
[`MAV_CMD_SET_MESSAGE_INTERVAL`](https://mavlink.io/en/messages/common.html#MAV_CMD_SET_MESSAGE_INTERVAL)
调整接收该命令的链路：

| COMMAND_LONG 参数 | 内容 |
| --- | --- |
| `command` | 511 |
| `param1` | 消息 ID，例如 200003 |
| `param2` | 微秒间隔；20000 为 50 Hz，100000 为 10 Hz，2000000 为 0.5 Hz |
| `param2=-1` | 停止该链路的这条 stream |
| `param2=0` | 恢复开机默认频率，可能为零 |
| 其他参数 | 0 |

使用飞控的 system/component ID 作为目标地址。飞控返回 `COMMAND_ACK`：
成功为 `ACCEPTED`，未知 stream 为 `UNSUPPORTED`，无效参数为 `DENIED`。
最小间隔为 2000 us，最大为 `INT32_MAX` us；正的非整数间隔向上取整到微秒。
`COMMAND_INT` 也支持相同的两个参数。频率修改不持久化；HEARTBEAT 固定 1 Hz，不能修改。

每条物理链路当前有 4 个 TX 帧槽，包括正在发送和排队的帧。
调度器每 2 ms 按链路公平轮转检查到期消息；TX 缓冲满时保留该 stream 的到期时间和位置，
下一轮继续尝试最新数据，其他链路仍正常发送。不堆积或补发每个旧采样。
统计中的 `dropped` 包括未成功入队的尝试次数，拥塞后仍会重试最新数据。

新增消息只需实现并注册 stream，不必手工分配相位或增加缓存槽。
新增 stream 默认 50 Hz；需要特别的开机频率时，在 stream manager 的开机策略中指定。
缓存用来吸收突发，总带宽决定能长期维持的发送速率。
