# 需要先安装: pip install websockets
import asyncio
import websockets
import time

async def mock_drone(websocket):
    print("地面站已连接！")
    while True:
        # 每秒发送一段垃圾数据（代表二进制的mavlink包）
        await websocket.send(b'\xfe\x09\x4a\x01\x01\x00\x00\x00\x00\x00\x02\x03\x51\x04\x03')
        await asyncio.sleep(0.1) # 10Hz

async def main():
    async with websockets.serve(mock_drone, "localhost", 8080):
        print("WebSocket 服务器已启动 ws://localhost:8080")
        await asyncio.Future()  # 永久运行

asyncio.run(main())