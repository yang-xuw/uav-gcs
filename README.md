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

## 实时数据与会话归档

I/O 面板的 **Frames** 默认为 **Auto**。实时原始帧使用各会话共享的可用内存预算，预算紧张时回收较早的帧。输入 **100 至 1,000,000** 可限制当前会话 RX 与 TX 合计保留的帧数，清空输入框并按回车可恢复自动模式。调低上限会立即丢弃超出的旧帧。

**Save session archive** 保存当时仍在缓存中的数据。手动保存、崩溃恢复快照和打开 UGS 的单文件上限均为 **500 MiB**，打开归档还需足够的可用内存。

## 设备终端

Zephyr 等设备的 USB 串口控制台使用 **Terminal** 协议。打开串口时会拉起 DTR；终端保留原始字节，支持设备返回的 ANSI 控制序列。

PX4 使用 **MAVLink** 连接，在 **Overview → Shell** 打开 NSH。收到 PX4 心跳后自动请求提示符；多客户端连接需要先选定客户端。离开 Shell 时释放远端终端，回来后重新打开；无响应或报错时可用右上角的重启按钮重试。

Overview 顶部统一显示 Vehicle、GPS、Battery 状态卡片，点击查看详情。地图和姿态仪接近等宽，限制高度；工作区较窄时改为上下排列。姿态仪显示俯仰、滚转刻度及航向，缺少姿态数据时显示等待提示。原先仪表下方的 Flight data 表格已移除。

## 飞控参数

在 **Overview → Parameters** 读取和修改飞控参数。PX4 标准参数与 [Flying Hammer 扩展参数协议](md/param_mavlink/mavlink-parameters.md)共用同一参数界面，支持搜索、分组、下载进度和类型校验。多设备连接可选择具体的 system/component。

飞控功能按每个 peer/system/component 识别。连接就绪并收到设备心跳后，应用在后台自动读取一次参数，无需先打开 Parameters。确认 Hammer 扩展及参数形状后，Overview 显示设备支持的 Actuator、Radio、Tuning 入口。PX4 心跳启用 Shell，并仅为 PX4 加载其参数元数据；普通 MAVLink 设备不会套用 PX4 定义。刷新参数期间保留已识别能力，重新连接后自动重新读取；旧的自研配置标签页也不会向 PX4 发出配置请求。

- 页面切换复用当前连接中已读的参数和下载进度；**Refresh** 可手动重新读取。同一 peer 的参数读写串行进行，不中断保存；不同 peer 可独立读取。失败或取消后不自动循环重试，断线重连后重新读取。默认自动选择协议：已识别的 PX4 直接使用标准参数协议，其他设备先探测扩展协议，无应答时回退到标准协议。右上角折叠菜单可手动指定协议、选择 PX4 元数据版本或停止下载。
- Flying Hammer 优先批量下载：INFO 查询定义哈希，首次下载 gzip 元数据并校验 JSON 长度和 SHA-256，随后读取一致的当前值快照。定义按版本和哈希保存在应用缓存目录，重连或重启软件后可复用；当前值每次都从飞控重新采集。旧固件不支持批量操作时回退到逐项读取。进度条分别显示定义和值的下载进度，请求次数随实际数据大小变化。
- 左侧索引用于分组筛选：扩展参数按父子名称分组，例如 `control.rate.roll.kp` 归入 `control → rate → roll`；PX4 使用所选版本参数定义中的分组，缺少定义的归入 **Uncategorized**，不按名称前缀推断。参数列表连续显示完整名称，不重复插入分组标题。选中参数后显示当前值、类型、说明、默认值、上下限和向量模长限制。
- 枚举参数显示当前选项的下拉框，同时保留数值输入，两者同步。数组枚举按 `[0]`、`[1]` 等逐元素选择，共用参数的枚举定义，并保留完整 JSON 数组输入；一次 Save 发送整个数组，检查长度和每项范围，64 位数组保留带引号的十进制字符串。点击 **Save** 校验后直接设置，无需二次确认；保存状态仍由设备应答决定。异常的可选枚举仅在对应参数提示并回退到数值编辑，不阻断整张参数表读取。
- 扩展参数支持布尔、数值、数组、字节数组和字符串。64 位整数以十进制字符串传递，数组编辑时需给每个 64 位整数加引号，以保留精度。数组必须整值提交。
- 批量快照可以显示 225～256 字节的参数；当前 SET 仍限制整值不超过 224 字节，因此这些大参数以只读方式展示。
- 扩展协议只有收到 SET 成功应答才显示 **Saved to device**。存储失败单独显示 **RAM updated · save failed**，可重新保存；应答丢失显示 **Save not confirmed**，重新连接后应先读取核实。PX4 标准参数使用 PARAM_VALUE 回读确认。
- Hammer 设备完整读取参数后，**Save differences…** 预览与固件默认值不同的参数，**Save all…** 预览全部当前参数，包括默认值和只读项。两者均在独立的大窗口中对照默认值与待保存值，点击 **Save file** 后才选择路径并保存 JSON。文件内容固定为打开预览时的参数快照，搜索和翻页只影响显示，不改变导出范围。差异保存要求完整默认值，两种保存均拒绝缺失或读取失败的当前值；保留数组、字符串、FLOAT32 精度和 64 位整数，不解析 `param diff` 文本。
- **Load file…** 支持差异文件和全部参数文件，在同样的大窗口中显示设备当前值、文件值和兼容性。可逐项勾选，也可用表头左上角的复选框全选兼容项或清空选择；部分选中时显示横杠。全选作用于整个文件中的兼容项，选择跨搜索和翻页保留，点击 **Apply selected** 才写入设备。长数组和多行字符串可展开查看，底部操作保持可见。文件按完整名称匹配当前 ID，并检查类型、长度、只读状态和当前范围；不兼容项显示原因，不会自动应用。未选中及文件未包含的参数保持原值，不会恢复默认值。只读项保存在文件中供检查，不进入写入批次。关闭预览后，已开始的应用任务仍继续，进度显示在参数页。
- 文件应用沿用批量保存：要求设备上锁，先重新读取基线和参数定义，再逐项等待保存应答，最后回读验证；一次最多选择 512 个可写参数。相同 RAM 值也会提交，以确认持久化。切换页面不打断应用，失败或停止时已保存项保留，**Application results** 展示每项结果；不会自动回滚或断线重试。需要重启的选中参数会显示提醒。此功能目前用于 Hammer 扩展参数，不使用 PX4 的外部默认值生成差异文件。

扩展消息的编解码由 `md/param_mavlink/development.xml` 在构建时生成；标准和扩展协议各自处理报文，共用参数模型、状态管理和 UI。

### 执行器配置

在 **Overview → Actuator** 打开独立的执行器配置页，适用于符合 [执行器参数定义](md/actuator-configuration.md)的 Flying Hammer 设备。中间是三维布局或输出端口图，右侧编辑选中的电机、舵机；**Parameters** 保留为独立页面。端口、分组和 DShot 总容量从设备的 `actuator_capabilities` 自动读取，不需要选择板卡。右上角 **Output settings** 设置数量、DShot 速率和公共时序；DShot 下拉选项采用设备的 `enum` 名称，保存时仍发送 UINT32 数值。

- 几何采用 FLU 机体系和米、度单位，支持任意电机位置、推力方向和每一级倾转关节的轴与轴心，不填入预设构型。电机的 **Tilt chain** 按机身到电机排序，每一级的 **Axis & origin** 编辑对应的 XYZ 三元组；增删或调整顺序时舵机编号、传动比、转轴、轴心一起移动。同一舵机在不同电机上可以有独立的轴、轴心和传动比；右侧舵机页编辑输出校准，测试滑块统一放在模型下方。
- **Layout** 统一使用立体图，默认从右后方观察。左键拖动旋转、右键拖动平移、滚轮缩放；标注 FLU 的 XYZ 轴，并按 km 符号显示从正推力方向看向旋翼的 CW/CCW 箭头。执行器文字按圆盘的屏幕范围避让，舵机原点与电机重合时也放在圆盘外侧。
- **Actuator test** 集中显示电机与舵机滑块。电机使用百分比，模型上的输出箭头立即响应；舵机显示目标角度、限速后的本地估计与角度／脉宽曲线，模型沿用限速、微调、反向和端点饱和计算。默认 **Local preview**，不发送指令。点击 **Send to flight controller** 后发送当前目标；**Stop sending** 停止真实测试，保留本地预览。未分配端口的输出只参与预览。
- 舵机的 **Calibration angle range** 编辑标定端点，**Logical travel** 显示减去 trim 后的逻辑行程。测试滑块、曲线和发送目标使用这一逻辑行程；例如标定 ±125°、trim=90° 时可测试 −215°～35°，总行程仍为 250°。限速从上一次已应用角度继续，反向仅改变 PWM 映射；复位请求逻辑 0°，不可达时使用最近端点。修改标定后需重启飞控生效。
- 发送要求设备已连接、上锁且配置完整；有未保存配置时先保存或丢弃。发送期间配置编辑与保存暂停，滑块仍可调节。离开页面、切换设备、解锁或断线会停止发送，不自动恢复。飞控需要实现[执行器测试协议](md/actuator-test-protocol.md)；拒绝或持续无应答时显示原因并停止发送。舵机图显示本地模拟，不是位置传感器反馈。
- **Outputs** 展示设备报告的端口名称和分组，允许不连续编号。`shared_protocol` 控制协议混用，`shared_rate` 只要求同组、同协议的速率相同；PWM 的 Hz 与 DShot 的 kbit/s 不比较。要求端口独占时，更换已占用端口会交换映射。DShot 总容量在所有分组之间共享，仅统计启用项；PWM 范围使用参数元数据，并校验最大脉宽不超过周期。
- 能力缺失、版本不支持或格式无效时，**Parameters** 仍可读写，执行器页保留几何编辑与本地预览，但不猜测端口资源或提交未经硬件能力校验的配置。能力按设备和元数据哈希缓存，不参加 SET、用户配置导入导出；保存前若能力或参数定义变化，会停止写入并提示重新检查。
- **Save changes** 直接保存，要求目标设备近期心跳处于未解锁状态。原生层先重新读取并比对整个配置基线，再逐项等待保存应答，最后回读核对；减少数量先执行，增加数量最后执行。批量操作不是原子事务，中止或失败时已确认保存的项会保留，其余草稿可继续处理。
- 草稿按会话和目标设备隔离，保存进度不依赖页面是否打开。外部修改会显示冲突，可保留自己的编辑或采用设备值。存储失败、丢失应答和断线不会因 RAM 值一致而误报成功；重连后先读回，再由用户重新保存。
- 几何参数按正常配置读写；修改端口、数量或输出校准等需重启生效的参数后显示重启提醒。真实测试使用飞控已生效的输出配置；本地预览使用页面配置。这里不提供重启按钮。


### 遥控配置

在 **Overview → Radio** 打开独立的遥控配置页，适用于提供 [具名遥控参数](md/rc-configuration.md)的 Flying Hammer 固件。页面复用自动读取的当前参数，按设备 METADATA 中的名称、ID、类型和长度绑定控件；缺失项目显示不支持，不用默认值替代当前配置，也不向旧的 `control.rc_map` 数组回写。

- **Mapping** 配置主摇杆和功能开关。通道从 CH1 开始，可选功能的 0 显示 **Disabled**；多个功能可以共用通道，界面仅提示共享关系。
- **Flight modes** 支持六档逐项编辑和三段开关快捷编辑。切换视图保留原始数组；选择三段中的 Low、Center、High 时分别更新下标 0～2、3～4、5，保存始终发送完整六元素数组。模式选项来自设备枚举，枚举不可用时保留数值编辑。横条显示名义档位，可跟随输入或手动预览，不代表飞控实际进入的模式。
- **Tilt controls** 配置独立姿态增量、主摇杆复用、姿态目标复位和角速度上限。**Reset Roll / Pitch** 为 `rc.tilt.reset` 选择遥控开关通道，用于全驱模式下将 Roll/Pitch 姿态期望置零；0 显示 **Disabled**，通过 **Save changes** 保存映射，旧固件缺少该参数时仅禁用这一项。角速度显示 °/s、传输 rad/s；**Receiver settings** 菜单中的死区显示百分比、传输无单位比例，并提供接收机逻辑端口和失联超时。端口名称优先采用设备枚举，不推断具体 USART 或板卡接线。
- 右侧监视同一 peer/system/component 的 `RC_CHANNELS` 原始 CH1～CH16 数据，不应用 Yaw 方向转换。未收到、缺失、无效、超过一秒未更新或断线的值显示为空；这里的遥测过期提示不代表飞控的失联判定。
- 配置草稿和所在分区按会话、设备保存。**Save changes** 直接复用现有逐项 SET、基线检查和回读链路；编辑和保存要求近期未解锁心跳，端口保存成功后提醒重启。部分失败保留未确认项，元数据变化或外部修改需先处理草稿冲突。

前端交互验证位于 `test/frontend/browser/radio-configuration/`，使用模拟参数和遥测驱动正式页面，覆盖编辑、单位转换、保存、页面切换、数据过期、深浅主题和窄窗口布局。

### 控制调参

在 **Overview → Tuning** 配置符合 [控制参数定义](md/control-parameters.md)的设备。基础页分为 **Attitude & rates**、**Position & velocity** 和 **Thrust & limits**，包含 8 组三轴增益、角速度 D 项滤波频率和 8 个公共推力/限幅参数。姿态 P 与角速度 PID 共用 Roll/Pitch/Yaw 矩阵，位置 P 与速度 PID 共用本地 X/Y/Z 矩阵。

- 页面复用自动读取的实际配置，按参数名绑定元数据中的 ID、类型和数组长度。修改一个轴时保留其他轴，保存整组数组。缺失或只读参数仅禁用对应控件。
- **Save changes** 直接提交改动，允许飞控处于解锁状态；这些参数由飞控在相关模块的下一次运行时读取，无需重启。输入期间只改草稿，不逐按键写入 FRAM。原生层使用独立的 `tuning` 保存用途，校验支持的运行时参数名称及 FLOAT32 形状，并保留心跳时效、基线、元数据哈希和回读检查。Actuator、Radio 的普通配置批量保存仍要求上锁。
- 增益始终按原数值读写；物理角度、角速度显示 °、°/s，写入 rad、rad/s；归一化推力显示百分比。`max_torque` 是角速度环输出上限，不标为 N·m；I 项输出限幅只显示一个公共参数。
- 草稿、分区和保存结果按会话及设备保留。部分失败只保留未确认项供重试，断线不会自动继续写入。当前基础版不包含高级频率/超时/轨迹设置；全驱目标速度仍在 Radio 中配置。
- 响应图直接使用当前设备已解析的标准 MAVLink 消息，自动配对目标和反馈。姿态/角速度目标来自 `ATTITUDE_TARGET`，反馈来自 `ATTITUDE`，也支持 `ATTITUDE_QUATERNION`。机体轴统一转换为 FLU，姿态显示 °、角速度显示 °/s；姿态参考系标为 FLU / NWU。位置/速度使用 `POSITION_TARGET_LOCAL_NED` 与 `LOCAL_POSITION_NED`，按 North/East/Down 展示，保持 NED 的 m、m/s，不假定控制参数的本地 X/Y/Z 对应地理方向。
- 响应图复用 Plot 的缓存结构、WebGL 渲染、鼠标缩放/平移、暂停与重置。姿态和位置分区始终显示响应图，提供轴切换、暂停和重置控件，不设隐藏按钮或 Pan/Zoom 选择器；选择按会话和设备保留。缓存从接收消息时连续记录，计入共享内存预算；设备之间不会混用数据。被 `type_mask` 忽略的目标、无效值和接收中断显示为断点。位置目标仅叠加 `MAV_FRAME_LOCAL_NED`，不将机体/相对坐标目标误当作绝对 NED。这里展示接收时间下的实时响应，不是控制器内部时延测量。

`test/frontend/browser/tuning-configuration/` 使用模拟的解锁设备驱动正式页面，验证整数组写入、单位转换、页面切换、后台保存、真实曲线绘制及暂停/恢复、深浅主题与窄窗口布局。遥测测试夹具由 Rust 的 MAVLink 编解码链路生成，避免手写数据格式与真实解析结果不一致。

## Console 复制与右键菜单

在 Console 数据区右键可以复制选中数据、鼠标所在的接收/发送帧，或当前区域的全部缓存数据。复制不会带上时间、大小、来源和表头；跨行选择不会加入显示宽度造成的换行。

整帧和全部缓存的复制按 Text / Hex 模式输出。Text 保留原始文本中的换行和制表符；全部缓存包含尚未滚动显示的记录，并遵循当前 RX/TX 区域、客户端筛选和暂停快照，以打开菜单时的数据为准。

输入框右键提供撤销、重做、剪切、复制、粘贴、全选；只读或禁用的输入不能修改。设备终端和 PX4 Shell 提供复制、粘贴、全选。菜单支持方向键、Enter、Esc 和常用编辑快捷键，普通空白区域不会出现打印、刷新等浏览器菜单。

## 下载飞控日志

连接后打开 **Vehicle Logs**，页面会自动读取目录；存在多个设备时，先在设备下拉框中选择目标。Hammer 按[日志下载协议](md/mavlink-log-download.md)通过 MAVLink FTP 读取 `@MAV_LOG`，PX4 保留原有日志下载方式。

点击 **Download** 下载文件，进度按实际收到的字节显示，丢失的数据会自动补读。下载完成后可点击 **Open** 解析 HLG；文件保存在 `Documents/uav-gcs/hlg/`，保留飞控返回的文件名和扩展名大小写。同名文件自动加序号。下载中可取消，能保存的连续前缀会另存为 partial 文件。

勾选日志后点击 **Delete**，确认后删除并刷新目录。正在记录的日志由飞控隐藏和保护，停止记录后刷新即可看到。断线会中止任务，重连后重新下载。

## 查看日志消息

HLG 中记录的参数在独立的 **Parameters** 页查看，使用与设备参数页相同的分组、搜索、列表及详情布局。默认展示第一份完整快照；有多份时可按记录时刻切换。日志参数只读，可复制或通过 **Export parameters…** 导出当前快照的全部参数，搜索和分组不会缩小导出范围。导出的 JSON 可在连接设备后的参数页中加载、选择并应用。

参数快照不再占用 Messages 列表。日志未记录的默认值、范围和说明不会补入；不完整的快照不作为参数集显示。UGS 保存和恢复会保留完整快照、原始类型、数组及精确的 64 位整数值。

在 Logs 的已打开文件、Recent 或恢复记录上右键，选择 **Open file location** 可打开文件所在目录并定位文件。Vehicle Logs 中已下载到本地的日志也提供该菜单；文件不存在或无法访问时会提示错误。

从 Logs 打开 ULG、HLOG 或 HLG 后，**Messages** 使用统一布局：左侧显示消息名称和实际数量，右侧保留数量、平均频率、记录时间以及字段值和类型。字段之间不使用横线分隔。

- 拖动底部时间条，查看该时刻或之前最近的一条记录；时间使用日志原始时间戳，显示到微秒。
- 左右按钮和方向键逐条切换；Home / End 跳到首尾，Page Up / Page Down 每次移动十条。时间相同的多条记录也能逐条查看。
- 切换消息类型时沿用所选时间，离开页面后返回会恢复消息及记录位置。

历史字段按需从源文件读取，查看期间请保持文件可读且内容不变。UGS 保存的是会话快照，使用相同的字段详情布局并标注 Snapshot，不提供原始日志的完整消息时间条。

### 导出解码消息

在 **Messages → Export…** 选择导出范围和格式，然后点击 **Save file…**。实时连接默认导出当前来源仍保留的逐条消息，也可只选当前消息类型。快照取自打开导出窗口时；如果已经暂停，则取暂停时的数据。相同时间戳的多条消息会逐条保留。内存紧张时可回收早期记录；清空和重新连接会重置相应历史。

| 格式 | 文件内容 |
| --- | --- |
| JSONL | 每行一条消息，适合逐行处理大文件 |
| JSON | 一个消息数组，保留字段类型、单位、来源和元数据 |
| CSV | 每个字段一行，带消息标识、时间、类型、单位和值；数组写成 JSON，可能被表格软件解释为公式的文本带单引号前缀 |

HLG、HLOG 和 ULG 从源文件读取选定类型或列表中各类型的索引记录，每种类型内按日志时间排序，导出包含原始微秒时间和记录序号。新保存的实时 UGS 可导出所含的逐条历史。只有消息摘要的 UGS 每种类型导出一条，窗口会标明来源。导出时可以切换面板，回到 Messages 可以取消任务。

### 字段右键菜单

实时连接、日志和会话快照共用字段菜单：

- **Copy value**：只复制值；**Copy field path**：复制完整字段路径；**Copy name and value**：复制字段名、值和单位。
- 有曲线数据的数值字段提供 **Add to chart…**，可以新建图表或加入已有图表。其他已选字段保留，重复添加不会产生重复曲线。
- 在消息标题或详情空白处右键，使用 **Copy current message JSON** 复制当前记录的字段、类型、时间及元信息。
- 左侧消息列表也支持 **Copy message JSON**，复制右键指向的消息且保留当前选择。日志中，已选消息复制右侧显示的帧；其他消息按当前查看时间读取对应记录。实时消息遵循暂停快照。

菜单使用打开时正在显示的记录，遵循日志时间条和实时暂停快照。加入时间图表后会切到 Plot，滚动到目标图表，暂停并定位到该记录附近；已有自定义 X 轴图表保留原视图。

数组元素统一显示为从 0 开始的 `acc[0]`、`acc[1]`、`acc[2]`，嵌套数组使用 `sensors[1].acc[0]`。详情、复制路径、搜索和 Plot 标签采用相同名称，已有图表选择继续有效。

### MAVLink 消息频率

实时 MAVLink 连接中，在消息列表或详情标题处右键选择 **Set message rate…**，输入 Hz 后点 **Apply**。支持小数频率、**Stop stream** 停止发送和 **Restore default** 恢复固件启动时的默认值；默认值也可能是停止发送。Hammer 当前支持的最高设置为 500 Hz。HEARTBEAT 保持固定频率，日志和归档不提供此操作。

设置只发给该消息所在的 peer/system/component，作用于当前通信链路，不保存到固件参数。收到飞控 ACK 后才显示成功；飞控拒绝时显示原因，超时保留未确认状态，可用 **Retry** 重试同一设置。重试结束后可能短暂等待，防止重复回复被下一次操作误用。**Measured receive rate** 是本机实际观测值，可能受链路带宽和数据更新情况影响。

[Hammer 控制遥测](md/mavlink-telemetry.md)中的推力／力矩指令、电机目标和舵机目标已接入 Messages 与普通 Plot。字段保留线上的 FRD 坐标和单位，舵机角度为 rad；只有数组前 `count` 项有效。电机归一化指令不能当作实际推力或 ESC 转速，力矩字段也不是 N·m。`time_boot_ms` 保留设备采样时间；普通曲线仍按本机接收时间排列。

## 绘图分析

图表右上角直接提供删除按钮。新增分析入口放在折叠菜单中，消息选择、字段按钮以及 Pan / Zoom 保留在外部。

- **时间联动**：在 Plot 顶栏的 **Analysis tools（…）→ Link time across views** 开启。同一会话的时间图、3D 和日志 Messages 共用查看时刻。单击时间图定位，拖动青色 **T** 竖线的任意位置或标签连续查看；普通拖动仍执行 Pan / Zoom。开启后 Plot 底部显示共用播放条，支持播放、倍速和实时 Live，各图缩放与 3D 视角独立保留。游标移出视窗后可点 **Go to time cursor** 定位。
- **Messages 联动**：HLOG、ULG、HLG 的时间条与逐帧按钮可反向定位图表，工具栏的折叠菜单也可切换联动。字段仍来自真实记录，显示实际记录时间。实时 Messages 和 UGS 的详情显示每组的消息快照；它们的缓存数值曲线仍可参与绘图分析。
- **区间统计**：在某张时间图的 **Chart settings → Measure interval…** 开启，横向拖动选区，再拖动绿色 **A / B** 边界线的任意位置或标签调整；选中后支持方向键，Shift 加速。竖线两侧均可抓取，靠近时标签自动错开。图下方显示有效样本数、最小值、最大值、均值、总体标准差、RMS 和首尾有效样本差。统计包含区间端点，使用完整缓存，按样本等权计算，不把缺失值当作零。联动时其他时间图也标记同一区间。Esc 取消正在进行的测量选择，统计区右侧 × 关闭结果。
- **派生曲线**：在 **Analysis tools → Calculated curves…** 管理，或从 **Chart settings → Add calculated curve…** 添加到当前图。选择输入字段 A、B 等，填写名字、单位和公式，如 `A-B`、`(A+B+C+D)/4`、`sqrt(A*A+B*B+C*C)`、`A*180/pi`。保存后出现在 **Calculated curves** 字段组中，可正常绘图、隐藏并参与区间统计。

派生曲线使用第一个输入的原始时间戳，其他输入按线性插值或前值保持对齐。超过 0.5 秒或典型采样周期 5 倍（取较大值）的空缺不连接；线性模式在实时末端等下一帧到达后补齐。除零、无效数学结果和缺失输入留下断点。公式支持 `+ - * / % ^`、常量 `pi`，以及 `abs`、`sqrt`、`min`、`max`、`hypot`、`sin`、`cos`、`tan`、`atan2`、`pow`；三角函数使用弧度。输入可跨消息，但不能引用其他派生曲线。

统计和公式在 Web Worker 中计算，数据分块发送；实时派生曲线增量更新受新数据影响的尾部。分析不会修改原始日志或原始缓存。时间位置、区间和公式随 UGS 保存，派生样本在重新打开时重算。

## 三维轨迹与姿态

在 **Plot → Chart settings → Chart type** 选择 **3D position / attitude**。每张图可以独立切换 2D／3D，原有二维字段和视口会保留。

- **Position reference**：选择消息及 X／Y／Z 字段，支持本地坐标，长度单位为 m、cm 或 mm。选择 NED（北、东、下）或 XYZ／ENU（Z 向上）。
- **Attitude reference**：选择欧拉角 Roll／Pitch／Yaw，或四元数 W／X／Y／Z。常见字段会自动匹配，也可以逐项指定。欧拉角采用 ZYX 旋转顺序，可选弧度或角度；四元数采用 Hamilton 约定。
- 两种参考可单独使用，也可以同时启用：只选位置时显示轨迹和位置点，只选姿态时模型留在原点，同时选择时模型沿轨迹运动并显示姿态。未配置执行器几何时使用 **Quadrotor(default)** 四旋翼简笔示意，橙色标记表示机头，含旋翼标记的水平参考尺寸固定为 **20 cm**，在两种姿态显示方式中都使用真实尺寸，随视角缩放改变屏幕大小；位置点保持固定的屏幕大小。
- 图下方的时间条支持拖动、播放／暂停、回到起点和倍速。实时连接还提供 **Live** 跟随最新数据；暂停后可以浏览保留的历史。离开页面会保存时间和视角，返回后不会自动播放历史。
- 拖动旋转视角，滚轮缩放，右键拖动平移；**Reset view** 恢复适合全轨迹的视角，播放时间保持不变。坐标显示统一为东／北／上、米，网格原点位于第一个位置样本。网格每格固定为 **1 m × 1 m**，覆盖范围随轨迹调整，状态栏显示 **Grid: 1 m**。

PX4 通常选择 `vehicle_local_position` 的 x／y／z 和 `vehicle_attitude` 的 q[0]～q[3]，保持 NED、FRD、Body → World。其他设备可调整世界坐标、机体坐标和旋转方向。

在 **Settings → 3D Plot** 中可以保存世界坐标、机体坐标和旋转方向的默认值，用于没有已知协议约定的原始话题。选择原生 MAVLink 的 `LOCAL_POSITION_NED` 时自动使用 NED／m；选择 `ATTITUDE`、`ATTITUDE_QUATERNION` 或 `ATTITUDE_TARGET` 时自动使用 NED／FRD、Body → World，欧拉角为 rad。四元数同时识别 `q1…q4`、`q_0…q_3` 和 `q[0]…q[3]` 字段。

图表设置中的轴选项描述**输入数据**；画布的世界轴统一为 ENU，模型几何、机体 XYZ 轴和三维推力／力矩读数统一为 FLU。Body → World 表示 `v_world = R · v_body`；World → Body 表示输入的是逆变换。欧拉角按内禀 ZYX，即 `Rz(yaw) Ry(pitch) Rx(roll)` 构造，四元数按 Hamilton WXYZ 读取、归一化并进行最短弧插值。标准定义可核对 [MAVLink ATTITUDE](https://mavlink.io/en/messages/common.html#ATTITUDE) 和 [PX4 VehicleAttitude](https://docs.px4.io/main/en/msg_docs/VehicleAttitude)。

已有图表和 UGS 不会被全局设置或自动识别改写。若已有 MAVLink 图表的约定不同，Chart settings 中会提供 **Use MAVLink attitude convention** 或 **Use MAVLink position convention** 恢复按钮；仍允许手动指定。普通原始话题切换或姿态格式切换保留该参考已有的坐标约定。MAVLink 的本地 North/East 只有在飞控具有对应航向参考时才代表地理方向；仅有本地估计时，地图航向不能由这些字段推定。

位置和姿态允许不同采样频率，播放时分别进行位置插值和四元数球面插值；长时间缺数据时断开轨迹并提示缺少参考。HLOG、ULG、HLG 在打开时完整加载数值样本，2D、XY 和 3D 共用缓存，缩放和播放期间无需重新读取文件或切换采样密度。实时数据增量加入缓存；UGS 使用快照中实际保存的样本，旧快照无法补回此前未保存的数据。三维配置、时间和视角随 UGS 保存。

实时跟随时，时间游标取位置／姿态中最新的样本时间，较慢的一方暂时保持最后一帧，最多保持 0.5 秒或该消息典型采样间隔的 5 倍（取较大值）。姿态缺失时只显示位置点；位置缺失时隐藏模型，保留已有轨迹，并提示缺少参考。两路都停止时画面停在最后的数据时间。实时 MAVLink 目前按接收时间对齐，不能消除通信延迟导致的设备采样时间偏差。

### 期望位置与期望姿态

在 **Chart settings → Desired pose** 中分别选择 **Desired position** 和 **Desired attitude**，与实际位置／姿态参考独立。支持实时消息、日志和 UGS，共用原有播放条与时间联动；选择及字段映射随工作区保存。

- 期望位置用橙色虚线和空心点表示；期望姿态用橙色半透明模型表示，复用当前设备模型或默认模型，尺寸与实际模型一致。期望模型的倾转关节固定在模型零位，只展示期望机体姿态；舵机目标仅驱动当前姿态模型。
- 两项同时启用时，期望模型位于期望位置；只选期望姿态时放在当前实际位置上对比，没有位置参考时放在原点。配置的参考缺失时提示不可用，不把未知位置补为零。
- 期望值按游标时刻最近一次有效指令保持，不在指令变化之间插值。重复设备时间戳不延长有效期；实时跟随会检查停止更新的目标，日志查看按游标时间判断。
- MAVLink 通常选择 [`POSITION_TARGET_LOCAL_NED`](https://mavlink.io/en/messages/common.html#POSITION_TARGET_LOCAL_NED) 与 [`ATTITUDE_TARGET`](https://mavlink.io/en/messages/common.html#ATTITUDE_TARGET)。位置必须是绝对 LOCAL_NED 且 XYZ 三轴均有效；仅定高等部分轴目标不会被补零画成三维点。被 `ATTITUDE_IGNORE` 屏蔽的姿态不显示。相对／机体位置目标暂不转换为绝对位置。
- **Reset view** 同时容纳实际与期望轨迹。旧 UGS 如果没有保留目标有效位和坐标帧数值通道，会提示缺少字段，需要重新连接采集或打开包含这些字段的源日志。

### 三维控制目标

在三维图的 **Chart settings → Target overlays** 中分别启用 **Thrust command**、**Torque command**、**Motor targets** 和 **Servo targets**。Hammer 的三条目标消息在来源唯一时自动匹配；多设备时选择带 system/component 的具体消息。其他日志可手动选择向量分量、数组和有效数量字段，并设置 FRD／FLU、rad／deg 等约定。图层复用三维播放条、拖动与时间联动，也可以不选位置和姿态，直接在原点观察机体坐标下的控制目标。

- 推力和力矩箭头表示指令方向，显示比例可分别调整。它们不代表标定后的 N 或 N·m。
- 电机按逻辑 M1、M2… 显示目标值；归一化指令显示百分比，RPM 模式保留转速值，箭头长度相对当前最大目标值显示。不会用假定最大转速换算归一化指令。
- 舵机按逻辑 S1、S2… 显示目标角，并按模型中的驱动链联动倾转关节。只使用消息前 `count` 项，不套用 OUT 端口编号，也不对目标角额外施加 trim、reverse 或 PWM 校准。
- 已有姿态参考时箭头随机体转动。缺少配置的位姿参考时，已载入设备模型仍显示：缺少位置时放在原点，缺少姿态时使用零姿态示意，并明确提示；目标读数保留，目标箭头等待有效位姿。只选位置且未载入设备模型时继续显示位置点。未选择任何位姿参考的机体坐标视图仍可直接显示目标箭头。
- 缺失或过期目标显示 **Unavailable**；重复的 `time_boot_ms` 不更新目标值或延长有效期。未解锁、目标数量为 0 或暂时没有舵机目标时，模型的旋翼与机臂继续显示，缺失角度的关节使用模型零位示意并标明；这些电机的目标方向箭头等待有效关节角，数值读数不会被补成 0。实时 Live 会继续检查超时，暂停后的历史查看按游标时间判断。

**Vehicle model** 默认为 **Quadrotor(default)**，不要求参数；这是默认示意图，不代表设备的实际电机布局。默认模型和设备模型都复用 Actuator 的旋翼圆盘、CW/CCW 箭头、机臂、关节与机体 XYZ 坐标轴。Plot 画布隐藏 M1、S1、S2 等执行器编号，Actuator 配置页保留编辑标注；下方目标读数仍按逻辑编号对应设备。在实时 Hammer 连接中点 **Use device model**，从后台已读好的参数捕获电机位置、指向、旋转方向和倾转关节；不重新下载参数，也不使用未保存的编辑草稿。真实模型使用参数中的米制坐标，圆盘是旋翼位置与方向标记，直径不代表实际桨径。选择的模型随工作区保存。

日志回放可通过 **Load model…** 加载对应机体的参数 JSON，建议使用 **Save all…** 导出的完整文件，以包含默认几何值。缺少几何时继续使用四旋翼简笔示意和按编号显示的目标值。模型是捕获时的快照，不会随当前另一架飞控的配置变化；图层配置、单位和模型快照随 UGS 保存。已捕获设备模型与所选遥测来源不一致时回退到通用模型。

## 局域网传输

**Tools → LAN Transfer** 以对话方式与同网的其他 UAV GCS 电脑互发消息、文件和文件夹。左栏列出电脑，已有记录的对话按最近活动排序，其后是新发现的电脑；未读数显示在对话旁。右栏是所选电脑的对话，底部输入框按 Enter 发送，Shift+Enter 换行。输入框左侧的回形针按钮选择文件，文件夹按钮选择文件夹，也可以把文件和文件夹一起拖到对话区域；它们先作为附件显示在输入框中，可逐项移除，按发送后与文字一起发出。

- 地面站启动后默认监听，左上角开关可暂停接收，设置跨重启保存。电脑通过 mDNS 自动出现；网络不支持组播时，点击 **+** 输入对方左上角显示的 `IPv4:端口`。添加或通信过的电脑保留在列表中，下次启动后仍能看到历史。
- 收到当前未打开对话的消息或文件时弹出通知并播放系统提示音，点击通知打开对应对话。
- 对方发来的文件在对话中显示为请求。**Accept** 保存到该电脑的接收目录，**Save to…** 另选位置，**Decline** 拒绝。对话顶部的 **Auto-receive** 开关对这台电脑自动接收，无需逐次确认。文件和文件夹直接保存在所选位置，保留文件夹结构和空目录；与已有项目同名时自动编号为 `name (2)`，不会覆盖。
- Live 和 Logs 侧栏的资源行（以及 Recent 中的文档）右键可选 **Send to computer…**，选择一台电脑直接发送。日志和 `.ugs` 按磁盘上的原文件发送；在线连接先把当前数据保存为带时间戳的 `.ugs` 快照（留在 `session/` 目录），再发送这份快照，对方看到的是发送那一刻的数据。
- 收到的 ULG、HLOG、HLG 或 `.ugs` 完成后，传输气泡上出现 **Open in UAV GCS**，直接在 Logs 中打开；收到多个可打开的文件时从菜单中选择。重名而被编号保存的文件也能正确打开。
- 传输中显示进度和实时速度，发送端跟随接收端报告的写入进度。完成后可用 **Open folder** 打开接收目录，发送记录可用 **Show in folder** 定位源文件。失败的直传可按文件重试，未送达的消息可点击 **Retry** 重发。传输进行中关闭地面站，历史中会显示 **Interrupted**。
- 对话详情可设置仅本机可见的显示名，并显示接收目录、历史文件和设备 ID。较旧版本的 UAV GCS 只能接收文件，对话按其 IP 地址归档。
- 同一台电脑可以同时运行多个 UAV GCS 互相收发，便于测试。第一个进程使用默认身份和 `lan/`；之后启动的进程各自使用独立且跨重启保留的身份，名称显示为“主机名 (2)”，联系人和聊天记录放在 `lan/instances/2/` 等目录；收到的文件仍统一存入 `lan/received/`。
- 所有记录保存在 `Documents/uav-gcs/lan/`：`contacts.json` 保存电脑、显示名和自动接收设置，`history/<设备 ID>.jsonl` 按行追加完整消息和传输记录，`received/<显示名>/` 直接存放从这台电脑接收的文件和文件夹。记录不删除也不导出，可直接备份该目录。左栏底部 **Records** 打开此目录。
- **Browser link** 为没有安装 UAV GCS 的手机或电脑生成二维码和链接，用 **Add…** 选择文件或文件夹。增删文件时更新链接，已经开始的下载可以继续。可选择手机所在网络对应的本机地址。单文件直接下载，多项或目录生成 ZIP。链接可在 15 分钟内打开。**Stop sharing** 撤销当前链接并结束浏览器下载。

传输使用普通 HTTP，不做配对和加密。两端需要在可互访的 IPv4 局域网内，接收端防火墙需要允许连接。消息、文件和临时令牌以明文传输，设备 ID 由对方自报，自动接收只适用于可信局域网。

## 固件升级

**Tools** 中提供两个并列入口：**PX4 Firmware Flash** 使用 PX4 bootloader 和 `.bin` 文件；**CDC Firmware Update** 使用 [FWUP v1 协议](md/cdc-firmware-update.md) 和 `.pkg` 文件。

两个页面使用相同的布局和操作：选择固件文件，确认设备，点击 **Start update**，用 **Cancel** 停止。进度条表示设备已确认写入的固件字节，并显示传输速率；等待 bootloader、擦除、校验和重启等无法计量的阶段显示已用时间。传输持续 2 秒没有新的确认时，页面提示设备可能正在擦除或写入 Flash。**Task log** 只记录阶段变化、设备信息、传输汇总和警告；端口探测等细节以 debug 级别写入诊断日志（`Ctrl+Alt+L`）。两个页面打开时都会在后台扫描所有 USB 串口，新出现的端口优先，找到 bootloader 后直接显示设备信息，**Start update** 复用这次握手。任务结束后暂停扫描，让设备正常启动应用；需要再次升级时点击 **Scan again**。

CDC 升级先选择固件包，等待长度、包头／正文 CRC32 和正文 SHA-256 校验通过。飞控仍在运行时，可在 **Follow a running USB device** 选择它的当前串口。点击 **Start update**，等到状态提示正在监听，再用原 USB 连接复位飞控。复位后，同一 USB 连接（Windows 用连接位置，其他系统用 USB 序列号）上新出现的端口逐个握手确认，不依赖特定的 VID/PID。默认 **Auto detect bootloader** 会探测所有 USB 串口，也可指定固定的 bootloader 串口。握手后会核对目标 ID、硬件范围、容量和版本，原样发送 512 字节包头及全部正文，保留对齐填充和末尾不足一块的数据。

- 页面打开期间，进入 CDC bootloader 的设备会被握手并保持在升级模式，直到升级或重启；页面显示实际端口和已安装固件信息，有未完成传输时可 **Abort transfer**，有有效固件时可 **Reboot device**。探测帧不含 PX4 的命令结束字节 `0x20`，误发到 PX4 bootloader 也不会执行任何命令。
- 上传中断后会尝试重连同一设备，通过 GET_INFO／BEGIN 使用设备返回的会话 ID 和偏移继续。设备复位后可从头重新发送。
- 传输达到 100% 后仍会等待 END 校验和提交成功，再发送 REBOOT。重启应答丢失会保留“已提交”的结果，单独提示重启未确认。
- **Cancel** 等待正在处理的命令结束，再尝试 ABORT 已确认的会话。若断线导致取消无法确认，会明确提示；可点击 **Scan again** 重新识别设备后使用 **Abort transfer**。已经擦除的原固件无法通过取消恢复。
- 切换工具或工作区不会中断升级；PX4 与 CDC 升级任务互斥。完成或停止后不自动继续握手，确保设备能正常启动应用。

协议层和文件校验位于 `src-tauri/src/cdc_firmware/`；测试位于 `test/rust/cdc_firmware/` 和 `test/frontend/`。当前包头校验以本仓库提供的协议文档为准，其他包头字节原样传输，由设备进一步检查。

## AI 接入

uav-gcs 默认在 `http://127.0.0.1:32123/mcp` 启动本机 MCP 服务。在 **Settings → AI access** 输入客户端名称并选择权限，点击 **Authorize client**，再使用 **Copy configuration** 将 URL 和 Authorization 标头复制到支持 Streamable HTTP 的本机 MCP 客户端。客户端只需配对一次，凭证在撤销前可跨重启使用。**Stop MCP** 同时关闭后续自动启动，**Start MCP** 可重新开启。

新凭证默认勾选五项权限，并授权 **Settings → About → Documents** 所示的 uav-gcs 数据目录。这个目录存放下载的飞控日志和会话归档。授权前可以调整权限或移除目录，额外目录通过 **Choose folder** 添加。已有凭证的 **Edit** 可以修改名称、权限和目录。保存后，客户端用原令牌即可按新权限调用。

MCP 客户端通过 `client_request_permissions` 申请修改自己的权限。传入 `scopes` 或 `directories` 时，该字段为期望的完整列表。省略的字段沿用现有设置，`reason` 可填写申请原因。在 **Settings → AI access → Permission requests** 点击 **Review** 查看生效后的权限和目录，然后选择 **Approve** 或 **Deny**。每个凭证在 MCP 运行期间保留最近一项申请。客户端可以用返回的 `request.id` 作为 `requestId` 再调用该工具查询结果。无参数调用读取当前授权和最近的申请，批准后可用 `tools/list` 刷新工具列表。

授权后，AI 可直接管理连接、文档和分析工作区，读取或导出数据，以及删除当前目录中明确选定的飞控日志。具备 **Device maintenance and control** 权限的客户端也可写入飞控参数、导入 Hammer 参数文件、修改 Hammer 配置和设置消息频率。应用校验通过后直接提交设备操作。

| MCP 工具 | 操作 |
| --- | --- |
| `session_link_health` | 读取接收速率、MAVLink 收包、估计丢包、序号跳变及复位次数。用 `includeOverview` 读取同一会话或 peer 的飞行概览。 |
| `device_terminal_send` | 向在线 Terminal 会话写入 UTF-8 文本或发送 `interrupt`、`escape`、`tab`、`enter`。 |
| `device_raw_transmission_send`、`device_raw_transmission_stop` | 在 Raw 或 Line CSV Console 上发送文本或十六进制数据，支持单次、有限次数重复和停止。用 `device_raw_transmission_status` 取得当前 `runId`。 |
| `device_px4_shell_diagnostics` | 在指定 PX4 上读取版本、内存、任务、Commander 或传感器状态。诊断结束后释放临时 Shell。 |
| `device_parameter_refresh_stop`、`device_log_download_stop` | 停止指定设备上当前的参数读取或飞控日志下载。分别从 `device_parameters` 和 `device_log_catalog` 取得请求 ID 或日志 ID。 |
| `device_actuator_test_start` | 对上锁且配置完整的 Hammer 飞控发起一次 1–3000 毫秒的执行器测试。明确选择电机或舵机编号及目标值。飞控超时会停止测试，任务结果报告测试期间的设备应答。 |
| `device_firmware_update` | PX4 提供 `.bin`、`port` 和 `boardId`。CDC 提供 `.pkg`，并选择固定 `port`、运行时 `sourcePort` 或 `device_list` 返回的 USB 直连 Hammer `target`。 |
| `device_firmware_maintenance` | CDC 的 `inspect` 支持同样的端口选择。中止传输或重启使用固定端口及状态修订号。取消进行中的升级使用原生 `taskId`。 |
| `session_buffer_clear`、`session_raw_retention`、`diagnostics_clear` | 按会话及 peer 清理 Console、Messages 或 Events 的缓存，设置 Console 帧数上限，或清理应用诊断。 |
| `document_set_loaded`、`document_forget_recent`、`document_discard_recovery` | 在同一会话卸载或重载源日志，移除 Recent 项，或删除授权目录中的指定恢复快照。 |
| `plot_spatial_config`、`channel_samples` | 播放或暂停可见的独立 3D 图，从授权的参数文件导入三维模型，读取指定计算曲线的逐点采样值。 |

用 `session_list` 获取当前会话代次，用 `device_list` 获取 MAVLink 目标。TCP Server 和 UDP 的 Terminal 和 Console 写入需要从 `session_peers` 取得 `peerId` 和 `connectedAtMs`，将后者传为 `peerConnectedAtMs`。通过 `workspace_open_firmware` 启动 PX4 探测，再用 `device_firmware_inspect` 读取端口和板卡 ID，也可用 `serial_port_list` 列出当前串口。

跟踪运行中的 CDC 设备时，等 `task_status` 的 `progress.stage` 为 `waiting` 再复位。状态中的 `sourcePortName` 是起始串口，`portName` 是通过 FWUP 握手确认的端口。

长操作返回任务 ID。用 `task_status` 查询进度、应答和取消可用性，用 `task_cancel` 请求停止本客户端的任务。**Tools → Diagnostics** 在 Info 级别显示 MCP 调用和任务结果。无限重复发送、任意 PX4 Shell 输入和系统剪贴板由桌面控件提供。

## 从哪里读代码

| 想了解的内容 | 入口 |
| --- | --- |
| 创建、连接、关闭会话 | [sessionActions.ts](src/services/sessionActions.ts) |
| 前后端数据契约 | [session.ts](src/models/session.ts)、[types.rs](src-tauri/src/session/types.rs) |
| 协议注册和支持的来源 | [registry.rs](src-tauri/src/protocol/registry.rs) |
| 设备收发和解析循环 | [worker.rs](src-tauri/src/session/worker.rs) |
| 协议数据如何变成前端事件 | [events.rs](src-tauri/src/session/events.rs) |
| 飞控参数协议和统一界面 | [parameters/](src-tauri/src/protocol/mavlink/parameters/)、[hammer/](src-tauri/src/protocol/mavlink/hammer/)、[parameters/](src/components/session/mavlink/common/parameters/) |
| 通用、PX4 和自研飞控界面 | [common/](src/components/session/mavlink/common/)、[px4/](src/components/session/mavlink/px4/)、[hammer/](src/components/session/mavlink/hammer/) |
| 前端事件订阅与批处理 | [useSessionEvents.ts](src/services/useSessionEvents.ts) |
| 缓存配置、估算预算与 IPC 额度 | [bufferLimits.ts](src/models/bufferLimits.ts)、[cacheBudget.ts](src/store/session/cacheBudget.ts)、[delivery.rs](src-tauri/src/session/delivery.rs) |
| 状态仓库的组成 | [useSessionStore.ts](src/store/useSessionStore.ts)、[session/](src/store/session/) |
| 绘图实例、视口和数据窗口 | [PlotController.ts](src/components/session/plot/PlotController.ts)、[plot/](src/components/session/plot/) |
| GPU 曲线、共享显存资源与 Canvas 回退 | [gpu/](src/components/session/plot/gpu/) |
| 三维字段绑定、帧对齐、播放与场景 | [plot3d/](src/components/session/plot3d/)、[spatialPlot.ts](src/models/spatialPlot.ts) |
| 日志消息索引和历史详情 | [message_history.rs](src-tauri/src/protocol/message_history.rs)、[LogMessageDetail.tsx](src/components/session/messages/LogMessageDetail.tsx) |
| 归档校验和分块保存 | [archiveSchema.ts](src/services/archiveSchema.ts)、[archive.rs](src-tauri/src/archive.rs) |
| 添加或选择会话面板 | [sessionPanelRegistry.ts](src/components/session/workspace/sessionPanelRegistry.ts) |

进一步阅读：

- [编码与贡献规范](CONTRIBUTING.md)：模块边界、可读性、状态管理、测试和提交要求；开发者与 AI 共用。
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
├── frontend/     # 前端单元、组件测试、浏览器绘图检查和 setup.ts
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
