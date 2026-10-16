import asyncio
import time
import math
from pymavlink.dialects.v20 import common as mavlink2

async def handle_client(reader, writer):
    """原始 TCP 连接处理——直接发送 MAVLink 二进制，无 WebSocket 帧包装"""
    print("\n[+] 地面站已连接 (Raw TCP)！开始发送 telemetry 数据...")

    mav = mavlink2.MAVLink(None, srcSystem=1, srcComponent=1)

    tick = 0
    base_alt = 100.0
    start_time = time.time()

    try:
        while True:
            boot_ms = int((time.time() - start_time) * 1000)

            # 1. ATTITUDE (msg_id: 30)
            roll = math.sin(tick) * 0.2
            pitch = math.cos(tick * 0.8) * 0.15
            yaw = (tick * 0.5) % (2 * math.pi)

            msg = mav.attitude_encode(
                time_boot_ms=boot_ms,
                roll=roll, pitch=pitch, yaw=yaw,
                rollspeed=0, pitchspeed=0, yawspeed=0
            )
            writer.write(msg.pack(mav))

            # 2. GLOBAL_POSITION_INT (msg_id: 33)
            alt = base_alt + math.sin(tick * 0.2) * 5
            msg = mav.global_position_int_encode(
                time_boot_ms=boot_ms,
                lat=int(30.6586 * 1e7),
                lon=int(104.0648 * 1e7),
                alt=int(alt * 1000),
                relative_alt=int(alt * 1000),
                vx=0, vy=0, vz=0, hdg=0
            )
            writer.write(msg.pack(mav))

            # 3. 每秒发送慢速数据
            if int(tick * 20) % 20 == 0:
                # HEARTBEAT (msg_id: 0)
                msg = mav.heartbeat_encode(
                    type=mavlink2.MAV_TYPE_QUADROTOR,
                    autopilot=mavlink2.MAV_AUTOPILOT_ARDUPILOTMEGA,
                    base_mode=128 if int(tick) % 10 > 5 else 0,
                    custom_mode=0,
                    system_status=mavlink2.MAV_STATE_ACTIVE
                )
                writer.write(msg.pack(mav))

                # SYS_STATUS (msg_id: 1)
                msg = mav.sys_status_encode(
                    onboard_control_sensors_present=0,
                    onboard_control_sensors_enabled=0,
                    onboard_control_sensors_health=0,
                    load=0,
                    voltage_battery=15200,
                    current_battery=1000,
                    battery_remaining=int(98 - (tick % 50)),
                    drop_rate_comm=0, errors_comm=0,
                    errors_count1=0, errors_count2=0, errors_count3=0, errors_count4=0
                )
                writer.write(msg.pack(mav))

                # GPS_RAW_INT (msg_id: 24)
                msg = mav.gps_raw_int_encode(
                    time_usec=0, fix_type=3,
                    lat=0, lon=0, alt=0, eph=0, epv=0, vel=0, cog=0,
                    satellites_visible=12 + int(math.sin(tick) * 3)
                )
                writer.write(msg.pack(mav))

            await writer.drain()

            tick += 0.05
            await asyncio.sleep(0.05)

    except ConnectionResetError:
        print("[-] 地面站断开了连接。")

async def main():
    server = await asyncio.start_server(handle_client, "localhost", 8080)
    print("🚀 TCP 无人机模拟器已启动！")
    print("👉 请在网页端点击 [TCP/UDP] 按钮连接 (tcpout:localhost:8080)")
    async with server:
        await server.serve_forever()

if __name__ == "__main__":
    asyncio.run(main())
