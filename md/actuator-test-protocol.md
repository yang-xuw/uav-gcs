# Flying Hammer 执行器测试协议

用于上位机临时设置电机输出和舵机角度，不修改参数。消息定义以
[`development.xml`](../applications/flying_hammer/app/development.xml) 为准，
双方使用同一份 XML 生成 MAVLink 2 编解码代码，不手工拼接 payload。

## 消息

| ID | 消息 | 方向 | 最大 payload 长度 |
| --- | --- | --- | --- |
| 200010 | `HAMMER_ACTUATOR_TEST` | 上位机 → 飞控 | 136 B |
| 200011 | `HAMMER_ACTUATOR_TEST_ACK` | 飞控 → 上位机 | 3 B |

MAVLink 2 会裁掉 payload 尾部的零字节，实际长度可以更短。
例如目标 component 非零时，`result=ACCEPTED` 的 ACK payload 为 2 B；
生成的解码器会补回末尾的零。

### HAMMER_ACTUATOR_TEST

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `motor_value` | float[16] | 归一化电机指令，范围 0～1，0 表示停转 |
| `servo_angle` | float[16] | 逻辑舵机轴目标角，单位 rad |
| `motor_mask` | uint16 | 选中的电机，bit 0 对应 M1 |
| `servo_mask` | uint16 | 选中的舵机，bit 0 对应 S1 |
| `timeout_ms` | uint16 | 从飞控收到请求起的有效期，1～3000 ms；0 表示停止全部测试 |
| `target_system` | uint8 | 飞控 system ID |
| `target_component` | uint8 | 飞控 component ID |

数组下标 `i` 对应逻辑编号 `i+1`，通过 `motor.output[i].port` 和
`servo.output[i].port` 映射到物理 OUT。未选中项忽略，发送端填零即可。
输出数量、映射和标定采用执行器模块启动时加载的配置，修改后需要重启生效。

舵机沿用现有逻辑关节轴的正方向；它是独立的轴角，不进行 NED/FRD 分量变换。
上位机仅将界面的度数转换为 rad，不叠加传动比、trim 或 reverse。
飞控按 `[angle_min_deg - trim_deg, angle_max_deg - trim_deg]` 的逻辑角度范围检查，再使用现有舵机输出处理限速、trim、reverse
和 PWM 换算。归一化电机指令不换算 RPM。

两个目标地址都必须精确匹配飞控配置，默认均为 1；广播地址 0 和其他目标被忽略。

### HAMMER_ACTUATOR_TEST_ACK

| 字段 | 类型 | 含义 |
| --- | --- | --- |
| `target_system` | uint8 | 请求方 system ID |
| `target_component` | uint8 | 请求方 component ID |
| `result` | uint8 enum | 下表中的处理结果 |

| result | 名称 | 含义 |
| --- | --- | --- |
| 0 | `ACCEPTED` | 已接受并替换测试目标，或已接受停止请求 |
| 1 | `INVALID_ARGUMENT` | 所选输出不存在、数值不合法或时限超出范围 |
| 2 | `DENIED` | 当前状态不允许、请求排队后已过期，或服务忙/未就绪 |

结果由执行器模块处理请求后产生，沿原请求链路回复给原请求方。
ACK 表示请求处理结果，不表示机械运动完成，也不表示驱动已经成功写入硬件。
协议没有事务编号，不应使用 ACK 推断具体执行器的当前位置。

## 更新、停止与状态限制

1. 发送目标即可开始或更新，无需查询或申请会话。每帧是完整测试集合，
   接受后替换上一帧；不是增量更新。移除某个 bit 后，对应电机停转，
   舵机按配置限速回逻辑零位。未选中输出保持通常的上锁输出。
2. 建议每 50 ms 发送一次，`timeout_ms=500`。每次接受新目标都重新计时，
   起点为该请求的飞控接收时间，排队不会延长有效期。
3. 点击停止时先停止周期发送，再发送 `timeout_ms=0`。此时掩码、数组不参与
   校验。超时执行相同的停止动作：电机停转，舵机限速回零。
   有效的非零时限配合两个零掩码，也会清空测试集合。
4. 只允许在上锁、无急停且没有 ESC 命令正在排队或执行时测试。
   飞控还必须持续收到新鲜的飞行模式状态。测试期间禁止插入 ESC shell 命令。
5. 解锁或模式状态超过 100 ms 未更新，立即清除测试；再次上锁不会恢复旧目标。
   急停同样清除测试，电机停转，舵机遵循现有急停规则保持已应用角度，
   急停解除后限速回零。
6. 电机所选值必须有限且在 0～1 内；舵机所选值必须有限且在配置范围内。
   一项不合法就整帧拒绝，不更新上一目标，也不刷新其截止时间。
   无效的未选中数组项不影响请求。

正常停止和超时的输出变化发生在执行器循环中，默认周期 2 ms。
上锁状态之外的停止请求会被拒绝，此时测试已由状态切换自动终止。

飞控最多保留 8 个待回复请求，满时拒绝新增请求，避免 topic 历史覆盖尚未处理的请求。
没有可用执行器模块时，请求在有效期到达后返回 `DENIED`；停止请求等待上限为 3 s。
ACK 遇到临时发送拥塞会最多重试 100 ms，期间不会重复执行测试请求。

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

持续发送即可保持目标；停止时向同一地址发送 `timeout_ms=0`，掩码和数组填零。

## 飞控内部链路

`Mavlink` 接收消息后，由 `ActuatorTestServer` 发布 `ActuatorTest` topic；
`ActuatorOutput` 顺序读取、整帧校验并替换目标，再发布 `ActuatorTestAck`。
服务使用内部请求编号关联 ACK 和原始链路，该编号不进入线上消息。
测试直接复用电机和舵机输出，不经过控制分配，不需要额外参数或 Kconfig 开关。
