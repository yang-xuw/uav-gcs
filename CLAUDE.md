# UAV GCS — Tauri Desktop Ground Control Station

## Overview

Cross-platform drone ground control station built with Tauri v2. Rust backend handles MAVLink communication (encode, decode, CRC, serial/TCP transport). React frontend is pure UI rendering. The two layers communicate via Tauri IPC (commands + events).

**Status**: Downlink (telemetry) + Uplink (ARM/DISARM/RTL) working over TCP and serial.

## Tech Stack

| Layer | Tech |
|---|---|
| Desktop shell | Tauri v2 (Rust + system WebView) |
| Frontend | Vite 8 + React 19 + TypeScript 6 |
| Styling | Tailwind CSS 3 (dark theme) |
| State | Zustand 5 |
| Map | React-Leaflet 5 + Gaode / ArcGIS tiles |
| Icons | Lucide-React |
| MAVLink | Rust `mavlink` crate v0.18 (with `ardupilotmega` dialect) |
| Async | Tokio |
| Serial | `serialport` crate v4.9 |

## How It Works

```
┌── React (WebView) ──────────────────┐    ┌── Rust (src-tauri/) ────────────────┐
│                                      │    │                                    │
│  App.tsx          Layout + wiring    │    │  lib.rs                            │
│  HudView.tsx      Attitude indicator │    │   ├─ Commands (frontend → backend) │
│  useUavStore.ts   Zustand store      │IPC │   │   connect / disconnect         │
│  TauriBridge.ts   invoke() / listen()│◄──►│   │   send_command                 │
│                                      │    │   │   list_serial_ports            │
│  Frontend NEVER:                    │    │   ├─ Events (backend → frontend)    │
│  - parses MAVLink binary            │    │   │   telemetry / conn-status       │
│  - computes CRC                     │    │   │   bytes-received / log-msg       │
│  - opens serial ports               │    │   │   conn-error                    │
│                                      │    │   ├─ mavlink_service.rs            │
│                                      │    │   │   MavLinkState: connect,       │
│                                      │    │   │   recv loop, send commands      │
│                                      │    │   └─ telemetry.rs                  │
│                                      │    │      TelemetryData, ConnStatus     │
└──────────────────────────────────────┘    └────────────────────────────────────┘
```

### Data Flow

```
Flight Controller / Simulator
        │ TCP (tcpout:host:port) or Serial (serial:/dev/ttyXXX:baud)
        ▼
mavlink::connect() → Connection<MavMessage>
        │
        ▼
run_recv_loop() [background thread]
  │   conn.try_recv() → MavMessage enum
  │   match HEARTBEAT / ATTITUDE / GLOBAL_POSITION_INT / SYS_STATUS / GPS_RAW_INT
  │   → TelemetryData
  ▼
app_handle.emit("telemetry", data)
app_handle.emit("conn-status", ...)
app_handle.emit("bytes-received", ...)
app_handle.emit("log-msg", ...)
        │
        ▼
Tauri IPC → TauriBridge.ts listeners
        │
        ▼
useUavStore.getState().updateTelemetry(data)
        │
        ▼
React components re-render (selective subscriptions via Zustand)
```

## Project Layout

```
uav-gcs/
├── src/                           # React frontend
│   ├── App.tsx                    # Main layout: map, sidebar, event wiring
│   ├── main.tsx                   # React entry point
│   ├── index.css                  # Tailwind base + global styles
│   ├── components/
│   │   └── HudView.tsx            # Artificial horizon (CSS transform)
│   ├── services/
│   │   └── TauriBridge.ts         # IPC wrapper: invoke() + listen()
│   └── store/
│       └── useUavStore.ts         # Zustand store (pure UI state)
│
├── src-tauri/                     # Rust backend
│   ├── Cargo.toml                 # Dependencies: tauri, mavlink, tokio, serialport
│   ├── tauri.conf.json            # Tauri config: window, bundle, build commands
│   ├── capabilities/default.json  # IPC permissions (core:default + events)
│   ├── .cargo/config.toml         # Windows cross-compilation linker
│   └── src/
│       ├── main.rs                # Windows subsystem declaration
│       ├── lib.rs                 # Tauri Builder, command registration, managed state
│       ├── mavlink_service.rs     # Connection lifecycle, recv loop, message encoding
│       └── telemetry.rs           # TelemetryData + ConnStatus structs (Serialize)
│
├── test/
│   ├── mock_drone.py              # [Deprecated] WebSocket-based simulator
│   └── mock_drone_tcp.py          # Raw TCP simulator for development
│
├── package.json                   # npm scripts + dependencies
├── vite.config.ts                 # Vite configuration
└── tsconfig.json                  # TypeScript project references
```

## Getting Started

### Prerequisites

```bash
# Linux system libraries (Debian/Ubuntu)
sudo apt install libdbus-1-dev pkg-config libgtk-3-dev libwebkit2gtk-4.1-dev \
  libjavascriptcoregtk-4.1-dev libsoup-3.0-dev librsvg2-dev

# Rust toolchain
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh

# Node.js (v18+)
# Install via nvm or system package manager
```

### Development

```bash
npm install

# Terminal 1: start simulator
python3 test/mock_drone_tcp.py

# Terminal 2: start Tauri dev mode
npm run tauri dev
```

Click **TCP/UDP** to connect to the simulator (`tcpout:localhost:8080`). Telemetry should appear within a second.

### npm Scripts

| Command | Purpose |
|---|---|
| `npm run dev` | Vite dev server only (no Rust backend) |
| `npm run build` | Vite production build (frontend only) |
| `npm run tauri dev` | Full Tauri dev mode (Rust + Vite, hot-reload) |
| `npm run tauri build` | Production build for current platform |
| `npm run typecheck` | TypeScript type check (optional, not in build pipeline) |

## Connection Address Format

The `connect` command accepts standard MAVLink address strings:

| Format | Example |
|---|---|
| TCP client | `tcpout:192.168.1.100:14550` |
| TCP server | `tcpin:0.0.0.0:14550` |
| Serial | `serial:/dev/ttyUSB0:57600` or `serial:COM3:57600` |
| UDP | `udpin:0.0.0.0:14550` |

The UI serial picker auto-detects available ports and constructs the `serial:` address.

## UI Overview

```
┌───────────────────────────────────────────────────────────┐
│ [NAV] WEB GCS v1.0    ● DISCONNECTED  RX:0KB  GPS:0 SATS │  ← header
│                         [USB▼] [TCP/UDP]     🔋0%         │
├────────────┬──────────────────────────────────────────────┤
│ ATTITUDE   │                                              │
│   HUD      │            Map (Leaflet)                    │
│  ┌──────┐  │            - Street / Satellite / Hybrid     │
│  │  ✈   │  │            - UAV position marker            │
│  └──────┘  │                                              │
│ PITCH 0.0° │                                              │
│ ROLL  0.0° │                                              │
│ ALT   0.0m │                                              │
├────────────┤                                              │
│ COMMAND    │                                              │
│ [ARM/DISARM]│                                              │
│ [RTL]      │                                              │
│ FLIGHT MODE│                                              │
│  UNKNOWN   │                                              │
├────────────┤                                              │
│ LOG        │  CLEAR                                       │
│ Connecting to ...                                         │
│ Connected. Waiting ...                                    │
│ Receiving telemetry...                                    │
└────────────┴──────────────────────────────────────────────┘
```

## Key Rust Structures

### `MavLinkState` (Tauri managed state, in `mavlink_service.rs`)

- `connect(app_handle, address)` — Spawns a background thread: creates connection via `mavlink::connect()`, runs `run_recv_loop()`, emits events. Returns immediately.
- `send_command(cmd)` — Sends `ServiceCommand` through `mpsc::channel` to the recv thread.
- `disconnect()` — Sets the stop flag and sends `ServiceCommand::Disconnect`.

### `ServiceCommand` enum

| Variant | MAVLink Command |
|---|---|
| `ArmDisarm(true)` | `MAV_CMD_COMPONENT_ARM_DISARM` (param1=1) |
| `ArmDisarm(false)` | `MAV_CMD_COMPONENT_ARM_DISARM` (param1=0) |
| `Rtl` | `MAV_CMD_NAV_RETURN_TO_LAUNCH` |
| `SetMode(String)` | `MAV_CMD_DO_SET_MODE` |
| `Disconnect` | Internal — stops the recv loop |

### `run_recv_loop()` (background thread, in `mavlink_service.rs`)

1. `conn.try_recv()` — non-blocking read. Returns immediately with either a parsed message or a "not ready" error.
2. Match on `MavMessage` enum variants:
   - `ATTITUDE` → roll, pitch, yaw (converted from radians to degrees)
   - `GLOBAL_POSITION_INT` → relative_alt (mm → m)
   - `SYS_STATUS` → battery_remaining
   - `GPS_RAW_INT` → satellites_visible
   - `HEARTBEAT` → base_mode (armed flag)
3. Emit updated `TelemetryData` via `"telemetry"` event.
4. Check `cmd_rx.try_recv()` for pending outgoing commands.
5. Sleep 10ms, repeat.

The `try_recv()` + sleep pattern ensures the loop can always process commands (disconnect, send) even when no MAVLink data is arriving.

## Key Frontend Structures

### `TauriBridge.ts`

```typescript
// Commands (frontend → backend)
connect(address: string): Promise<void>        // invoke('connect')
disconnect(): Promise<void>                    // invoke('disconnect')
sendCommand('arm'|'disarm'|'rtl'): Promise<void> // invoke('send_command')
listSerialPorts(): Promise<SerialPortInfo[]>   // invoke('list_serial_ports')

// Events (backend → frontend, each returns an unsubscribe function)
onTelemetry(fn): Promise<() => void>     // listen('telemetry')
onConnStatus(fn): Promise<() => void>    // listen('conn-status')
onBytesReceived(fn): Promise<() => void> // listen('bytes-received')
onLogMsg(fn): Promise<() => void>        // listen('log-msg')
onError(fn): Promise<() => void>         // listen('conn-error')
```

### `useUavStore.ts`

Pure UI state store. Fields mirror `TelemetryData` one-to-one. State updates are driven entirely by Tauri event callbacks registered in `App.tsx`'s `useEffect`. Components subscribe selectively via Zustand selectors.

## Building for Distribution

### Current platform

```bash
npm run tauri build
```

Output in `src-tauri/target/release/bundle/`.

### Cross-compile for Windows from WSL2/Linux

```bash
# One-time setup
rustup target add x86_64-pc-windows-gnu
sudo apt install mingw-w64 binutils-mingw-w64-x86-64 nsis

# Build
npm run tauri build -- --target x86_64-pc-windows-gnu
```

Output: `src-tauri/target/x86_64-pc-windows-gnu/release/bundle/nsis/uav-gcs_*.exe`

The `.cargo/config.toml` is pre-configured with the cross-linker.

## Current Capabilities & Roadmap

### Done
- MAVLink V2 decode (ATTITUDE, GLOBAL_POSITION_INT, SYS_STATUS, GPS_RAW_INT, HEARTBEAT)
- MAVLink V2 encode (COMMAND_LONG for ARM/DISARM, RTL)
- TCP transport (network telemetry radios)
- Serial transport (direct USB connection, auto-detection, manual input)
- Real-time HUD (attitude indicator via CSS transform)
- Map with three tile layer options
- Log panel (connection lifecycle, data status, errors)
- Windows cross-compilation from Linux

### Next
- Mission Protocol (waypoint upload)
- Parameter Protocol (param editor)
- Serial port hardware testing with real flight controllers
- Application icon (currently placeholder)
- Rust unit tests

## Notes

- The build command (`vite build`) skips `tsc` type checking. React-Leaflet v5 has type incompatibilities with TypeScript 6 that are cosmetic and don't affect runtime. Use `npm run typecheck` to run type checks separately.
- `mock_drone.py` (WebSocket) is deprecated. Use `mock_drone_tcp.py` (raw TCP) for testing.
- On Windows, serial ports are listed as `COM1`, `COM2`, etc. On Linux, `/dev/ttyUSB0`, `/dev/ttyACM0`, etc.
