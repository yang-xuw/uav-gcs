# UAV GCS - Tauri Desktop Ground Control Station

This repository is a desktop UAV ground station built with Tauri v2. The frontend is a React/Vite UI, and the backend is Rust code that owns all MAVLink transport, parsing, command sending, and serial-port enumeration.

The most important rule in this codebase: the frontend renders state and sends user intent; the Rust backend talks to MAVLink.

## Current Status

Working features:

- MAVLink telemetry downlink over serial and TCP.
- MAVLink command uplink for arm, disarm, and RTL.
- PX4/ArduPilot-style MAVLink receive path using the Rust `mavlink` crate with the `ardupilotmega` dialect.
- Serial-port discovery with readable USB details.
- Manual serial port and baud-rate selection before connecting.
- Main ground-station UI with HUD, map, command panel, logs, connection status, RX counter, GPS count, and battery state.
- Real-time MAVLink Inspector overlay for viewing received message groups and latest payload details.
- MAVLink v1 and v2 receive support via `set_allow_recv_any_version(true)`.
- Frontend build with `npm run build`.

Known caveats:

- `npm run typecheck` currently reports React-Leaflet prop type issues, although `npm run build` succeeds.
- `bytes_received` is currently an estimate (`+30` per decoded MAVLink frame), not the exact raw byte count.
- `flight_mode` is currently displayed from `HEARTBEAT.custom_mode` debug formatting, not decoded into PX4/ArduPilot mode names.
- MAVLink Inspector payloads are formatted with Rust `Debug` output, not a custom MAVLink field schema.
- `ServiceCommand::SetMode` exists but is not exposed by the current UI.
- `.spec-workflow/` is untracked local workflow data and is not part of the app.

## Tech Stack

| Area | Technology |
| --- | --- |
| Desktop shell | Tauri v2 |
| Backend | Rust |
| Frontend | React 19, TypeScript, Vite 8 |
| Styling | Tailwind CSS |
| State | Zustand |
| Map | React-Leaflet / Leaflet |
| Icons | Lucide React |
| MAVLink | Rust `mavlink` crate, `ardupilotmega` dialect |
| Serial | Rust `serialport` crate |
| Packaging | Tauri CLI |

## Architecture

```
Flight controller / simulator
        |
        | serial:COM3:115200
        | serial:/dev/ttyACM0:115200
        | tcpout:localhost:8080
        v
Rust backend: src-tauri/src/mavlink_service.rs
        |
        | mavlink::connect::<MavMessage>()
        | conn.try_recv()
        | parse ATTITUDE / HEARTBEAT / SYS_STATUS / GPS_RAW_INT / GLOBAL_POSITION_INT
        |
        +--> Tauri event: telemetry
        +--> Tauri event: bytes-received
        +--> Tauri event: conn-status
        +--> Tauri event: log-msg
        +--> Tauri event: mavlink-messages
        |
        v
Frontend bridge: src/services/TauriBridge.ts
        |
        v
React UI: src/App.tsx, src/components/*
        |
        v
Zustand store: src/store/useUavStore.ts
```

The frontend never opens serial ports, parses MAVLink binary frames, computes CRCs, or sends raw MAVLink packets. It calls Tauri commands and listens for typed events.

## Runtime Data Flow

1. The user chooses USB serial or TCP in `src/App.tsx`.
2. For serial, the UI lists ports with `listSerialPorts()`, lets the user select a port and baud rate, then connects with an address such as `serial:COM3:115200`.
3. `src/services/TauriBridge.ts` calls the Rust `connect` command.
4. `src-tauri/src/lib.rs` forwards the command to the managed `MavLinkState`.
5. `MavLinkState::connect()` starts a background thread and calls `mavlink::connect::<MavMessage>(&address)`.
6. `run_recv_loop()` repeatedly drains MAVLink frames with `conn.try_recv()`.
7. Telemetry messages update a local `TelemetryData` snapshot.
8. Telemetry and RX count are emitted at about 30 Hz when data changed.
9. If MAVLink Inspector is active, raw decoded messages are batched and emitted as `mavlink-messages` roughly every 16 ms.
10. React event listeners update Zustand and component-local state.

## Project Layout

```
uav-gcs/
├── src/
│   ├── App.tsx
│   ├── App.css
│   ├── index.css
│   ├── main.tsx
│   ├── components/
│   │   ├── HudView.tsx
│   │   └── MavlinkInspector.tsx
│   ├── services/
│   │   └── TauriBridge.ts
│   └── store/
│       └── useUavStore.ts
├── src-tauri/
│   ├── Cargo.toml
│   ├── tauri.conf.json
│   ├── capabilities/default.json
│   └── src/
│       ├── main.rs
│       ├── lib.rs
│       ├── mavlink_service.rs
│       └── telemetry.rs
├── test/
│   ├── mock_drone_tcp.py
│   ├── mock_drone.py
│   └── test_websocket.py
├── package.json
├── vite.config.ts
├── tailwind.config.js
└── CLAUDE.md
```

## Frontend Files

### `src/App.tsx`

Main application shell. It is responsible for:

- Registering Tauri event listeners on mount.
- Updating the Zustand store from backend telemetry/status events.
- Managing the visible log panel.
- Showing connection errors.
- Listing serial ports.
- Keeping serial port selection separate from connecting.
- Keeping baud-rate selection separate from port selection.
- Creating serial connection addresses.
- Creating the default TCP simulator connection address.
- Showing and hiding the MAVLink Inspector overlay.

Important UI behavior:

- Clicking the USB button only opens the serial picker. It does not connect immediately.
- Clicking a listed COM/tty device only selects that device. It does not connect immediately.
- The Connect button builds `serial:${port}:${baud}`.
- The TCP/UDP button currently connects to `tcpout:localhost:8080`.
- The MAVLink button opens an in-window Inspector overlay and calls `setInspectorActive(true)`.
- Closing the Inspector calls `setInspectorActive(false)`.

Default baud-rate suggestions:

```ts
const COMMON_BAUD_RATES = ['57600', '115200', '921600', '38400', '9600'];
```

### `src/services/TauriBridge.ts`

Thin IPC wrapper around Tauri `invoke()` and `listen()`.

Commands:

| Function | Rust command | Purpose |
| --- | --- | --- |
| `connect(address)` | `connect` | Open MAVLink connection |
| `disconnect()` | `disconnect` | Stop current connection |
| `sendCommand(command)` | `send_command` | Send `arm`, `disarm`, or `rtl` |
| `listSerialPorts()` | `list_serial_ports` | Enumerate available serial ports |
| `setInspectorActive(active)` | `set_inspector_active` | Enable/disable backend Inspector event batching |

Events:

| Function | Event name | Payload |
| --- | --- | --- |
| `onConnStatus()` | `conn-status` | `{ status, connType }` |
| `onTelemetry()` | `telemetry` | `TelemetryData` |
| `onMavlinkMessages()` | `mavlink-messages` | `MavlinkMessageEvent[]` |
| `onBytesReceived()` | `bytes-received` | number |
| `onError()` | `conn-error` | string |
| `onLogMsg()` | `log-msg` | string |

### `src/store/useUavStore.ts`

Zustand state for the main UI:

- connection status
- connection type
- RX byte counter
- roll, pitch, yaw
- altitude
- battery
- flight mode
- armed state
- GPS satellite count

The store intentionally remains simple. MAVLink Inspector state is not stored here because the Inspector receives high-rate message batches and manages its own optimized local state.

### `src/components/HudView.tsx`

Artificial horizon / attitude HUD. It renders roll and pitch from the Zustand telemetry state.

The horizon center is calibrated so that when pitch is `0`, the sky/ground boundary appears in the middle of the HUD. Pitch translation is controlled by:

```ts
const PITCH_PX_PER_DEGREE = 2;
```

### `src/components/MavlinkInspector.tsx`

Real-time MAVLink message viewer. It is shown as a full-screen overlay inside the main Tauri window, not as a separate native window.

Responsibilities:

- Listen to `mavlink-messages` batches.
- Group messages by `messageId:systemId:componentId`.
- Sort groups alphabetically by message name, then system id, component id, and message id.
- Track count and approximate message rate.
- Show latest payload for the selected group.
- Support pause/resume.
- Support clearing captured messages.
- Support search by name, id, system id, or component id.
- Use fixed table columns to prevent column jitter while values update.
- Use a draggable vertical divider between message list and detail pane.
- Wrap long field values such as bitmasks in the detail pane.

Performance details:

```ts
const RATE_WINDOW_MS = 5000;
const MAX_TIMESTAMPS = 5000;
const RATE_DECAY_REFRESH_MS = 250;
```

The Inspector keeps hot data in refs (`rowsRef`, `totalRef`, etc.) and only pushes React state updates through a `requestAnimationFrame` loop. This avoids re-rendering once per received MAVLink frame.

## Backend Files

### `src-tauri/src/lib.rs`

Tauri application setup, command registration, and serial-port listing.

Registered commands:

| Command | Purpose |
| --- | --- |
| `connect` | Start a MAVLink connection |
| `disconnect` | Stop the current MAVLink connection |
| `send_command` | Send arm/disarm/RTL |
| `list_serial_ports` | Return available serial ports |
| `open_mavlink_inspector` | Legacy/simple command that marks Inspector active |
| `set_inspector_active` | Toggle backend Inspector batching |

Serial port labeling:

- USB ports show product or manufacturer when available.
- VID/PID are shown in readable hex.
- USB serial number is included when available.
- Bluetooth, PCI, and unknown serial ports get fallback labels.

### `src-tauri/src/telemetry.rs`

Shared serializable event payloads:

- `TelemetryData`
- `ConnStatus`
- `MavlinkMessageEvent`

These use camelCase serialization for frontend compatibility.

### `src-tauri/src/mavlink_service.rs`

Core MAVLink service. This file owns:

- Connection lifecycle.
- Background receive thread.
- MAVLink message parsing.
- Tauri event emission.
- Outgoing MAVLink command sending.
- Inspector event batching.
- Disconnect handling.

Important constants:

```rust
const INSPECTOR_BATCH_INTERVAL: Duration = Duration::from_millis(16);
const INSPECTOR_MAX_BATCH_SIZE: usize = 512;
const INSPECTOR_MAX_PAYLOAD_LEN: usize = 2048;
```

`MavLinkState` fields:

| Field | Role |
| --- | --- |
| `command_tx` | Channel for UI commands into receive thread |
| `telemetry` | Last telemetry snapshot |
| `running` | Atomic connection loop flag |
| `bytes_received` | Estimated RX byte counter |
| `conn_type` | `SERIAL`, `NETWORK`, or empty |
| `inspector_active` | Enables/disables high-rate Inspector event output |

Receive loop behavior:

- Commands are processed first so high-rate telemetry does not delay user actions.
- Up to 256 frames are drained per loop iteration to avoid lag during busy MAVLink streams.
- Parse errors are logged but do not stop the connection.
- Common non-fatal IO states (`WouldBlock`, `TimedOut`, `UnexpectedEof`) are treated as no-data conditions.
- Telemetry and bytes are emitted at roughly 30 Hz when changed.
- Inspector messages are emitted in batches at about 60 Hz while Inspector is active.
- If no MAVLink frame is received for 5 seconds, a log message is emitted.
- The loop sleeps 1 ms after receiving data and 5 ms when idle.

MAVLink receive support:

```rust
conn.set_allow_recv_any_version(true);
```

This allows the backend to receive both MAVLink v1 and MAVLink v2 frames.

## MAVLink Telemetry Mapping

| MAVLink message | UI field |
| --- | --- |
| `ATTITUDE` | roll, pitch, yaw in degrees |
| `GLOBAL_POSITION_INT` | relative altitude in meters |
| `SYS_STATUS` | battery remaining percent |
| `GPS_RAW_INT` | visible satellite count |
| `HEARTBEAT` | armed state and raw/custom flight mode string |

The app ignores other message types for the main telemetry UI, but the Inspector can still display them when active.

## MAVLink Commands

The UI currently sends these commands:

| UI action | Rust command | MAVLink output |
| --- | --- | --- |
| Arm | `arm` | `COMMAND_LONG / MAV_CMD_COMPONENT_ARM_DISARM`, `param1=1` |
| Disarm | `disarm` | `COMMAND_LONG / MAV_CMD_COMPONENT_ARM_DISARM`, `param1=0` |
| RTL | `rtl` | `COMMAND_LONG / MAV_CMD_NAV_RETURN_TO_LAUNCH` |

Commands are sent through an `mpsc` channel into the receive thread and then written through the active MAVLink connection.

## Connection Addresses

The backend accepts MAVLink address strings supported by the `mavlink` crate.

Common examples:

| Transport | Example |
| --- | --- |
| Windows serial | `serial:COM3:115200` |
| Linux USB CDC serial | `serial:/dev/ttyACM0:115200` |
| Linux USB serial adapter | `serial:/dev/ttyUSB0:57600` |
| TCP client | `tcpout:localhost:8080` |
| TCP server | `tcpin:0.0.0.0:14550` |
| UDP input | `udpin:0.0.0.0:14550` |

Notes for PX4 USB:

- PX4 direct USB usually appears as a USB CDC ACM device, for example `COMx` on Windows or `/dev/ttyACM0` on Linux.
- For direct PX4 USB, `115200` is a reasonable UI baud-rate choice. Many USB CDC implementations ignore the baud value internally, but the serial API still requires one.
- For telemetry radio or TELEM/UART ports, use the baud rate configured on the flight controller port.

## MAVLink Inspector Design

The Inspector is intentionally an overlay inside the main window. An earlier separate-window approach was avoided because it was unstable on Windows in this app: creating a second WebView could make the UI appear blank or unresponsive. The current design keeps a single WebView, which avoids multi-window event routing and WebView lifecycle issues.

The overlay still supports simultaneous use with the main app in the practical sense that it does not stop the backend connection or telemetry stream. Closing it returns to the main UI immediately. If true multi-window support is needed later, treat it as a separate feature with Windows-specific testing.

Backend behavior while Inspector is closed:

- `inspector_active` is false.
- The receive loop continues to parse telemetry.
- It does not format and emit every decoded message as Inspector data.

Backend behavior while Inspector is open:

- `inspector_active` is true.
- Each decoded MAVLink frame is converted to `MavlinkMessageEvent`.
- Payload text is generated with `format!("{:#?}", msg)`.
- Payload text is truncated at a valid UTF-8 boundary after 2048 bytes.
- Events are batched to reduce IPC overhead.

Frontend Inspector behavior:

- Message groups are sorted by name, not latest received time.
- Table columns use `table-fixed` and explicit column widths to avoid horizontal movement while counts/rates change.
- The right detail pane can be resized with the vertical divider.
- Long raw values and bitmasks wrap inside the pane.
- One payload field is rendered per row for readability.

## Development

Install dependencies:

```bash
npm install
```

Run frontend only:

```bash
npm run dev
```

Run full Tauri app:

```bash
npm run tauri dev
```

Run the TCP simulator:

```bash
python3 test/mock_drone_tcp.py
```

Then connect with the TCP/UDP button, which uses:

```text
tcpout:localhost:8080
```

Build frontend:

```bash
npm run build
```

Build desktop app for the current platform:

```bash
npm run tauri build
```

Lint:

```bash
npm run lint
```

Type check:

```bash
npm run typecheck
```

At the time of writing, `npm run typecheck` has known React-Leaflet type errors even though the Vite build succeeds.

## Test And Simulator Files

| File | Purpose |
| --- | --- |
| `test/mock_drone_tcp.py` | Current raw TCP MAVLink simulator |
| `test/mock_drone.py` | Deprecated WebSocket simulator |
| `test/test_websocket.py` | Older WebSocket test helper |

Use `mock_drone_tcp.py` for current development.

## Tauri Configuration

Important files:

| File | Purpose |
| --- | --- |
| `src-tauri/tauri.conf.json` | Tauri app, window, build, and bundle config |
| `src-tauri/capabilities/default.json` | IPC/event permissions |
| `src-tauri/Cargo.toml` | Rust dependencies and Tauri build config |
| `src-tauri/build.rs` | Tauri build script |

`tauri.conf.json` currently defines the main window as 1400 x 900 and uses:

- `beforeDevCommand`: `npm run dev`
- `beforeBuildCommand`: `npm run build`
- `devUrl`: `http://localhost:5173`

`src-tauri/capabilities/default.json` still includes a `mavlink-inspector` window entry from the older separate-window approach. The current Inspector is an in-window overlay, so that entry is harmless but stale.

## Git And Generated Files

- `src-tauri/target/` is ignored and should not be committed.
- `node_modules/` is ignored and should not be committed.
- `.spec-workflow/` is currently untracked local workflow data.
- Avoid committing generated build output.

## Working On This Codebase

When making changes, keep these boundaries:

- Put MAVLink transport/parsing/sending logic in Rust, not React.
- Keep frontend IPC access inside `TauriBridge.ts`.
- Keep main UI state in Zustand only when it is shared by the main screen.
- Keep high-rate Inspector data out of Zustand.
- Prefer batching and throttling for high-rate telemetry or Inspector updates.
- Keep serial connection selection as a two-step interaction: select settings, then connect.
- Test Windows behavior carefully before reintroducing a second native window.

Useful verification commands:

```bash
npm run build
npx eslint src/components/MavlinkInspector.tsx
cargo check --manifest-path src-tauri/Cargo.toml
```

`cargo check` may take time on a fresh machine because Rust dependencies need to build.
