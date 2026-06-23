import argparse
import asyncio
import math
import time


def format_frame(name: str, boot_ms: int, values: list[float]) -> bytes:
    fields = [str(boot_ms)]
    fields.extend(f"{value:.6f}" for value in values)
    return f"{name}: {', '.join(fields)}\n".encode("ascii")


async def handle_client(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    peer = writer.get_extra_info("peername")
    print(f"\n[+] Ground station connected from {peer}. Sending Line CSV telemetry...")

    tick = 0.0
    start_time = time.monotonic()

    try:
        while True:
            now = time.monotonic()
            boot_ms = int((now - start_time) * 1000)

            pos = [
                math.sin(tick * 0.7) * 10.0,
                math.cos(tick * 0.5) * 4.0,
                -2.0 + math.sin(tick * 0.3) * 0.8,
            ]
            vel = [
                math.cos(tick * 0.7) * 0.7,
                -math.sin(tick * 0.5) * 0.2,
                math.cos(tick * 0.3) * 0.1,
            ]
            att = [
                math.sin(tick) * 0.2,
                math.cos(tick * 0.8) * 0.15,
                (tick * 0.5) % (2.0 * math.pi),
            ]
            imu = [
                math.sin(tick * 3.0) * 0.05,
                math.cos(tick * 2.8) * 0.05,
                9.81 + math.sin(tick * 2.0) * 0.1,
                math.sin(tick * 1.5) * 0.01,
                math.cos(tick * 1.4) * 0.01,
                math.sin(tick * 1.3) * 0.02,
            ]

            frames = [
                format_frame("pos", boot_ms, pos),
                format_frame("vel", boot_ms, vel),
                format_frame("att", boot_ms, att),
                format_frame("imu", boot_ms, imu),
            ]

            # Send a shorter message at a lower rate so dynamic field counts can
            # be verified without every message having exactly three values.
            if boot_ms // 1000 != (boot_ms - 50) // 1000:
                battery = [
                    15.2 - (boot_ms / 1000.0) * 0.002,
                    98.0 - (boot_ms / 1000.0) * 0.01,
                ]
                frames.append(format_frame("battery", boot_ms, battery))

            for frame in frames:
                writer.write(frame)

            await writer.drain()
            tick += 0.05
            await asyncio.sleep(0.05)
    except (ConnectionResetError, BrokenPipeError):
        print("[-] Ground station disconnected.")
    finally:
        writer.close()
        await writer.wait_closed()


async def main() -> None:
    parser = argparse.ArgumentParser(
        description="TCP simulator for the Line CSV parser."
    )
    parser.add_argument("--host", default="localhost", help="Host to bind.")
    parser.add_argument("--port", type=int, default=8080, help="TCP port to bind.")
    args = parser.parse_args()

    server = await asyncio.start_server(handle_client, args.host, args.port)
    print("Line CSV TCP simulator started.")
    print(f"Connect GCS with transport TCP client {args.host}:{args.port}")
    print("Select parser: Line CSV")
    print("Example frame: pos: <ms>, <x>, <y>, <z>\\n")

    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    asyncio.run(main())
