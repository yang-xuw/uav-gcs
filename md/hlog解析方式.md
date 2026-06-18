通信层
  飞控通过 USB CDC 虚拟串口输出 MAVLink。地面站只需要按标准 MAVLink 串口流解析即可，USB CDC 不需要真实波特率，但程序里通常仍会打开一个串口设备。

  飞控当前 MAVLink 身份：

  system_id = 1
  component_id = 254
  heartbeat = 1 Hz

  地面站启动后先监听 HEARTBEAT，确认收到来自 sysid=1, compid=254 的心跳，再开始请求日志。

  日志列表
  发送 LOG_REQUEST_LIST：

  target_system    = 1
  target_component = 0 或 254
  start            = 0
  end              = 0xFFFF

  飞控返回若干个 LOG_ENTRY：

  id           = 日志编号，例如 3 表示 LOG00003.hlog
  num_logs     = 当前日志总数
  last_log_num = 当前最大日志编号
  size         = 文件大小，单位 byte

  注意：id 不一定连续，地面站不要假设 0..last_log_num 都存在。正确做法是收集收到的 LOG_ENTRY.id 列表。列表结束没有专门的结束包，建议在收到 num_logs 个不同日志，或最后一个 LOG_ENTRY 后超时 500-1000 ms 时认为列表完成。若没
  有日志，飞控会返回一个 num_logs=0, size=0 的空条目。

  下载日志
  推荐一次请求整个文件：

  LOG_REQUEST_DATA
  target_system    = 1
  target_component = 0 或 254
  id               = LOG_ENTRY.id
  ofs              = 0
  count            = LOG_ENTRY.size

  飞控返回 LOG_DATA：

  id     = 日志编号
  ofs    = 这一包数据在文件中的偏移
  count  = 本包有效字节数，最大 90
  data   = 有效数据是 data[0:count]

  地面站按 ofs 把数据写入本地缓冲区。count == 0 表示本次传输结束，或者请求的日志不存在/offset 超过文件尾。

  建议实现：

  1. 建一个 bytearray(size)
  2. 每收到 LOG_DATA 且 id 匹配：
     - count == 0：结束
     - count > 90：丢弃该包
     - ofs + count > size：扩容或标记异常，通常按实际收到长度处理
     - data[0:count] 写入 buffer[ofs:ofs+count]
  3. 维护已收到区间
  4. 超时未收到新包时，重新请求缺失区间
  5. 下载完成或取消后发送 LOG_REQUEST_END

  USB CDC 通常不会丢包，但地面站最好仍按 ofs 拼接，不要只按接收顺序追加。

  HLOG 文件格式
  当前 HLOG 是小端二进制格式。文件名形如：

  LOG00003.hlog

  文件头固定 32 字节：

  offset  size  type      name
  0       4     char[4]   magic = "HLOG"
  4       2     uint16    version = 1
  6       2     uint16    header_size = 32
  8       4     uint32    created_boot_ms
  12      4     uint32    record_header_size = 8
  16      4     uint32    flags = 0
  20      12    uint8[12] reserved

  后面是连续 record：

  record header，8 字节：
  uint16 type
  uint16 length
  uint32 time_ms

  payload：
  length 字节

  当前 record 类型：

  type = 1   schema，ASCII 字符串，末尾可能有 \0
  type = 10  flight_sample，固定 312 字节

  flight_sample payload 布局：

  float[3]  desired_pos
  float[3]  desired_vel
  float[3]  desired_acc
  float[4]  desired_quat
  float[3]  desired_euler
  float[3]  desired_angular_vel
  float[3]  desired_thrust
  float[3]  desired_torque
  float[3]  state_pos
  float[3]  state_vel
  float[3]  state_acc
  float[4]  state_quat
  float[3]  state_euler
  float[3]  state_angular_vel
  float[3]  imu_acc
  float[3]  imu_gyro
  float[4]  motors
  float[3]  actuator_servos
  float[3]  servo_angles
  float[16] rc_input
  uint8     rc_mode
  uint8     actuate_mode
  uint8     trajectory
  uint8     arm
  uint8     kill
  uint8     signal_lost
  uint8     link_quality
  uint8     reserved

  全部 float 是 32-bit IEEE754 little-endian。time_ms 是飞控启动后的毫秒时间。

  异常/未写完文件处理
  SD 卡拔出、断电、写入失败时，.hlog 可能只写完前半部分。地面站解析时必须把 HLOG 当作“可截断的 append-only 文件”。

  推荐规则：

  1. 文件大小 < 32：无效日志
  2. magic != "HLOG"：无效日志
  3. version != 1：暂不支持
  4. header_size != 32 或 record_header_size != 8：暂不支持
  5. 从 offset=32 开始逐条解析 record
  6. 剩余字节 < 8：认为尾部 record header 没写完，停止解析，前面的数据有效
  7. offset + 8 + length > file_size：认为尾部 payload 没写完，停止解析
  8. type=10 但 length != 312：认为从这里开始损坏，停止解析
  9. type=1：按 ASCII schema 保存，可去掉末尾 \0
  10. 未知 type：如果 length 没越界，可以跳过；如果越界，停止解析

  也就是说：不要因为尾部损坏丢掉整个日志。只要文件头正确，前面完整的 sample 都可以使用。

  最常见的异常状态：

  下载大小小于 LOG_ENTRY.size：
      通信中断或飞控读 SD 失败。重试缺失区间；仍失败则保存 partial 文件。

  LOG_DATA 很快返回 count=0：
      文件不存在、offset 超过文件尾、SD 当前不可用，或飞控无法打开该日志。

  HLOG 结尾剩余 1-7 字节：
      record header 没写完，忽略尾部。

  HLOG 最后一条 record header 完整，但 payload 不足：
      采样数据没写完，忽略这条 record。

  文件只有 header/schema，没有 sample：
      飞控刚创建日志后断电/拔卡，可以显示为空日志。

  文件头也不完整或 magic 错误：
      不作为 HLOG 显示。

  最后，地面站下载完成后发送：

  LOG_REQUEST_END
  target_system    = 1
  target_component = 0 或 254

  如果用户要删除日志，可以实现标准 LOG_ERASE，但飞控当前只允许未解锁/未 armed 时删除。