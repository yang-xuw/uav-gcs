# UAV GCS Developer Reference

UAV GCS is a Tauri v2 desktop ground control station. React renders application
state and sends user intent; Rust owns transports, protocol parsing, file I/O,
MAVLink command generation, and the PX4 bootloader protocol.

## Engineering Rules

- Keep transport and binary protocol work in Rust.
- Keep React components focused on rendering and interaction.
- Use `SessionBridge.ts` for session IPC and `TauriBridge.ts` for bootloader IPC.
- Register every new Tauri command in `src-tauri/src/lib.rs`.
- Preserve existing session, parser, and store contracts when adding panels.
- Register session panels through `workspace/sessionPanelRegistry.ts`; keep tab
  metadata, availability, preloading, and component selection declarative.
- Do not edit `src/data/px4ParameterMetadata.generated.ts` manually.
- Do not thin ULG samples. The Plot panel must receive all retained ULG data.
- File sessions are read-only and are opened from the Logs workspace, not
  through Create Session.
- Keep global resources (Live, Logs, Tools) separate from session-level views.
- Workspace errors and active tabs are scoped by session; application errors
  belong to the app shell.
- Long-running task state must not depend on a panel remaining mounted. Keep
  task progress and acknowledgements in the session store or Rust worker.
- Dark and light themes share Tailwind semantic color mappings in `index.css`.

## Current Features

- Live sessions over serial, TCP client, TCP server, and UDP.
- Peer-aware TCP server and UDP sessions with source selection and targeted TX.
- Parsers: Raw, MAVLink, Line CSV, HLOG, and ULG.
- Unified `.ugs`, `.hlog`, and `.ulg` file opening from the sidebar.
- Persisted live connection profiles, restored disconnected at startup.
- Recent document shortcuts with path validation and stale-entry removal.
- `.ugs` session archive save/load, including raw history, decoded data,
  numeric samples, logs, peer state, remote-log state, and Plot UI state.
- Optional one-minute live-session recovery snapshots after an unexpected exit.
- Unified RX/TX I/O panel with complete Text/Hex data, pause, auto-scroll,
  buffer limits, and optional RX timeout line breaks.
- MAVLink Inspector with alphabetical message ordering and protocol statistics.
- MAVLink parameter download/edit UI with generated multi-version PX4 metadata.
- MAVLink SD-log catalog, resumable missing-range retries, local persistence,
  and reopening downloaded ULG/HLOG files.
- Multi-chart uPlot dashboard with cross-topic series, custom X fields, live
  follow, pause, pan/zoom, Auto/Fix Y ranges, cursor values, and persisted UI.
- Automatic PX4 Flight Overview charts for newly opened ULG files.
- PX4 bootloader firmware flashing.
- Lazy panel loading with idle-time preload.
- Live, Logs, and Tools resource workspaces with parser-capability-aware views.
- Session-scoped view tabs and error reporting.
- Session-scoped dynamic tabs and MAVLink parameter write acknowledgements.
- Repeat TX runs in the Rust session worker, survives panel/workspace/session
  navigation, and reports progress through the application-level event store.
- Embedded firmware and diagnostics panels under Tools; firmware progress stays
  active while navigating between workspaces.
- Application diagnostics are also available with `Ctrl+Alt+L`.
- Diagnostics support search, level filtering, pause, clipboard copy, and export.
- The session toolbar reports RX rate, staleness, and MAVLink packet loss.
- Settings includes runtime/build information and a copyable support summary.

## Stack

| Area | Technology |
| --- | --- |
| Desktop | Tauri 2.11 |
| Backend | Rust 2021 |
| Frontend | React 19, TypeScript 6, Vite 8 |
| Styling | Tailwind CSS 3 |
| State | Zustand 5 |
| Charts | uPlot 1.6 |
| Map | Leaflet / React-Leaflet |
| Icons | Lucide React |
| MAVLink | `mavlink` crate 0.18, `ardupilotmega` dialect |
| Serial | `serialport` crate 4.9 |
| Native dialogs | `tauri-plugin-dialog` 2 |

## Architecture

```text
Flight controller / simulator / local file
        |
        v
Rust transport
  serial | tcp_client | tcp_server | udp | file
        |
        v
Rust ProtocolAdapter
  raw | mavlink | line-csv | hlog | ulg
        |
        | Tauri commands and typed events
        v
src/services/SessionBridge.ts
        |
        v
src/store/useSessionStore.ts
        |
        v
React session panels
```

The frontend must not open sockets or serial ports, parse binary MAVLink/ULG
frames, or compute protocol checksums.

## Project Layout

```text
src/
├── App.tsx                         # UAV GCS shell and global dialogs
├── index.css                       # Tailwind and uPlot/scrollbar overrides
├── components/
│   ├── AppLogPanel.tsx              # Embedded application diagnostics
│   ├── SettingsDialog.tsx           # Preferences, recovery, and About info
│   ├── BootloaderDialog.tsx         # Persistent embedded firmware panel
│   ├── ToolsWorkspace.tsx          # Application-level utilities
│   ├── WorkspaceSidebar.tsx        # Live/Logs/Tools rail and resource list
│   └── session/
│       ├── OpenFileButton.tsx      # Opens .ugs/.hlog/.ulg from Logs
│       ├── SessionCreateDialog.tsx # Live transports and parser selection
│       ├── SessionToolbar.tsx      # Connect state and peer selector
│       ├── SessionWorkspace.tsx    # Session shell composition
│       ├── workspace/              # Panel registry, navigation, tabs, and host
│       ├── shared/                 # Shared toolbar, empty state, and split pane
│       ├── events/                 # Event panel state and log list
│       ├── messages/               # Shared decoded-message inspector building blocks
│       ├── IoPanel.tsx             # RX/TX workspace
│       ├── RawFrameList.tsx        # Virtualized complete raw-data display
│       ├── SendComposer.tsx
│       ├── DecodedMessagesPanel.tsx
│       ├── PlotPanel.tsx           # Plot dashboard and ULG overview preset
│       ├── PlotChartPanel.tsx      # One uPlot instance
│       ├── ProtocolPanelHost.tsx
│       ├── SessionLogPanel.tsx
│       └── mavlink/
│           ├── MavlinkDecodedPanel.tsx
│           ├── MavlinkFlightPanel.tsx
│           ├── flight/             # Read-only flight overview, map, and telemetry cards
│           ├── MavlinkParameterPanel.tsx
│           ├── MavlinkLogBrowserPanel.tsx
│           └── useMavlinkSelectors.ts
├── data/
│   ├── px4ParameterMetadata.ts
│   ├── px4ParameterMetadataTypes.ts
│   └── px4ParameterMetadata.generated.ts
├── services/
│   ├── SessionArchive.ts
│   ├── SessionBridge.ts
│   ├── connectionProfiles.ts        # Persisted live connection definitions
│   ├── openDocument.ts              # Validated shared document-open workflow
│   ├── useSessionRecovery.ts        # Optional periodic recovery snapshots
│   ├── TauriBridge.ts
│   └── useSessionEvents.ts
└── store/
    ├── useRecentDocumentsStore.ts
    ├── useRecoveryStore.ts
    ├── useSessionStore.ts
    └── useAppLogStore.ts

src-tauri/src/
├── lib.rs                           # Commands, plugins, managed state
├── bootloader.rs
├── session/
│   ├── manager.rs                   # Workers, batching, peer routing
│   └── types.rs
├── transport/
│   ├── serial.rs
│   ├── tcp_client.rs
│   ├── tcp_server.rs
│   ├── udp.rs
│   └── file.rs
└── protocol/
    ├── registry.rs
    ├── raw.rs
    ├── mavlink.rs
    ├── line_csv.rs
    ├── hlog.rs
    └── ulg.rs
```

## Session Model

### Transports

- `serial`: port and baud rate.
- `tcp-client`: connect to one remote endpoint.
- `tcp-server`: bind locally and track multiple clients.
- `udp`: bind locally, optionally configure a default remote, and track sources.
- `file`: internal read-only transport used by `Open`; it is not offered in
  Create Session.

### Parsers

- `raw`: I/O only.
- `mavlink`: decoded data, numeric channels, flight tools, parameters, SD logs.
- `line-csv`: newline-delimited `name: timestamp_ms, value...` records.
- `hlog`: HLOG format v2 files; legacy HLOG formats are intentionally unsupported.
- `ulg`: PX4 ULog files with complete retained samples.

File transport accepts only HLOG or ULG parsers and must be read-only.

### Status

Live sessions use:

```text
idle -> connecting -> connected -> disconnecting -> idle
```

File sessions use:

```text
loading -> ready
```

Errors move the session to `error`.

`connect_session` returns only after the worker has opened the transport and
initialized the parser. Startup is limited to five seconds. A worker remains
registered until disconnect cleanup completes, so reconnect attempts cannot
race a still-stopping worker. Runtime transport failures remain in `error`
until the user retries.

### Peer Routing

`TransportReadEvent` carries optional peer metadata. Decoded messages, channels,
samples, logs, parameter events, and remote-log events are scoped to that peer.
The toolbar peer selector filters the whole workspace.

## IPC and Events

Primary commands include session CRUD, connect/disconnect, byte/text/hex TX,
repeat TX, parser listing, protocol commands, and session archive save/load.

Primary events:

- `session-status`
- `session-raw-frames`
- `session-decoded-messages`
- `session-channel-descriptors`
- `session-channel-samples`
- `session-logs`
- `session-peers`
- `session-mavlink-params`
- `session-remote-log-catalog`
- `session-remote-log-download-progress`

`useSessionEvents.ts` batches high-volume frontend updates. Rust also batches raw
frames and numeric samples before emitting them.

## I/O Panel

- RX and TX use independent Text/Hex modes, pause state, and auto-scroll.
- Text mode shows only text. Hex mode shows only hexadecimal data.
- Rust sends complete raw-frame representations; it no longer truncates preview
  data.
- Text rows honor received newlines and wrap to the current panel width.
- Optional RX timeout line breaking starts the next logical line when the gap
  between receive chunks reaches the configured threshold.
- Raw-frame limit: default 10,000, range 100 to 100,000.
- Horizontal scrollbar wheel handling must not scroll the vertical list.

## Decoded and MAVLink Tools

- Generic and MAVLink message lists sort alphabetically by message name.
- MAVLink Inspector shows message rate, source, fields, and aggregate packet
  loss/sequence statistics.
- Parameter UI treats the live vehicle list as authoritative. Generated PX4
  metadata adds groups, descriptions, units, ranges, and enum options.
- Regenerate metadata with:

```bash
npm run metadata:px4
```

See `tools/px4-parameter-metadata.md` for source-version details.

## Plot Panel

Each `PlotChartConfig` stores title, selected message used by the field browser,
cross-message channel keys, optional labels, X channel, height, pause state,
drag/Y modes, hidden series, precision, and view state.

Important behavior:

- Changing the message selector does not remove fields selected from earlier
  messages.
- Read-only sessions start paused and show the complete source range.
- Running plots follow the latest X value, including after wheel zoom.
- X panning is available while paused.
- Auto Y follows visible non-hidden data; Fix Y supports manual pan/zoom.
- ULG data is not thinned. The default per-channel limit is 5,000,000.
- Active HLOG file sessions use indexed, disk-backed time plots. The parser
  keeps a sparse file-offset index plus an in-memory multi-resolution Min/Max
  pyramid instead of expanding every source sample into frontend state.
- HLOG time plots query roughly four points per horizontal pixel. Views with
  up to 50,000 visible samples per series reopen the source file and return
  every raw sample with its original microsecond timestamp. Larger views use
  bounded Min/Max summaries that preserve spikes and automatically reveal the
  complete raw detail as the user zooms in.
- The original HLOG path must remain readable while its session is open.
  Custom-X HLOG plots continue to use retained preview samples because an
  arbitrary non-monotonic X field cannot use the time-offset index.
- The custom message menu uses themed scrollbars; native `<select>` is avoided
  for long message lists.

### ULG Flight Overview

When a completed `.ulg` or `.partial.ulg` file has no existing charts, the Plot
panel applies one two-column preset after sample batches settle:

1. XY Flight Path
2. Altitude actual/setpoint
3. Velocity actual/setpoint
4. Roll/Pitch/Yaw actual/setpoint
5. Angular Rate actual/setpoint
6. Motor Outputs
7. Servo Outputs
8. Manual Control Setpoint, including every available AUX field
9. Battery Voltage
10. GPS Accuracy
11. Vibration, when available

Missing topics are skipped. The ULG parser adds only the canonical derived
channels needed by this preset: Euler attitude in degrees, angular rates in
degrees/second, and positive-up altitude.

The preset is applied once and never overwrites user-created or archived Plot
state.

## File and Archive Handling

The sidebar `Open` action detects:

- `.ugs`: restore a session archive directly into Zustand.
- `.hlog`: create a read-only HLOG file session.
- `.ulg`: create a read-only ULG file session.

The application creates these document directories:

```text
Documents/uav-gcs/session/
Documents/uav-gcs/hlog/
Documents/uav-gcs/ulg/
```

Session archives default to `session/*.ugs`. PX4 MAVLink log downloads are saved
directly under `ulg/` without session/client subdirectories. Completed local
paths are retained on the matching SD-log catalog entry so each downloaded log
keeps its `Open` action.

Recovery snapshots are stored under `session/recovery/`. They are disabled by
default, contain data only (never automatic reconnection), and are offered from
the Logs sidebar after an unclean shutdown.

## MAVLink Remote Logs

- Catalog: `LOG_REQUEST_LIST` and `LOG_ENTRY`.
- Download: offset-based `LOG_REQUEST_DATA` reassembly.
- Progress events are throttled; stalled downloads request several missing
  ranges per retry round.
- Terminal states send `LOG_REQUEST_END`.
- Downloaded payloads are identified by file magic after transfer: `HLOG`
  becomes `.hlog` and `ULog` becomes `.ulg`; incomplete usable prefixes use
  the corresponding `.partial.hlog` or `.partial.ulg` suffix.
- Opening Vehicle Logs automatically requests the current catalog. Completed
  HLOG/ULG rows expose an `Open` action that creates a read-only file session.
- Download payload messages are not added to Decoded history.

## PX4 Bootloader

Bootloader commands and events are in `TauriBridge.ts`. Rust implements sync,
device information, erase, 64-byte programming, CRC verification, cancellation,
and reboot.

## UI Conventions

- The shell supports persisted dark and light themes. Dark remains the default.
- Theme state and initialization live in `src/services/theme.ts`; initialize it
  before React mounts to avoid a theme flash.
- Tailwind color families are backed by CSS variables from `src/index.css`.
  Keep component colors on the mapped Tailwind palettes instead of adding
  fixed hexadecimal surface or text colors.
- Base surfaces use `slate-950`, `slate-900`, and `slate-800`; the light theme
  remaps those semantic levels without changing component class names.
- Status accents use cyan, emerald, amber, and red.
- Canvas-based views must read their colors from theme variables and refresh
  when `uav-gcs-theme-change` fires. uPlot follows this convention.
- The main window is undecorated. The existing application header is the custom
  title bar: keep non-interactive space draggable with
  `data-tauri-drag-region`, and keep interactive controls outside drag targets.
- Title-bar controls use Tauri window APIs for minimize, maximize/restore, and
  close. Keep their matching `core:window` permissions in the default
  capability.
- Base panel toolbars are 36px high.
- Use Lucide icons for familiar actions.
- Use custom dropdowns when a native control cannot provide themed scrollbars.
- Preserve horizontal wheel behavior for toolbar and field strips.

## Development

```bash
npm install
npm run dev
npm run tauri dev
npm run typecheck
npm run test:run
npm run build
cargo test --manifest-path src-tauri/Cargo.toml
npm run tauri build
```

Useful simulators:

```bash
python3 test/mock_drone_tcp.py
python3 test/mock_line_csv_tcp.py
```

TCP/UDP tests bind loopback ports and may require running outside a restricted
sandbox.

## Tauri Configuration

- Product/window title: `UAV GCS`.
- Default window: 1400 x 900.
- Native decorations are disabled; `AppTitleBar.tsx` owns the custom title bar.
- Dev URL: `http://localhost:5173`.
- Capabilities live in `src-tauri/capabilities/default.json`.
- App startup creates document storage directories. React schedules idle panel
  preloading after a session becomes active.
