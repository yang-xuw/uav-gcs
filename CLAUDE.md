# UAV GCS - Tauri Desktop Ground Control Station

This repository is a desktop UAV ground station built with Tauri v2. The frontend is a React/Vite UI, and the backend is Rust code that owns all MAVLink transport, parsing, command sending, serial I/O, and PX4 bootloader protocol.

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
- Real-time telemetry plotting overlay (uPlot) with multi-chart dashboard, field selection, pause/resume, Y-axis auto/fix mode, mouse drag pan, scroll-wheel zoom, resizable panels, and per-chart persistent data buffer.
- PX4 bootloader firmware flash with auto-detection, erase, program, and CRC verification.
- MAVLink v1 and v2 receive support via `set_allow_recv_any_version(true)`.

## Tech Stack

| Area | Technology |
| --- | --- |
| Desktop shell | Tauri v2 |
| Backend | Rust |
| Frontend | React 19, TypeScript, Vite 8 |
| Styling | Tailwind CSS 3 |
| State | Zustand 5 |
| Map | React-Leaflet 5 / Leaflet |
| Icons | Lucide React |
| Charting | uPlot (Canvas-based real-time charts) |
| MAVLink | Rust `mavlink` crate 0.18, `ardupilotmega` dialect |
| Serial | Rust `serialport` crate 4.9 |
| File dialog | `tauri-plugin-dialog` 2 |
| Packaging | Tauri CLI |

## Architecture

```
Flight controller / simulator
        |
        | serial:COM3:115200 / serial:/dev/ttyACM0:115200 / tcpout:localhost:8080
        v
Rust backend:
  src-tauri/src/mavlink_service.rs    (MAVLink telemetry + commands)
  src-tauri/src/bootloader.rs         (PX4 bootloader protocol)
        |
        | Tauri events: telemetry, conn-status, bytes-received, log-msg,
        |              mavlink-messages, mavlink-fields, flash-progress, bootloader-found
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

## Project Layout

```
uav-gcs/
├── src/
│   ├── App.tsx                          # Main UI shell, header, sidebar, map, overlays
│   ├── App.css
│   ├── index.css                        # Tailwind directives
│   ├── main.tsx                         # React entry point
│   ├── components/
│   │   ├── HudView.tsx                  # Artificial horizon HUD
│   │   ├── MavlinkInspector.tsx         # MAVLink message inspector overlay
│   │   ├── BootloaderDialog.tsx         # PX4 firmware flash overlay
│   │   └── TelemetryPlot.tsx            # Real-time telemetry charting overlay (uPlot)
│   ├── services/
│   │   └── TauriBridge.ts               # Tauri invoke/listen wrappers + shared types
│   └── store/
│       └── useUavStore.ts               # Zustand store (telemetry + connection status)
├── src-tauri/
│   ├── Cargo.toml
│   ├── tauri.conf.json
│   ├── capabilities/default.json
│   └── src/
│       ├── main.rs                      # Binary entry point
│       ├── lib.rs                       # Tauri commands + state registration
│       ├── mavlink_service.rs           # MAVLink connection, recv loop, commands
│       ├── telemetry.rs                 # Shared event payload structs
│       └── bootloader.rs                # PX4 bootloader protocol implementation
├── test/
│   └── mock_drone_tcp.py                # TCP MAVLink simulator (20 Hz)
├── package.json
├── vite.config.ts
├── tailwind.config.js
└── CLAUDE.md
```

## Frontend Files

### `src/App.tsx`

Main application shell. Layout: full-screen flex column with header, then horizontal split (sidebar + map).

**Header (left to right):**
- Logo: "WEB GCS v1.0" with Navigation icon
- Connection block: status dot + status text + RX KB; when DISCONNECTED shows USB picker dropdown (serial port list + port/baud inputs + Connect) and TCP/UDP button (`tcpout:localhost:8080`); when CONNECTED shows Disconnect button
- MAVLink button (Activity icon): opens MavlinkInspector overlay, calls `setInspectorActive(true)`
- Plot button (BarChart3 icon, emerald): opens TelemetryPlot overlay
- FLASH button (Upload icon, amber): opens BootloaderDialog overlay
- GPS SATS and Battery% indicators

**Left sidebar (w-80):**
- HudView component
- COMMAND panel: ARM/DISARM toggle (red when armed) + RTL button; flight mode display at bottom; hidden scrollbar via `[&::-webkit-scrollbar]:hidden`
- LOG panel: last 100 log messages, clearable; hidden scrollbar

**Right area:** Leaflet MapContainer centered on Chengdu (30.6586, 104.0648), zoom 15, with Gaode Street / Esri Satellite / Hybrid layers via LayersControl.

**Overlays (conditionally rendered):**
- Error toast: absolute top-center, z-[9999], auto-dismiss 5s
- MavlinkInspector: shown when `showInspector` is true
- TelemetryPlot: shown when `showPlot` is true
- BootloaderDialog: shown when `showBootloaderDialog` is true

Common baud rates: `['57600', '115200', '921600', '38400', '9600']`

### `src/services/TauriBridge.ts`

Thin IPC wrapper around Tauri `invoke()` and `listen()`.

**Types:** `ConnStatus`, `TelemetryData`, `MavlinkMessageEvent`, `MavlinkFieldFrame`, `SerialPortInfo`, `FlashProgress`, `BootloaderFound`

**Commands:**

| Function | Rust command | Purpose |
| --- | --- | --- |
| `connect(address)` | `connect` | Open MAVLink connection |
| `disconnect()` | `disconnect` | Stop current connection |
| `sendCommand(command)` | `send_command` | Send `arm`, `disarm`, or `rtl` |
| `listSerialPorts()` | `list_serial_ports` | Enumerate available serial ports |
| `setInspectorActive(active)` | `set_inspector_active` | Enable/disable backend Inspector batching |
| `setPlotActive(active)` | `set_plot_active` | Enable/disable backend field extraction for plotting |
| `startBootloaderDetection()` | `start_bootloader_detection` | Start background bootloader scan |
| `stopBootloaderDetection()` | `stop_bootloader_detection` | Stop bootloader scan |
| `flashBootloaderFirmware(port, path)` | `flash_bootloader_firmware` | Flash firmware to detected device |
| `cancelBootloaderFlash()` | `cancel_bootloader_flash` | Cancel in-progress flash |

**Events:**

| Function | Event name | Payload |
| --- | --- | --- |
| `onConnStatus()` | `conn-status` | `{ status, connType }` |
| `onTelemetry()` | `telemetry` | `TelemetryData` |
| `onMavlinkMessages()` | `mavlink-messages` | `MavlinkMessageEvent[]` |
| `onMavlinkFields()` | `mavlink-fields` | `MavlinkFieldFrame[]` |
| `onBytesReceived()` | `bytes-received` | number |
| `onError()` | `conn-error` | string |
| `onLogMsg()` | `log-msg` | string |
| `onFlashProgress()` | `flash-progress` | `{ stage, percent, message }` |
| `onBootloaderFound()` | `bootloader-found` | `{ port, blRev, boardId, boardRev, flashSize }` |

### `src/store/useUavStore.ts`

Zustand store with: `connStatus`, `connType`, `bytesReceived`, `telemetry` (roll, pitch, yaw, alt, battery, flightMode, isArmed, gpsCount).

Actions: `setConnectionStatus`, `setBytesReceived`, `updateTelemetry`, `toggleArmed`.

### `src/components/HudView.tsx`

Artificial horizon HUD. Reads `roll`, `pitch`, `alt` from Zustand. Circular view with rotating+translating ground plane. Pitch translation: `PITCH_PX_PER_DEGREE = 2`. Shows numeric PITCH, ROLL (degrees), ALT (m).

### `src/components/MavlinkInspector.tsx`

Real-time MAVLink message viewer overlay (z-[9999]). Uses `requestAnimationFrame` for UI updates.

Key constants: `RATE_WINDOW_MS = 5000`, `MAX_TIMESTAMPS = 5000`, `RATE_DECAY_REFRESH_MS = 250`.

Features: message list table (sorted by name→sys→comp→id) with columns Message/ID/Sys/Comp/Count/Hz/Last; search filter; pause/resume; clear; draggable vertical divider; payload detail pane with parsed key-value lines; close button (X).

### `src/components/BootloaderDialog.tsx`

PX4 firmware flash overlay (z-[9999]). Auto-detection on mount via `startBootloaderDetection()`.

Features: device info display (port, BL rev, board ID, flash size); firmware .bin file picker via `@tauri-apps/plugin-dialog`; Start Flash button (disabled until device+file ready); Cancel during flash; progress bar with indeterminate pulse animation during erase stage; "Flash Another" + "Close" buttons after completion; auto-scrolling log panel.

### `src/components/TelemetryPlot.tsx`

Real-time MAVLink telemetry charting overlay (z-[9999]). Full-screen, multi-chart dashboard with uPlot (Canvas).

**Architecture:**
- `TelemetryPlot` (overlay container): manages chart list, global time origin (`globalT0 = Date.now()` on mount), dispatches MAVLink field frames to each chart panel
- `PlotChartPanel` (per-chart): owns uPlot instance, persistent data buffer, zoom/pan state
- `AppendFn = (ts: number, allVals: Record<string, number>) => void` — receives ALL numeric fields of a MAVLink message, not just selected ones

**ChartConfig fields:** `id, messageType, selectedFields[], yAuto, height, paused, dragMode`

**Data flow:**
```
Backend extract_fields() → emit("mavlink-fields", MavlinkFieldFrame[])
  → TauriBridge.onMavlinkFields()
    → TelemetryPlot: build allVals record per frame, dispatch to matching charts
      → PlotChartPanel.appendData(): buffer all fields, extract selected fields for uPlot
```

**Field ordering:** Backend `serde_json` has `preserve_order` feature enabled, so `extract_fields()` iterates in MAVLink struct field declaration order. Frontend no longer sorts alphabetically.

**Persistent buffer (`dataBufferRef`):** stores `{ts: number, vals: Record<string, number>}[]` per chart. Survives field add/remove — when fields change, chart rebuilds from buffer with NaN for missing historical data. Default max 60000 points, editable in toolbar. Buffer continues recording during pause; on resume, replays full buffer into uPlot to avoid data gaps.

**X axis:** relative seconds from overlay open time (`(frameTs - globalT0) / 1000`). Shows plain numbers (0, 5, 10...), no AM/PM.

**Y axis modes:**
- Auto: `appendData()` computes min/max from all data with 10% padding, applies `setScale('y', ...)` on each frame
- Fix: user scroll-wheel zoom persists (no auto-scale override). Switching fields preserves Y range (saved/restored in effect cleanup before plot destroy). Toggling Fix→Auto recalculates from data; Auto→Fix keeps current Y range.

**Drag behavior (Pan/Zoom toggle):**
- Pan mode (Move icon): custom capture-phase `mousedown` handler bypasses uPlot select, calculates pixel→data deltas in real-time `mousemove`, updates scales continuously. Live mode restricts to Y-only; paused allows X+Y. Formula: `scale - (posToVal(end) - posToVal(start))` (paper-drag model).
- Zoom mode (ZoomIn icon): uPlot's native select rectangle → `hooks.setSelect` handler converts selection pixel bounds to data values, calls `setScale()` to zoom. Respects `cursor.drag.x`/`.y` (X disabled when live).

**Wheel zoom:** near X-axis → zoom X only, near Y-axis → zoom Y only, middle → zoom both. Wheel zoom sets `followingRef = false` to stop auto-scroll override.

**Toolbar layout (per-chart):**
- Left: message type select, field checkboxes (no borders, bg-slate-800 only on checked state)
- Right (transparent bg, `shrink-0` fixed positions): ↺ reset zoom → Pan/Zoom toggle → Auto/Fix toggle (`w-9 text-center`) → Pause/Play → buffer count (`tabular-nums`) → max input (`bg-slate-800`) → Clear (Trash2, hover red) → Remove (X)
- Active state highlights: Auto → `bg-cyan-900/60`, Paused → `bg-amber-900/60`
- Legend overlay: top-right, horizontal row, color stripe + field name, `pointer-events-none`

**Other behaviors:**
- Both axes `auto: false` in uPlot opts — all scale management is manual
- X auto-scroll enforces minimum 5s window: `Math.max(range, 5)`
- Resize handle at bottom of each panel (1.5px, `cursor-row-resize`), drag updates `config.height` + `plot.setSize()`
- Reset zoom (↺): fits viewport to all buffered data with 10% padding
- Clear buffer (Trash2): clears data but preserves current zoom

**Series colors:** `['#22d3ee', '#f59e0b', '#34d399', '#a78bfa', '#f472b6', '#60a5fa']`

## Backend Files

### `src-tauri/src/lib.rs`

Tauri app builder. Manages `MavLinkState` and `BootloaderState`. Registers `tauri-plugin-log` (debug) and `tauri-plugin-dialog`. Exposes commands: `connect`, `disconnect`, `send_command`, `list_serial_ports`, `set_inspector_active`, `set_plot_active`, `open_mavlink_inspector`, `start_bootloader_detection`, `stop_bootloader_detection`, `flash_bootloader_firmware`, `cancel_bootloader_flash`.

Serial port labeling: USB ports show product/manufacturer, VID/PID in hex, serial number. Bluetooth/PCI/Unknown get fallback labels.

### `src-tauri/src/telemetry.rs`

Shared serializable event payloads (all `#[serde(rename_all = "camelCase")]`):

- `TelemetryData`: roll, pitch, yaw, alt, battery, flightMode, isArmed, gpsCount
- `ConnStatus`: status ("DISCONNECTED"|"CONNECTING"|"CONNECTED"), connType
- `MavlinkMessageEvent`: sequence, timestampMs (u64), name, messageId, systemId, componentId, packetSequence, payload
- `MavlinkFieldFrame`: name (message type), timestampMs (u64), values (Vec<(String, f64)> — all numeric fields)

### `src-tauri/src/mavlink_service.rs`

Core MAVLink service.

**Constants:** `INSPECTOR_BATCH_INTERVAL = 16ms`, `INSPECTOR_MAX_BATCH_SIZE = 512`, `INSPECTOR_MAX_PAYLOAD_LEN = 2048`.

**`MavLinkState` fields:** `command_tx` (mpsc channel), `telemetry` (Arc<Mutex<>>), `running` (AtomicBool), `bytes_received`, `conn_type`, `inspector_active` (AtomicBool), `plot_active` (AtomicBool).

**Connection:** `connect()` spawns a background thread → `mavlink::connect::<MavMessage>(&address)` → `run_recv_loop()`.

**Recv loop:** Drains up to 256 frames per iteration via `conn.try_recv()`. Processes commands (ArmDisarm/Rtl/SetMode/Disconnect) first each cycle. Emits telemetry at ~30 Hz (33ms), bytes-received at same rate. Inspector messages batched every 16ms or 512 messages. When `plot_active`: calls `extract_fields()` on each message (via `serde_json::to_value()`) to get all numeric fields, batches into `MavlinkFieldFrame`, emits `mavlink-fields` at ~33ms cadence. Debug RX log at 1 Hz. Freezes 5s warning. Sleeps 1ms busy / 5ms idle.

**`extract_fields()`:** Uses `serde_json::to_value(msg)` for dynamic field extraction from ALL MAVLink message types. Extracts all JSON numbers as f64; flattens arrays into indexed fields (`fieldname_0`, `fieldname_1`...). Skips non-numeric values (strings, enums, bitmasks).

**MAVLink receive:** `conn.set_allow_recv_any_version(true)` accepts both v1 and v2.

**`ServiceCommand` enum:** `ArmDisarm(bool)`, `Rtl`, `SetMode(String)`, `Disconnect`.

**`format_payload()`:** Debug-formats messages, truncates at 2048 bytes.

### `src-tauri/src/bootloader.rs`

PX4/QGC bootloader protocol implementation.

**Protocol constants:** `PROTO_INSYNC`(0x12), `PROTO_OK`(0x10), `PROTO_EOC`(0x20), `PROTO_GET_SYNC`(0x21), `PROTO_GET_DEVICE`(0x22), `PROTO_CHIP_ERASE`(0x23), `PROTO_PROG_MULTI`(0x27), `PROTO_GET_CRC`(0x29), `PROTO_BOOT`(0x30). Max chunk: `PROG_MULTI_MAX = 64` bytes.

**CRC32:** Custom PX4 algorithm (polynomial 0xEDB88320, init state 0). Table cached via `OnceLock`. Functions: `px4_crc32_update()`, `px4_crc32_fill_ff()`.

**Structures:** `FlashProgress` (stage/percent/message), `BootloaderFound` (port/blRev/boardId/boardRev/flashSize), `BootloaderError` (Io/Protocol/CrcMismatch/Cancelled), `FlashFlags` (expectedBoardId).

**Detection loop (`detection_loop`):** Background thread, polls `find_candidate_ports()` every 50ms. For each candidate port: opens at 115200 baud, tries `PROTO_GET_SYNC` (4 retries, 250ms timeout). On success: reads device info, emits `bootloader-found`, exits.

**Flash flow (`flash_firmware`):** Open port → sync (8 retries) → read device info (bl_rev, board_id, board_rev, flash_size) → validate firmware size → chip erase (20s + 4s/MB over 2MB timeout) → program in 64-byte chunks (emit progress every 10%) → CRC verify → boot. Cancel flag checked between chunks.

**Port detection (`find_candidate_ports`):** Filters `serialport::available_ports()` for USB/ACM/PX4/Pixhawk/STM devices, excludes Bluetooth.

## MAVLink Telemetry Mapping

| MAVLink message | UI field |
| --- | --- |
| `ATTITUDE` | roll, pitch, yaw (degrees) |
| `GLOBAL_POSITION_INT` | relative altitude (meters) |
| `SYS_STATUS` | battery remaining percent |
| `GPS_RAW_INT` | visible satellite count |
| `HEARTBEAT` | armed state (MavModeFlag) and custom_mode debug string |

## MAVLink Commands

| UI action | Rust command | MAVLink output |
| --- | --- | --- |
| Arm | `arm` | `COMMAND_LONG / MAV_CMD_COMPONENT_ARM_DISARM`, param1=1 |
| Disarm | `disarm` | `COMMAND_LONG / MAV_CMD_COMPONENT_ARM_DISARM`, param1=0 |
| RTL | `rtl` | `COMMAND_LONG / MAV_CMD_NAV_RETURN_TO_LAUNCH` |

Commands sent through `mpsc` channel into recv thread, then written through active MAVLink connection.

## Connection Addresses

| Transport | Example |
| --- | --- |
| Windows serial | `serial:COM3:115200` |
| Linux USB CDC serial | `serial:/dev/ttyACM0:115200` |
| Linux USB serial adapter | `serial:/dev/ttyUSB0:57600` |
| TCP client | `tcpout:localhost:8080` |
| TCP server | `tcpin:0.0.0.0:14550` |
| UDP input | `udpin:0.0.0.0:14550` |

## Development

```bash
npm install
npm run dev              # Frontend only
npm run tauri dev        # Full Tauri app
npm run build            # Frontend build
npm run tauri build      # Desktop app build
npm run lint             # ESLint
npm run typecheck        # TypeScript type check
python3 test/mock_drone_tcp.py  # TCP MAVLink simulator (20 Hz)
```

Verification commands:
```bash
npm run build
npx eslint src/components/MavlinkInspector.tsx
cargo check --manifest-path src-tauri/Cargo.toml
```

## Tauri Configuration

| File | Purpose |
| --- | --- |
| `src-tauri/tauri.conf.json` | Main window 1400x900, devUrl `http://localhost:5173`, bundle config |
| `src-tauri/capabilities/default.json` | Permissions: core:default, core:event:default, dialog:default, dialog:allow-open |
| `src-tauri/Cargo.toml` | Rust deps (tauri 2.11, mavlink 0.18, serialport 4.9, tauri-plugin-dialog 2) |
| `package.json` | npm deps (@tauri-apps/api 2.11, @tauri-apps/plugin-dialog 2.7, react 19, zustand 5) |
