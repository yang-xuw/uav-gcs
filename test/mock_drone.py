import asyncio
import websockets
import time
import math
from pymavlink.dialects.v20 import common as mavlink2

# 这是一个微型的无人机模拟器，它会模拟飞控，并把状态打包成MAVLink二进制发给前端
async def mock_drone(websocket):
    print("\n[+] 网页地面站已连接！开始发送 telemetry 数据...")
    
    # 建立一个 MAVLink 实例（System ID=1, Component ID=1）
    mav = mavlink2.MAVLink(None, srcSystem=1, srcComponent=1)
    
    tick = 0
    base_alt = 100.0
    start_time = time.time()
    
    try:
        while True:
            boot_ms = int((time.time() - start_time) * 1000)

            # 1. 模拟姿态数据 (让飞机在空中来回晃动)
            roll = math.sin(tick) * 0.2  # 弧度 (约11度)
            pitch = math.cos(tick * 0.8) * 0.15
            yaw = (tick * 0.5) % (2 * math.pi)
            
            # 打包 ATTITUDE 消息 (msg_id: 30)
            msg_attitude = mav.attitude_encode(
                time_boot_ms=boot_ms,
                roll=roll,
                pitch=pitch,
                yaw=yaw,
                rollspeed=0, pitchspeed=0, yawspeed=0
            )
            # 发送二进制流给网页
            await websocket.send(msg_attitude.pack(mav))

            # 2. 模拟高度数据 (轻微上下浮动)
            alt = base_alt + math.sin(tick * 0.2) * 5
            
            # 打包 GLOBAL_POSITION_INT (msg_id: 33)
            msg_pos = mav.global_position_int_encode(
                time_boot_ms=boot_ms,
                lat=int(30.6586 * 1e7), # 纬度
                lon=int(104.0648 * 1e7), # 经度
                alt=int(alt * 1000),     # 绝对高度 (mm)
                relative_alt=int(alt * 1000), # 相对高度 (mm)
                vx=0, vy=0, vz=0, hdg=0
            )
            await websocket.send(msg_pos.pack(mav))

            # 3. 每秒发送一次慢速数据（电池、GPS、心跳）
            if int(tick * 20) % 20 == 0:  
                # 心跳包 HEARTBEAT (msg_id: 0) - 模拟已解锁(MAV_MODE_FLAG_SAFETY_ARMED = 128)
                msg_hb = mav.heartbeat_encode(
                    type=mavlink2.MAV_TYPE_QUADROTOR,
                    autopilot=mavlink2.MAV_AUTOPILOT_ARDUPILOTMEGA,
                    base_mode=128 if int(tick) % 10 > 5 else 0, # 每 5 秒切换一次解锁状态
                    custom_mode=0,
                    system_status=mavlink2.MAV_STATE_ACTIVE
                )
                await websocket.send(msg_hb.pack(mav))

                # 电池状态 SYS_STATUS (msg_id: 1)
                msg_sys = mav.sys_status_encode(
                    onboard_control_sensors_present=0,
                    onboard_control_sensors_enabled=0,
                    onboard_control_sensors_health=0,
                    load=0,
                    voltage_battery=15200, # 15.2V
                    current_battery=1000,
                    battery_remaining=int(98 - (tick % 50)), # 电量慢慢往下掉
                    drop_rate_comm=0, errors_comm=0, errors_count1=0, errors_count2=0, errors_count3=0, errors_count4=0
                )
                await websocket.send(msg_sys.pack(mav))

                # GPS 星数 GPS_RAW_INT (msg_id: 24)
                msg_gps = mav.gps_raw_int_encode(
                    time_usec=0,
                    fix_type=3, # 3D 定位
                    lat=0, lon=0, alt=0, eph=0, epv=0, vel=0, cog=0,
                    satellites_visible=12 + int(math.sin(tick) * 3) # 星数在 9-15 之间变化
                )
                await websocket.send(msg_gps.pack(mav))

            # 更新刻度，并控制发送频率 (1000ms / 20Hz = 50ms)
            tick += 0.05
            await asyncio.sleep(0.05)
            
    except websockets.exceptions.ConnectionClosed:
        print("[-] 网页端断开了连接。")

async def main():
    # 启动 WebSocket 服务器，监听 8080 端口
    async with websockets.serve(mock_drone, "localhost", 8080):
        print("🚀 Python 无人机模拟器已启动！")
        print("👉 请在网页端点击 [TCP/UDP] 按钮连接 ws://localhost:8080")
        await asyncio.Future()  # 永久运行

if __name__ == "__main__":
    asyncio.run(main())