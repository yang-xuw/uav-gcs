# Flying Hammer 执行器参数说明

本文说明当前执行器参数的名称、类型、单位、默认值和含义。定义来自：

- [`parameter_actuator.yaml`](../applications/flying_hammer/app/src/parameter_actuator.yaml)：输出、数量与舵机标定。
- [`parameter_allocation.yaml`](../applications/flying_hammer/app/src/parameter_allocation.yaml)：电机几何、倾转轴与传动关系。

当前生效状态：

| 参数类别 | 当前行为 |
| --- | --- |
| 输出端口、数量、输出频率、超时、DShot 速率、舵机标定及限速 | 启动时读取，保存后重启生效 |
| 电机位置、方向、km、倾转驱动列表、传动比例、倾转轴与轴心 | 已定义并支持读写、保存，尚未接入控制分配计算 |

当前分配器仍使用内置的四电机、三舵机布局，并按 1:1 传动处理舵机角度。
新增几何参数的默认值是独立的参数初始值，没有自动复制这套内置布局。

运行时测试的消息定义见[执行器测试协议](actuator-test-protocol.md)。测试目标是临时
RAM 状态，与本文的参数保存分开。地面站通过 Actuator test 面板发送，飞控需实现对应消息处理。

## 1. 编号、坐标和单位

| 概念 | 定义 |
| --- | --- |
| 参数索引 `i` | 0～15，例如 `motor.output[0]` 是电机 1 |
| 逻辑电机、舵机编号 | 从 1 开始；表示控制链路中的执行器身份 |
| `port` | 从 1 开始的物理 OUT 编号；0 表示未分配 |
| `tilt_servos` 中的编号 | 从 1 开始的逻辑舵机编号；0 表示驱动链结束 |
| 几何坐标系 | 机体系，X 向前、Y 向左、Z 向上，原点为重心 |
| 几何零位 | 所有舵机侧逻辑轴角度为 0 时的机构状态 |
| 位置 | m，相对零位时的重心原点 |
| 舵机轴角度、微调 | deg；舵机轴角速度限制为 deg/s |

`motor.output`、`servo.output` 都固定定义 16 项。`motor.count`、`servo.count`
只决定启用前多少项，不改变参数表长度；超出 count 的参数仍然存在。
例如 `motor.count=4` 启用索引 0～3。有效输出的 port 必须非零。

重复字段的稳定参数 ID 等于表中基址加 `i`。
例如 `servo.output[2].trim_deg` 的 ID 为 `0x05E2`。
数组类型中的长度是单个参数的元素数量，与重复项数量是两个概念：
`motor.output[0].tilt_ratios` 是一个含 16 个比例值的参数。

## 2. 公共输出参数

| 参数名 | ID | 类型 | 默认值 | 范围 | 含义 |
| --- | --- | --- | --- | --- | --- |
| `actuator.update_rate_hz` | `0x0303` | uint32 | 500 | 50～2000 Hz | 电机与舵机共享的输出处理频率 |
| `actuator.timeout_ms` | `0x0304` | uint32 | 50 | 5～1000 ms | 接受控制指令的最大年龄；电机指令失效后所有电机发送停转值 |

输出处理频率表示软件处理目标的频率，与舵机 PWM 周期频率、DShot 位速率分别设置。
例如处理频率 500 Hz、舵机 PWM 50 Hz、DShot600 可以同时使用。

舵机新指令也受 `timeout_ms` 的年龄检查。在一次解锁期间，没有新的有效舵机指令时
保留此前目标；它不会仅因电机指令超时而自动回零。未解锁时的舵机目标为逻辑 0°。

## 3. 电机参数

### 数量和协议

| 参数名 | ID | 类型 | 默认值 | 范围或允许值 | 含义 |
| --- | --- | --- | --- | --- | --- |
| `motor.count` | `0x0320` | uint32 | 0 | 0～16 | 启用前 N 个电机，0 表示关闭电机输出 |
| `motor.dshot_rate` | `0x0302` | uint32 | 600 | 150、300、600、1200 | 所有电机共用的 DShot 位速率，单位 kbit/s |

DShot 速率只支持上述四个离散值，参数元数据中的数值上下限为 150～1200。
当前电机输出使用 DShot。

### 每个电机

以下字段的完整前缀为 `motor.output[i].`，实际 ID 为基址加 `i`。

| 字段 | ID 基址 | 类型 | 默认值 | 范围 | 含义 |
| --- | --- | --- | --- | --- | --- |
| `port` | `0x0640` | uint32 | 0 | 0～32 | 物理 OUT 端口编号 |
| `position` | `0x0800` | float32[3] | `[0,0,0]` | 有限数值 | 零位时推力作用点相对重心的位置，m |
| `direction` | `0x0810` | float32[3] | `[0,0,1]` | 模长 0.999～1.001 | 零位时电机对机体产生推力的单位方向 |
| `km` | `0x0820` | float32 | 0.03 | 有限数值 | 带符号的反扭矩与推力比，单位 m |
| `tilt_servos` | `0x0830` | uint32[16] | 全 0 | 每项 0～16 | 从机身到电机排列的逻辑舵机驱动链 |
| `tilt_ratios` | `0x0840` | float32[16] | 全 1 | 有限数值，有效位置非零 | 与驱动链各位置对应的倾转角/舵机轴角度比 |
| `tilt_axes` | `0x0850` | float32[48] | 每组 `[1,0,0]` | 有限数值 | 各关节在零位机体系中的转轴，每三个元素为 XYZ |
| `tilt_origins` | `0x0860` | float32[48] | 全 0 | 有限数值 | 各关节转轴上的一点，相对零位重心的 XYZ，m |

`position` 包含电机在前后、左右、上下三个方向的力臂信息。
`direction=[0,0,1]` 表示零位推力向上，`[1,0,0]` 表示向前。
方向描述推力作用于机体的方向。

`km` 的符号直接决定反扭矩方向，关系为：

```text
反扭矩向量 = km × 推力向量
```

从推力正方向一侧朝电机看，正值对应 CW，负值对应 CCW；
0 表示模型忽略反扭矩。模型中的总电机力矩还包含位置与推力产生的力臂力矩。
`km` 不会向 ESC 发送改变转向的命令。归一化模型约定各电机推力系数为 1。

## 4. 舵机参数

`servo.count` 的 ID 为 `0x0321`，类型 uint32，默认 0，范围 0～16。
它启用前 N 个舵机，0 表示关闭舵机输出。

以下字段的完整前缀为 `servo.output[i].`，实际 ID 为基址加 `i`。

| 字段 | ID 基址 | 类型 | 默认值 | 范围 | 含义 |
| --- | --- | --- | --- | --- | --- |
| `port` | `0x0660` | uint32 | 0 | 0～32 | 物理 OUT 端口编号 |
| `frequency_hz` | `0x0540` | uint32 | 50 | 20～500 Hz | PWM 脉冲重复频率 |
| `angle_min_deg` | `0x0560` | float32 | -90 | -360～0 deg | 舵机侧角度下端点，同时作为角度到脉宽映射的下端点 |
| `angle_max_deg` | `0x0580` | float32 | 90 | 0～360 deg | 舵机侧角度上端点，同时作为角度到脉宽映射的上端点 |
| `pulse_min_us` | `0x05A0` | uint32 | 1000 | 500～2500 us | 最小 PWM 脉宽 |
| `pulse_max_us` | `0x05C0` | uint32 | 2000 | 500～3000 us | 最大 PWM 脉宽 |
| `trim_deg` | `0x05E0` | float32 | 0 | -90～90 deg | 叠加到舵机逻辑轴角度上的机械零位偏移 |
| `rate_limit_deg_s` | `0x0600` | float32 | 360 | 0～5000 deg/s | 舵机侧逻辑轴角速度限制，0 表示关闭软件限速 |
| `reverse` | `0x0620` | bool | false | false / true | 反转角度到脉宽的映射方向 |

### 角度、标定和限速

角度端点、trim、限速和 `ActuatorServoState.angle` 均使用舵机侧逻辑轴角度。
电机侧的传动比例将该角度换算为电机倾转角，比例不参与舵机自身的 PWM 标定。

输出按以下顺序计算，`dt_s` 为两次输出处理间的秒数：

```text
target = clamp(command_deg, angle_min_deg, angle_max_deg)
next = target
if rate_limit_deg_s > 0:
    step = rate_limit_deg_s * dt_s
    next = previous_applied_deg + clamp(target - previous_applied_deg, -step, step)
calibrated = clamp(next + trim_deg, angle_min_deg, angle_max_deg)
applied_deg = calibrated - trim_deg

fraction = (calibrated - angle_min_deg) / (angle_max_deg - angle_min_deg)
if reverse:
    fraction = 1 - fraction
pulse_us = round(pulse_min_us + fraction * (pulse_max_us - pulse_min_us))
```

0 表示跳过角速度限制，正值限制每次目标变化量，解锁和未解锁时均遵守此设置。
限速关闭后仍然应用角度端点、trim、reverse 和脉宽标定。

正常方向下，标定后的角度下端点对应最小脉宽，上端点对应最大脉宽；反向时交换。
默认标定的 -90°、0°、90° 分别对应 1000、1500、2000 us。
trim 为 10° 时，逻辑 0° 对应约 1556 us；正端逻辑 90° 会触及脉宽端点，
此时可达到的逻辑角度为 80°。微调会占用一侧可用行程。

`ActuatorServoState` 记录成功输出后的逻辑角度模型，包含限速和端点裁剪的影响，
没有舵机轴位置传感器反馈。

舵机标定字段之间的关系为：

```text
angle_min_deg < angle_max_deg
pulse_min_us < pulse_max_us
pulse_max_us <= floor(1000000 / frequency_hz)
abs(trim_deg) <= angle_max_deg - angle_min_deg
```

例如 PWM 为 500 Hz 时周期为 2000 us，最大脉宽不能超过 2000 us。

## 5. 电机与舵机的传动关系

`tilt_servos` 表示机构从机身到电机的关节顺序，不要求按舵机编号排序。
引用编号从 1 开始，表示逻辑舵机，不表示物理 OUT 端口。
第一个 0 结束驱动链，后续项均为 0；非零编号不得重复，也不得超过 `servo.count`。
全 0 表示电机没有舵机倾转驱动。

`tilt_ratios` 按驱动链的位置对应，不按舵机编号索引。
若电机 i 的驱动位置 k 引用逻辑舵机 j，则：

```text
电机倾转关节角[i][k] = tilt_ratios[i][k] × 舵机侧逻辑轴角度[j]
```

例如某个电机的 `tilt_servos=[1,3,0,...,0]`，
`tilt_ratios=[0.5,-2,1,...,1]`，含义为：

| 驱动位置 | 逻辑舵机 | 比例 | 角度关系 |
| --- | --- | --- | --- |
| 第 1 项 | 舵机 1 | 0.5 | 舵机轴转 90°，此关节转 45° |
| 第 2 项 | 舵机 3 | -2 | 舵机轴转 10°，此关节转 -20° |
| 后续项 | 无 | 忽略 | 驱动链已经结束 |

比例 1 表示同角度，负值表示机构传动反向；有效驱动位置的比例必须有限且非零。
多个电机可以引用同一个舵机并采用不同倍率，它们仍共享同一舵机轴角度。

电机自身的 `tilt_axes`、`tilt_origins` 定义零位时每一级关节的参考轴。
第 k 项驱动对应数组中的 `3*k`、`3*k+1`、`3*k+2` 三个元素，分别为 X、Y、Z；
轴向量无单位，轴心坐标单位为 m。未使用的关节项不参与几何计算。
地面站对有效关节分别校验轴向量模长，并提供 Normalize 操作，不对整个 48 元素数组归一化。
电机倾转关节角的正方向遵循对应转轴的右手定则。
多轴倾转按机构连接关系组合，各级关节轴会随上级机构运动；
零位机体系中的轴定义不会把所有轴固定在当前机体系中。

同一逻辑舵机可以在不同电机上对应不同的轴、轴心和传动比。
舵机参数仅描述输出标定，不提供全局几何轴。调整链条顺序时，舵机编号、传动比、
转轴三元组和轴心三元组应一起移动；新增条目的轴为 `[1,0,0]`，轴心为 `[0,0,0]`。
随角度变化的非线性传动仍需要进一步的机构信息才能表示。
目前参数库校验类型、数值范围和定义的模长约束；驱动链及有效比例的结构约束
尚未由控制分配模块加载验证。

## 6. 输出硬件能力

启用 STM32 执行器后端时，METADATA JSON 顶层增加可选的 `actuator_capabilities`，
与 `parameters` 同级。定义来自最终生效的 Devicetree，包含 overlay 的端口和 DMA 资源。
上位机无需板卡型号或内置表，也不能依据 port 参数的范围推断可用硬件。以下仅展示部分端口：

```json
{
  "actuator_capabilities": {
    "format_version": 1,
    "ports": [
      {"id": 1, "name": "OUT1", "group": 1, "protocols": ["pwm", "dshot"]},
      {"id": 2, "name": "OUT2", "group": 1, "protocols": ["pwm", "dshot"]},
      {"id": 12, "name": "OUT12", "group": 3, "protocols": ["pwm"]}
    ],
    "groups": [
      {"id": 1, "shared_protocol": true, "shared_rate": true},
      {"id": 3, "shared_protocol": true, "shared_rate": true}
    ],
    "limits": {"exclusive_ports": true, "max_dshot_channels": 4}
  }
}
```

- `ports[].id` 是非零物理端口编号，与电机/舵机的 port 参数对应；名称用于显示，编号可不连续。
- `ports[].group` 引用本对象的分组 ID，不要求上位机理解底层定时器。端口和分组 ID 分别唯一。
- 当前电机使用 DShot、舵机使用 PWM；只有 `protocols` 包含对应协议的端口才能选择。0 只表示未分配，有效输出必须使用报告的非零端口。
- `shared_protocol` 为 true 时同组必须使用同一协议；`shared_rate` 独立控制同组、同协议的速率是否必须一致。PWM 的 Hz 与 DShot 的 kbit/s 不比较。当前 STM32 各组为 true/true。
- `exclusive_ports` 决定启用输出是否必须独占端口；`max_dshot_channels` 是整个后端的共享池容量，不是每组容量。检查仅计算小于 motor.count/servo.count 的启用项。
- DShot 选项来自 `motor.dshot_rate` 的 `enum` 对象映射，键为整数十进制字符串，值为显示名称；SET 仍发送 UINT32 数值。PWM 范围来自各 frequency_hz 参数，最大脉宽不超过 PWM 周期。

能力对象自身格式版本为 1，外层 METADATA 仍为 1，MAVLink 帧格式不变。能力是只读定义，
不分配参数 ID，不参与 SET、FRAM 保存和用户配置导入导出；内容变化会更新元数据哈希。
运行占用、当前配置和错误统计另属运行状态。缺少能力对象或不支持其版本时，仍能普通参数读写，
但不能推断硬件资源。未知可选 JSON 字段应被忽略。

固件在配置输出时仍会检查端口和分组冲突。单项 SET 成功仅表示该值合法且已保存，
不表示整份跨参数配置通过启动检查或已生效。

所有 float32 参数都要求有限值，表中的范围均包含端点。
