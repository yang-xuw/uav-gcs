# Flying Hammer 控制调参 UI 参数说明

当前控制链包含角速度 PID、姿态 P、速度 PID 和位置 P，共 27 个 `control.*` 参数。
全驱和欠驱共用这些控制参数。定义位于
[`parameter_control.yaml`](../applications/flying_hammer/app/src/control/parameter_control.yaml)，
遥控映射另见 [`rc-configuration.md`](rc-configuration.md)。

UI 按参数名从连接固件的 METADATA 查找 ID、类型、数组长度、范围、默认值和枚举，
从当前值快照读取实际配置。下表默认值是固件初值。当前这些控制参数的 METADATA
`unit` 字段为空，UI 的单位标签按本文说明显示。

## 1 页面分组和轴顺序

建议界面依次提供“角速度环”“姿态环”“位置与速度环”“推力与限幅”和“高级设置”。
姿态环、位置环只显示 P；角速度环、速度环按每轴显示 P/I/D。

| 参数数组 | 元素顺序 | 建议轴标签 |
| --- | --- | --- |
| `rate_kp/ki/kd`、`attitude_kp` | 机体 X、Y、Z | Roll、Pitch、Yaw |
| `position_kp`、`velocity_kp/ki/kd` | 本地坐标 X、Y、Z，Z 向上 | X、Y、Z |
| `control.attitude.tilt_rate` | 横滚、俯仰目标姿态角变化速度 | Roll、Pitch |

机体坐标为 FLU：X 向前、Y 向左、Z 向上。本地坐标没有默认的北/东地理方向。
姿态 P 使用四元数误差，三个系数按机体轴应用。定高模式只闭合 Z 轴的位置/速度环。

## 2 控制增益

下表全部为 `float32[3]`，每个数组对应一个参数。范围逐元素应用，增益按原值读写，
不随 UI 的度/弧度显示选项换算。

| 参数名 | 默认值 | 每轴范围 | 含义 |
| --- | --- | --- | --- |
| `control.pid.rate_kp` | `[1,1,1]` | 0～100 | 角速度误差的比例增益 |
| `control.pid.rate_ki` | `[0,0,0]` | 0～100 | 角速度误差的积分增益 |
| `control.pid.rate_kd` | `[0,0,0]` | 0～10 | 角速度测量值变化率的微分增益 |
| `control.pid.attitude_kp` | `[4,4,2]` | 0～30 | 四元数姿态误差到目标角速度的比例增益 |
| `control.pid.position_kp` | `[1,1,1]` | 0～20 | 位置误差到目标速度的比例增益 |
| `control.pid.velocity_kp` | `[2,2,2]` | 0～30 | 速度误差的比例增益，输出加速度修正 |
| `control.pid.velocity_ki` | `[0,0,0]` | 0～20 | 速度误差的积分增益，输出加速度修正 |
| `control.pid.velocity_kd` | `[0,0,0]` | 0～10 | 本地运动加速度反馈的微分增益 |

两类 D 项都对测量求导：角速度环对角速度测量做差分，速度环直接使用去重力后的
运动加速度。速度环缺少有效加速度反馈时，D 项为 0，P/I 仍然计算。

| 参数名 | 类型 | 默认值 | 范围 | 含义 |
| --- | --- | --- | --- | --- |
| `control.pid.derivative_hz` | `float32` | 30 | 1～200 Hz | 角速度环测量微分的一阶低通截止频率 |

`derivative_hz` 只作用于角速度环 D 项，不是速度环 D 滤波或 IMU 原始数据滤波参数。

## 3 推力与限幅

下表全部为 `float32` 标量。对称限幅表示使用同一个正数同时限制正负方向。

| 参数名 | 默认值 | 范围 | 单位或含义 |
| --- | ---: | --- | --- |
| `control.hover_thrust` | 0.5 | 0.05～0.9 | 归一化重力补偿推力，供位置/速度控制换算及全驱手动水平推力缩放使用 |
| `control.limit.max_rate` | 3 | 0.1～15 | rad/s；每个机体轴的角速度对称限幅 |
| `control.limit.max_torque` | 10 | 0.1～100 | 角速度环输出的每轴对称限幅；控制指令按角加速度尺度使用，UI 显示“角速度环输出上限” |
| `control.limit.integral_limit` | 2 | 0～30 | I 项输出的每轴对称限幅，角速度环与速度环共用这个数值 |
| `control.limit.max_thrust` | 0.9 | 0.1～1 | 归一化推力向量的模长上限 |
| `control.limit.max_tilt` | 0.6 | 0.05～1.4 | rad；欠驱倾角上限，也用于全驱手动水平推力缩放 |
| `control.limit.max_velocity` | 2 | 0.1～20 | m/s；本地每轴速度对称限幅 |
| `control.limit.max_acceleration` | 5 | 0.1～30 | m/s²；反馈修正与前馈相加后的本地每轴运动加速度对称限幅 |

`integral_limit` 限制的是已经包含 Ki 的 I 项输出。角速度环使用其控制指令尺度，
速度环使用加速度尺度；界面应作为一个公共参数呈现。运行时修改增益保留现有积分，
缩小积分限幅会裁剪已有积分；把 Ki 改成 0 只停止继续积累，上锁时控制器会清零积分。

`max_torque` 不作为 N·m 标定量显示。`max_tilt` 也不是全驱独立姿态角的限制，
全驱姿态增量的速度由下一节的 `tilt_rate` 控制。

## 4 全驱姿态目标

| 参数名 | 类型 | 默认值 | 范围 | 含义 |
| --- | --- | --- | --- | --- |
| `control.attitude.tilt_rate` | `float32[2]` | `[0.5,0.5]` | 每项 0～6 rad/s | 全驱手动 Roll/Pitch 目标姿态角变化速度上限 |
| `control.attitude.takeover_branch` | `uint32` | 0 | 0、1、2 | 大姿态接管时的姿态分支策略；上锁时更新 |

`takeover_branch` 使用以下枚举，UI 生成下拉框：

| 数值 | 元数据名称 | 建议 UI 名称 |
| ---: | --- | --- |
| 0 | `RollPreferred` | 横滚分支优先 |
| 1 | `PitchPreferred` | 俯仰分支优先 |
| 2 | `AutoContinuous` | 连续性优先 |

METADATA 中的对应字段为：

```json
{
  "enum": {
    "0": "RollPreferred",
    "1": "PitchPreferred",
    "2": "AutoContinuous"
  }
}
```

`tilt_rate` 描述目标姿态角的变化速度，不是机体角速度限幅。它配合 `rc.tilt.*`
使用；机体角速度仍受 `control.limit.max_rate` 限制。

## 5 频率 超时与机载轨迹

这些设置可放在“高级设置”中。

| 参数名 | 类型 | 默认值 | 范围 | 含义 |
| --- | --- | --- | --- | --- |
| `control.frequency.rate_hz` | `uint32` | 1000 | 50～2000 Hz | 角速度环最大计算频率 |
| `control.frequency.attitude_hz` | `uint32` | 250 | 20～1000 Hz | 姿态环最大计算频率 |
| `control.frequency.position_hz` | `uint32` | 100 | 10～500 Hz | 位置/速度环最大计算频率 |
| `control.timeout.offboard_timeout_ms` | `uint32` | 300 | 50～2000 ms | 外部轨迹输入允许的最大本地年龄 |
| `control.timeout.state_timeout_ms` | `uint32` | 100 | 20～500 ms | 控制反馈样本允许的最大年龄 |
| `control.timeout.target_timeout_ms` | `uint32` | 500 | 100～2000 ms | 选中目标及其原始输入允许的最大年龄 |
| `control.trajectory.circle_radius` | `float32` | 0 | 0～10 m | Onboard 水平圆轨迹半径，0 表示保持位置 |
| `control.trajectory.circle_rate` | `float32` | 0.3 | 0.01～2 rad/s | Onboard 圆轨迹绕行角速度 |

控制环由反馈样本驱动，频率参数只是计算上限，实际频率还受反馈更新率和调度影响。
外部轨迹的有效期取 `offboard_timeout_ms` 与 `target_timeout_ms` 的较小值。
`circle_rate` 是轨迹绕行速度，不是飞机偏航速度；圆轨迹线速度为半径乘绕行角速度。

## 6 UI 读写与生效

| 参数类别 | 生效时机 |
| --- | --- |
| PID/P 增益、滤波、限幅、重力补偿推力、频率、超时、`tilt_rate` | 参数更新后的下一次相关模块运行时读取，无需重启 |
| `takeover_branch` | 上锁时更新；解锁期间的修改延后应用 |
| `circle_radius`、`circle_rate` | 下次进入 Onboard 时使用新值，包括在 Onboard 请求下重新解锁 |

三轴增益可用“轴为行、P/I/D 为列”的矩阵编辑。没有对应 I/D 参数的控制环不显示
这些输入框。当前参数没有“自动整定”“全驱专用 PID”或“欠驱专用 PID”字段。

写入沿用现有 MAVLink 参数服务：

- `float32` 使用 FLOAT32，协议类型值 6；`uint32` 使用 UINT32，协议类型值 3。
- 标量 `count=1`、4 字节；三轴数组 `count=3`、12 字节；`tilt_rate` 为 2 项、8 字节。
- 数组内每个元素使用小端编码。修改一个轴时保留其他轴，再写入完整数组。
- 模式枚举写入 UINT32 数值，不写选项名称。选项从 METADATA 的 `enum` 对象读取。
- 成功 SET 已立即保存 FRAM。逐参数检查响应，不把多项 SET 当成一次原子提交。

物理角度、角速度可以用 °、°/s 显示，读写时按表中 rad、rad/s 换算，并同步换算
显示范围。增益始终保持原数值。METADATA 哈希变化时重新读取定义，避免沿用过期的
参数 ID 或数组布局。完整编码与错误语义见
[`mavlink-parameters.md`](param_mavlink/mavlink-parameters.md)。
