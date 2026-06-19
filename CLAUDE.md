# UAV GCS - Tauri Desktop Ground Control Station

This repository is a desktop UAV ground station built with Tauri v2. The frontend is a React/Vite UI, and the backend is Rust code that owns all MAVLink transport, parsing, command sending, serial I/O, and PX4 bootloader protocol.

The most important rule: the frontend renders state and sends user intent; the Rust backend talks to MAVLink.

## Current Status

Working features:

- Generic session architecture: create, edit, remove, connect, disconnect, send
- Live MAVLink sessions over serial, TCP client, and UDP
- MAVLink protocol panel (flight HUD, map, arm/disarm/RTL, status)
- Raw byte RX/TX console
- Generic decoded message viewer (grouped by messageKey, rates, payload)
- Generic real-time plot (uPlot): multi-chart, message/field selection, live follow, Auto/Fix Y scaling, pause, pan/zoom, nearest-sample cursor, configurable precision
- Local HLOG file open with complete/partial classification
- MAVLink remote SD-log browser: catalog refresh, offset-based download, retry, open-as-HLOG
- PX4 bootloader firmware flash with auto-detection and progress
- Serial-port discovery with readable USB details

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
Flight controller / simulator / HLOG file
        |
        | serial:/dev/ttyACM0:115200 / tcpout:localhost:8080 / file
        v
Rust backend:
  src-tauri/src/session/       (session management, worker threads)
  src-tauri/src/transport/     (serial, TCP, UDP, file transports)
  src-tauri/src/protocol/      (raw, mavlink, hlog adapters)
  src-tauri/src/bootloader.rs  (PX4 bootloader protocol)
        |
        | Tauri events: session-status, session-decoded-messages,
        |   session-channel-samples, session-remote-log-catalog, etc.
        v
Frontend bridge: src/services/SessionBridge.ts (primary), TauriBridge.ts (bootloader)
        |
        v
React UI: src/App.tsx, src/components/session/*
        |
        v
Zustand store: src/store/useSessionStore.ts
```

The frontend never opens serial ports, parses MAVLink binary frames, or computes CRCs. It calls Tauri commands and listens for typed events.

## Project Layout

```
uav-gcs/
├── src/
│   ├── App.tsx                             # Main shell: header, sidebar, workspace
│   ├── App.css
│   ├── index.css                           # Tailwind directives
│   ├── main.tsx                            # React entry point
│   ├── components/
│   │   ├── BootloaderDialog.tsx            # PX4 firmware flash dialog
│   │   └── session/
│   │       ├── SessionSidebar.tsx          # Session list, create/edit/remove, Open HLOG
│   │       ├── SessionWorkspace.tsx        # Tab container (raw/send/decoded/plot/protocol/logs)
│   │       ├── SessionToolbar.tsx          # Connect/Open/Close, status, completeness badge
│   │       ├── SessionCreateDialog.tsx     # Transport + parser config form
│   │       ├── SessionEmptyState.tsx       # Placeholder when no session is active
│   │       ├── RawConsolePanel.tsx         # Raw byte RX/TX console
│   │       ├── SendPanel.tsx               # Text/hex/binary send
│   │       ├── DecodedMessagesPanel.tsx    # Structured decoded message viewer
│   │       ├── DecodedMessageDetail.tsx    # Single decoded message detail view
│   │       ├── PlotPanel.tsx               # Multi-chart plot dashboard
│   │       ├── PlotChartPanel.tsx          # Single uPlot chart instance
│   │       ├── ProtocolPanelHost.tsx       # Routes to protocol-specific panel
│   │       ├── SessionLogPanel.tsx         # Session log viewer
│   │       ├── OpenHlogButton.tsx          # Native file dialog → HLOG file session
│   │       └── mavlink/
│   │           ├── MavlinkFlightPanel.tsx  # MAVLink protocol: HUD, map, commands, SD-log
│   │           ├── MavlinkLogBrowserPanel.tsx  # Remote SD-log catalog + download
│   │           └── useMavlinkSelectors.ts  # MAVLink-specific store selectors
│   ├── services/
│   │   ├── SessionBridge.ts               # Session IPC: commands + event listeners
│   │   ├── TauriBridge.ts                 # Bootloader IPC: commands + event listeners
│   │   └── useSessionEvents.ts            # Global session event subscription hook
│   └── store/
│       └── useSessionStore.ts              # Zustand: sessions, status, samples, decoded, logs
├── src-tauri/
│   ├── Cargo.toml
│   ├── tauri.conf.json
│   ├── capabilities/default.json
│   └── src/
│       ├── main.rs                         # Binary entry point
│       ├── lib.rs                          # Tauri commands + state registration
│       ├── session/
│       │   ├── manager.rs                  # Session create/connect worker/disconnect
│       │   └── types.rs                    # Shared types: SessionConfig, events, etc.
│       ├── transport/
│       │   ├── mod.rs                      # Transport trait + factory
│       │   ├── serial.rs                   # Serial port transport
│       │   ├── tcp_client.rs              # TCP client transport
│       │   ├── udp.rs                      # UDP transport
│       │   └── file.rs                     # Read-only file transport
│       ├── protocol/
│       │   ├── mod.rs                      # ProtocolAdapter trait + ProtocolOutput
│       │   ├── registry.rs                 # Parser registry (raw, mavlink, hlog)
│       │   ├── raw.rs                      # Raw byte protocol
│       │   ├── mavlink.rs                  # MAVLink protocol + remote-log state machine
│       │   └── hlog.rs                     # HLOG binary parser
│       └── bootloader.rs                   # PX4 bootloader protocol
├── test/
│   └── mock_drone_tcp.py                   # TCP MAVLink simulator (20 Hz)
├── package.json
├── vite.config.ts
├── tailwind.config.js
└── CLAUDE.md
```

## App Shell

### `src/App.tsx`

Single-mode workspace shell (no legacy toggle).

**Header:**
- Logo: "WEB GCS v2.0" with Layers icon
- FLASH button (Upload icon, amber): opens BootloaderDialog

**Main area:**
- Left: SessionSidebar (session list, create/edit/remove, Open HLOG)
- Right: SessionWorkspace (tabs for raw/send/decoded/plot/protocol/logs)

**Dialogs:**
- SessionCreateDialog: create or edit session config
- BootloaderDialog: PX4 firmware flash workflow

## Plot Panel

### Components and data flow

- `PlotPanel.tsx` builds message and field options from channel descriptors and the current session sample map. Field order follows descriptor/sample discovery order; fields are not alphabetically re-sorted.
- Each chart owns a `PlotChartConfig`: selected message and channels, height, pause state, drag mode, Y mode/range, and displayed decimal places.
- New charts default to a 240px height, live plotting, pan mode, Auto Y mode, and 3 decimal places.
- `PlotChartPanel.tsx` aligns selected channel samples by timestamp and renders them with a dedicated uPlot instance.
- Plot width follows the current container through `ResizeObserver`, including window maximize/fullscreen changes and chart-instance recreation.

### Live plotting and scales

- The pause button is the only control that stops data updates. While running, the X window always follows the latest sample.
- Live X zoom changes the visible time span but remains anchored to the latest sample. X panning is available only while paused, which prevents a live drag from fighting the follow window and flickering.
- Auto Y mode recalculates the Y range from visible, non-hidden series in the current X window. Interpolated values at the X-window edges are included in the range calculation.
- Switching from Auto to Fix captures the currently visible Y range. Fix mode permits independent Y pan, wheel zoom, and box zoom while data continues to arrive.
- Reset View restores the full paused X range or the default live-follow window, then recalculates Y from the visible curve data in both Auto and Fix modes.
- Adding or removing a field preserves the current chart view instead of resetting the axes.
- The Y-axis width is calculated from the longest rendered tick label. The in-chart legend follows the resulting axis width so large values are not clipped or covered.

### Cursor and number presentation

- Cursor overlays are shown only while the pointer is inside the plotting area.
- For each visible series, the cursor selects the real sample with the smallest horizontal distance to the vertical crosshair. Selection is disabled when the cursor X lies outside that series' first and last valid sample.
- A small filled marker is drawn at each selected sample's actual X/Y position. The tooltip time is the timestamp of the displayed marker closest to the crosshair, not the crosshair's interpolated time.
- The tooltip is aligned to the pointer height and placed 24px to its right. It mirrors to the left when its right edge would exceed the chart.
- Tooltip field names are not truncated. Entries wrap instead of being clipped when the combined content is wider than the available chart area.
- The per-chart `Dec` input controls displayed precision from 0 to 9 decimal places; the default is 3. Tooltip values and both axes use fixed-point decimal formatting and never switch to scientific notation.
- Tooltip value columns reserve a sign position and are sized from the current data, preventing positive/negative changes at the same magnitude from shifting adjacent elements.

## Session Architecture

### Backend contracts

**Transport types:** serial, tcp-client, udp, file (read-only)

**Parser types:** raw, mavlink, hlog

**Config validation:**
- file transport requires hlog parser (and vice versa)
- file transport must be read-only
- enforced in both `create_session` and `update_session`

**Session statuses:** idle → connecting/loading → connected/ready → disconnecting → idle (or error)

**File sessions:** use loading→ready (not connecting→connected), sessionStartedAtMs stays 0

### Protocol adapter trait

`ProtocolAdapter` provides:
- `on_connect()` — live session connected
- `on_rx(bytes, ts)` — feed received bytes, get decoded+channel output
- `build_tx(request)` — build TX frames for protocol commands
- `on_idle(ts)` — periodic timer tick (for MAVLink timeouts/retries)
- `on_input_closed()` — EOF finalization (for file sessions)
- `on_disconnect()` — session teardown
- `set_download_root(path)` — remote-log save directory

### `ProtocolOutput` structure

Contains: `decoded_messages`, `new_channels`, `channel_samples`, `logs`, `remote_log_catalog`, `remote_log_progress`, `pending_tx`

### Frontend bridge: `SessionBridge.ts`

Session commands: `createSession`, `updateSession`, `removeSession`, `connectSession`, `disconnectSession`, `sendSessionText/Hex/Bytes`, `sendSessionProtocolCommand`, `listParsers`

Session events: `session-status`, `session-raw-frames`, `session-decoded-messages`, `session-channel-descriptors`, `session-channel-samples`, `session-logs`, `session-remote-log-catalog`, `session-remote-log-download-progress`

Remote-log convenience: `refreshMavlinkRemoteLogs`, `downloadMavlinkRemoteLog`, `cancelMavlinkRemoteLogDownload`

### Frontend store: `useSessionStore.ts`

Session CRUD, runtime status, data buffers (raw frames, decoded groups, channel descriptors/samples, logs), workspace error, remote-log catalog and download progress.

### MAVLink protocol commands

Routed through `sendSessionProtocolCommand` → `build_tx`:
- `mavlink.arm`, `mavlink.disarm`, `mavlink.rtl`
- `mavlink.logs.refresh`, `mavlink.logs.download`, `mavlink.logs.cancel`

### MAVLink remote-log state machine

- HEARTBEAT gating: refresh/download disabled until target detected
- Catalog: `LOG_REQUEST_LIST` → collect `LOG_ENTRY` by id → completion on num_logs count, explicit empty, or 750ms timeout
- Download: `LOG_REQUEST_DATA` → ofs-based reassembly → missing-range retry (1s stall, 5 rounds) → `LOG_REQUEST_END` on terminal states
- Save: complete → `.hlog`, partial → `.partial.hlog` under `~/.local/share/uav-gcs/remote-logs/<sessionId>/`

### HLOG parser

Binary format: little-endian, 32-byte header, 8-byte record headers. Handles type=1 (schema) and type=10 (flight_sample, 312 bytes). Per-call record batching (400 max) prevents JSON event memory spikes. Classifies files as complete/partial/invalid on EOF.

## Bootloader (`TauriBridge.ts`)

Commands: `listSerialPorts`, `startBootloaderDetection`, `stopBootloaderDetection`, `flashBootloaderFirmware`, `cancelBootloaderFlash`

Events: `flash-progress`, `bootloader-found`

PX4/QGC protocol: sync, device info, chip erase, program in 64-byte chunks, CRC verify, boot.

## Development

```bash
npm install
npm run dev              # Frontend only
npm run tauri dev        # Full Tauri app
npm run build            # Frontend build
npm run tauri build      # Desktop app build
npm run typecheck        # TypeScript type check
cargo check --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml
python3 test/mock_drone_tcp.py  # TCP MAVLink simulator (20 Hz)
```

## Tauri Configuration

| File | Purpose |
| --- | --- |
| `src-tauri/tauri.conf.json` | Main window 1400x900, devUrl `http://localhost:5173`, bundle config |
| `src-tauri/capabilities/default.json` | Permissions: core:default, core:event:default, dialog:default, dialog:allow-open |
| `src-tauri/Cargo.toml` | Rust deps (tauri 2.11, mavlink 0.18, serialport 4.9, tauri-plugin-dialog 2) |
| `package.json` | npm deps (@tauri-apps/api 2.11, @tauri-apps/plugin-dialog 2.7, react 19, zustand 5) |
