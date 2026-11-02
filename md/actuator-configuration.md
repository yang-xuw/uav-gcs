# Flying Hammer 执行器参数说明

本文说明当前执行器参数的名称、类型、单位、默认值和含义。定义来自：

- [`parameter_actuator.yaml`](../applications/flying_hammer/app/src/parameter_actuator.yaml)：输出、数量与舵机标定。
- [`parameter_allocation.yaml`](../applications/flying_hammer/app/src/parameter_allocation.yaml)：电机几何、倾转轴与传动关系。

当前生效状态：

| 参数类别 | 当前行为 |
| --- | --- |
| 输出端口、数量、输出频率、超时、DShot 速率、舵机标定及限速 | 启动时读取，保存后重启生效 |
| 电机位置、方向、km、倾转驱动列表、传动比例、倾转轴与轴心 | 分配器启动时读取，保存后重启生效 |

分配器按 `motor.count`、`servo.count` 和下述几何参数建立模型，电机位置和关联关系
由参数给出。全驱动舵机目标使用原三舵机构型的解析公式，适用约定见下文。
`motor.count=0` 时停止分配输出。几何参数的默认值没有复制旧布局；位置全零、
方向向上等初值不表示完整机型。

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
| `actuator.timeout_ms` | `0x0304` | uint32 | 50 | 5～1000 ms | 接受控制指令的最大年龄；失效后选择归一化零油门，当前映射为 DShot 48 |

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

DShot 速率通过 `enum` 定义上述四个离散选项，数值上下限为 150～1200。
不在枚举中的数值会在参数写入时被拒绝，例如 500。
当前电机输出使用 DShot。

当前调试映射将归一化 `[0,1]` 线性映射为 DShot `48..2047`，包括零油门。
上电、未解锁、急停和指令超时也发送 48，不发送协议停转值 0；这些状态不再保证
电调停转。零油门完整帧为 `0x0606`，遥测请求位为 0。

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
| `tilt_axes` | `0x0850` | float32[48] | 16 组 `[1,0,0]` | 有效 XYZ 组模长 0.999～1.001 | 每级倾转关节的零位轴方向，按驱动链位置排列 |
| `tilt_origins` | `0x0860` | float32[48] | 全 0 | 有限数值 | 每级倾转轴上任意一点的零位位置，m，按驱动链位置排列 |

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
| `angle_min_deg` | `0x0560` | float32 | -90 | -360～0 deg | 舵机标定角度下端点，叠加 trim 后的角度以此映射到脉宽 |
| `angle_max_deg` | `0x0580` | float32 | 90 | 0～360 deg | 舵机标定角度上端点，叠加 trim 后的角度以此映射到脉宽 |
| `pulse_min_us` | `0x05A0` | uint32 | 1000 | 500～2500 us | 最小 PWM 脉宽 |
| `pulse_max_us` | `0x05C0` | uint32 | 2000 | 500～3000 us | 最大 PWM 脉宽 |
| `trim_deg` | `0x05E0` | float32 | 0 | -90～90 deg | 逻辑零度对应的舵机标定角度；叠加到逻辑目标后进行 PWM 换算 |
| `rate_limit_deg_s` | `0x0600` | float32 | 360 | 0～5000 deg/s | 舵机侧逻辑轴角速度限制，0 表示关闭软件限速 |
| `reverse` | `0x0620` | bool | false | false / true | 反转角度到脉宽的映射方向 |

### 角度、标定和限速

`angle_min/max_deg` 定义舵机自身的标定角度范围；`trim_deg` 表示逻辑零度对应的标定角度。
标定角度 = 逻辑角度 + trim。限速、控制指令和 `ActuatorServoState.angle` 使用舵机侧逻辑轴角度。
电机侧的传动比例将逻辑角度换算为电机倾转角，比例不参与舵机自身的 PWM 标定。

输出按以下顺序计算，`dt_s` 为两次输出处理间的秒数：

```text
logical_min = angle_min_deg - trim_deg
logical_max = angle_max_deg - trim_deg
target = clamp(command_deg, logical_min, logical_max)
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
trim 为 10° 时，逻辑 0° 对应约 1556 us，可用逻辑行程为 -100°～80°。
trim 平移逻辑行程，不缩短标定总行程。输出层、分配器和执行器测试统一使用
`[angle_min_deg - trim_deg, angle_max_deg - trim_deg]`。
底层 `ServoOutput::Write` 拒绝超出逻辑行程的输入；应用输出层将正常目标裁剪到该行程，
执行器测试请求则对越界角度明确返回无效参数。

例如 250° 舵机配置 `angle_min/max_deg=-125/+125`、`pulse_min/max_us=500/2500`、
`trim_deg=90`、`reverse=false`，逻辑行程为 -215°～35°：

| 逻辑角度 | PWM 脉宽 |
| --- | --- |
| -215° | 500 us |
| -90° | 1500 us |
| 0° | 2220 us |
| 35° | 2500 us |

欠驱动、未解锁和测试退出时均以逻辑零度为回零目标；零度不在可用范围内时，
回到距零度最近的端点。反向只交换角度到脉宽的方向，不改变逻辑行程。

此语义取代原先与标定范围取交集的限幅方式。非零 trim 的既有配置需按上述公式
核对行程；若先前为了补偿零位而平移过角度端点，应恢复舵机标定端点并配置 trim。
保存后重启，使输出层和分配器一起使用新配置。

`ActuatorServoState` 记录成功输出后的逻辑角度模型，包含限速和端点裁剪的影响，
没有舵机轴位置传感器反馈。

舵机标定字段之间的关系为：

```text
angle_min_deg < angle_max_deg
pulse_min_us < pulse_max_us
pulse_max_us <= floor(1000000 / frequency_hz)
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

`tilt_axes`、`tilt_origins` 属于电机驱动链的关节，每三个元素是一组 XYZ。
若驱动位置为 k（从 0 开始），它们的索引关系为：

```text
servo_id = tilt_servos[k]
ratio    = tilt_ratios[k]
axis     = tilt_axes[3*k : 3*k+3]
origin   = tilt_origins[3*k : 3*k+3]
```

例如前两级关节的轴分别为 X、Y，轴心分别为 `[0,0,0]`、`[0.15,0,0]`：

```text
tilt_servos = [1,3,0,...,0]
tilt_ratios = [0.5,-2,1,...,1]
tilt_axes   = [1,0,0, 0,1,0, ...]
tilt_origins= [0,0,0, 0.15,0,0, ...]
```

四个数组按驱动链位置对应，不按舵机编号索引。第一个 0 之后的几何和比例项
不参与计算。`tilt_axes` 的默认值是 16 组 X 轴，`tilt_origins` 默认全零。
每个数组是一个 192 字节的完整参数，读写时包含全部 48 个 float32。

每一级轴和轴心均使用零位机体系，关节角的正方向遵循该轴的右手定则。
多轴倾转按机构连接关系组合，各级关节轴会随上级机构运动。
多个电机引用同一舵机时共享该舵机轴角度，但允许轴、轴心和传动比各不相同。
共用同一实体转轴的电机，在对应关节中填写相同轴与轴心。
当前模型使用固定传动比，不支持随角度变化的非线性传动。

参数库在写入和加载时校验类型、有限值、数值范围、枚举成员及已声明的模长约束。
`direction` 在参数层校验模长；`tilt_axes` 的每组三维轴在分配器启动时逐有效关节
校验模长，不对整个 48 元素数组施加模长限制。
分配器同时检查驱动链是否连续、引用是否有效且不重复，以及有效比例是否非零。
配置结构合法不表示该机构在所有姿态下都能实现六轴控制。

分配器根据 `ActuatorServoState` 中已应用的舵机侧逻辑角度更新几何，计入力臂力矩和
反扭矩。电机混控恢复原来的公共俯仰近似，使用 2/3 号舵机经传动比换算后的平均关节角；
正向合力/力矩计算保留各舵机的独立角度。电机输出按已应用角度计算。

全驱动解析公式约定 `servo.count=3`：1 号舵机提供绕 X 的公共横向倾转，2/3 号舵机
分别提供前后组电机绕 Y 的俯仰及差动。电机零位推力向上；按机身到电机的链顺序，
前组填写 `tilt_servos=[2,1,0,...]`，后组填写 `[3,1,0,...]`，轴方向依次为 Y、X。
同一逻辑舵机在各电机上的有效传动比必须相同；反向轴与负比例可组合表示传动方向。
公式把求出的关节角除以有效传动比，再限制到舵机可达行程。其他构型的几何参数仍可
用于正向模型和欠驱动电机混控；不适用该公式的全驱动请求返回不支持。
当前没有通用迭代逆解器，也没有改变上述参数的类型、ID 和存储定义。

## 6. 物理端口的当前含义

上位机通过参数 METADATA 顶层的只读 `actuator_capabilities` 取得物理端口、协议、
分组和共享 DMA 容量，具体格式见[参数协议](mavlink-parameters.md#actuator_capabilities输出硬件能力)。
能力数据由启用后端从最终 Devicetree 自动生成；下面的表是当前构建的说明示例，
上位机应使用设备上报的数据。速率范围和离散选项继续从对应参数的元数据读取。

`port` 的参数范围 0～32 是通用容量，当前 H743-V1C 的实际端口为：

| 定时器 | OUT 端口 | 协议能力 |
| --- | --- | --- |
| TIM1 | OUT1～OUT4 | DShot 或 PWM |
| TIM3 | OUT5～OUT8 | DShot 或 PWM |
| TIM4 | OUT9～OUT12 | DShot 或 PWM |

同一物理端口只能分配给一个输出。同一定时器的通道共用协议和速率，
不能混用 DShot 与 PWM；同一定时器内的 PWM 舵机使用同一频率。
当前固件每组定时器使用一条更新事件 DMA，通过定时器 DMA burst 更新四路 CCR，
三条 DMA 可覆盖全部 12 个输出。OUT12 同样支持 DShot，无需 TIM4_CH4 独立的 DMA 请求。

所有 float32 参数都要求有限值，表中的范围均包含端点。

## 7. 本次参数变动

删除 `servo.output[i].rotation_axis`、`servo.output[i].rotation_origin`，
改用 `motor.output[i].tilt_axes`、`motor.output[i].tilt_origins`。
舵机的输出、标定和限速参数仍描述舵机自身。

控制分配字段按每字段 16 个电机实例连续编号：

| 字段 | 原 ID 基址 | 当前 ID 基址 |
| --- | --- | --- |
| `motor.output[i].position` | `0x0800` | `0x0800` |
| `motor.output[i].direction` | `0x0820` | `0x0810` |
| `motor.output[i].km` | `0x0840` | `0x0820` |
| `motor.output[i].tilt_servos` | `0x0860` | `0x0830` |
| `motor.output[i].tilt_ratios` | `0x08C0` | `0x0840` |
| `motor.output[i].tilt_axes` | 新增 | `0x0850` |
| `motor.output[i].tilt_origins` | 新增 | `0x0860` |

每行实际 ID 为基址加 i，因此整组占用 `0x0800`～`0x086F`，中间没有空段。
这次重排与旧模型的持久化记录不兼容，参数元数据哈希和当前值布局也会更新。
旧记录冲突时的恢复方式见[应用说明](../applications/flying_hammer/app/README.md#3-configuration-and-diagnostics)。
