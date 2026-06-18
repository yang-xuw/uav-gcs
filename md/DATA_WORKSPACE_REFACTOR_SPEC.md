# Data Workspace Refactor Specification

Status: approved design draft for implementation  
Location: repository root  
Audience: engineers and coding agents implementing the refactor  
Scope: frontend + Tauri backend architecture, UI, data model, migration path, acceptance criteria

## 1. Purpose

This document defines the complete refactor plan for turning the current UAV GCS from a MAVLink-focused tool with separate overlay windows into a general-purpose data workspace that can:

- connect through serial, TCP, or UDP
- open offline log files as read-only sessions
- send and receive arbitrary data
- show raw traffic
- decode supported protocols
- plot decoded numeric values
- retrieve onboard SD-card logs over MAVLink and plot them after download
- retain MAVLink-specific flight tooling without making MAVLink the center of the entire application

This document is intended to be directly executable by any competent engineer or AI agent. If implementation decisions are not explicitly allowed here, they must be added to this document before proceeding.

## 2. Final Product Decision

The application will no longer treat plotting and inspection as MAVLink-only overlays.

The application will be reorganized around the concept of a session workspace:

- a session represents one connection + one parser/decoder choice
- every session always supports raw receive / raw send
- a parser may add decoded messages, numeric channels, protocol-specific commands, and protocol-specific panels
- plotting is a generic capability driven by numeric channels, not by MAVLink message names

The existing Bootloader dialog remains separate because it is a specialized maintenance workflow, not part of the general data workspace.

## 3. Current Problems

The current design has these structural problems:

1. MAVLink is both the transport target and the UI center.
2. Plotting is coupled to MAVLink field extraction.
3. The MAVLink inspector and plot are separate overlays rather than part of one session workflow.
4. The current transport API is expressed as MAVLink connection strings rather than explicit transport configuration.
5. The current state model is specialized for flight telemetry (`roll`, `pitch`, `gpsCount`, etc.) rather than generic decoded data.
6. Adding a custom protocol would currently require threading custom logic through unrelated MAVLink-specific code paths.

## 4. Goals

The refactor must satisfy all of the following goals.

### 4.1 Functional goals

- The user can create a serial, TCP client, or UDP session.
- The user can open an offline log file as a read-only session.
- The user can receive raw data and view it immediately even if no parser is selected.
- The user can send raw text, hex, or bytes through an active session.
- The user can attach a parser to a session.
- If a parser produces structured messages, the UI shows them in a decoded view.
- If a parser produces numeric channels, the UI can plot them without additional protocol-specific plot code.
- MAVLink remains fully supported, including:
  - decoded message inspection
  - plotting numeric fields
  - flight dashboard / HUD / map / arm-disarm / RTL
  - remote SD log listing
  - remote HLOG download
  - opening downloaded HLOG logs as plottable offline sessions
- Future custom protocols can be added locally and predictably.

### 4.2 Architecture goals

- Transport must be separate from protocol parsing.
- Protocol parsing must be separate from visualization.
- Plotting must be generic and keyed by channel path, not by MAVLink message type.
- Frontend state must be session-centric, not MAVLink-centric.
- The backend must expose generic session events rather than MAVLink-specific event streams as the primary API.

### 4.3 Migration goals

- The refactor must be done incrementally.
- Existing behavior must keep working during the migration until cutover.
- Bootloader behavior must remain unaffected.
- The final cutover must remove duplicated legacy MAVLink-only overlay logic.

## 5. Non-goals

The following are explicitly out of scope for the first implementation of this refactor:

- a no-code parser builder inside the UI
- runtime loading of external parser plugins from arbitrary files
- multi-window desktop layout
- persistent session definitions across app restarts
- recording and replay as a complete feature set
- TCP server mode
- protocol auto-detection

These can be added later, but this refactor must not depend on them.

## 6. Hard Rules

The implementation must follow these rules.

1. Do not create new full-screen overlays for raw traffic, decoded traffic, or plotting.
2. Do not keep plotting tied to MAVLink message names.
3. Do not parse protocol payload strings in the frontend to drive generic features.
4. Do not keep flight telemetry as the primary global store model.
5. Do not make custom protocol support require editing plot internals.
6. Do not remove MAVLink-specific capabilities; isolate them behind protocol-specific capabilities instead.

## 7. Target User Experience

## 7.1 Top-level app structure

The application will have one main shell and one active workspace area.

Required top-level sections:

- App header
- Session sidebar
- Active session workspace
- Bootloader dialog entry point

Bootloader remains a modal / overlay workflow.

## 7.2 Session sidebar

The left sidebar must show:

- a list of defined sessions
- the active session
- each session’s transport type
- each session’s parser
- each session’s connection state
- a button to create a new session
- a button to close or remove a session
- a button to open the Bootloader dialog

The sidebar may support multiple defined sessions.  
For first delivery, only one session is required to be connected at a time, but all APIs must be keyed by `sessionId` so that concurrent sessions can be added later without redesign.

## 7.3 Session creation flow

Creating a session must collect:

- session name
- transport kind
- transport parameters
- parser id
- parser-specific options, if any

Supported transport kinds in the first delivery:

- serial
- tcp-client
- udp
- file

Supported parser ids in the first delivery:

- `raw`
- `mavlink`
- `hlog`

The architecture must allow adding additional parser ids later.

`file` transport is primarily used for offline log viewing. In first delivery, the main user entry points for `file` are:

- open a local `.hlog` file
- open a just-downloaded MAVLink log as a new session

## 7.4 Session workspace layout

Each session workspace must include the following major areas:

1. Session toolbar
2. Raw console
3. Send panel
4. Decoded messages panel
5. Plot panel
6. Session log panel
7. Protocol-specific panel host

The exact arrangement may use tabs or panes, but all of these areas must exist within the main workspace rather than as separate overlay windows.

Recommended layout:

```text
┌────────────────────────────────────────────────────────────────────┐
│ Session toolbar                                                   │
├───────────────────────────────┬────────────────────────────────────┤
│ Left workspace                │ Right workspace                    │
│                               │                                    │
│ Tabs:                         │ Tabs:                              │
│ - Raw                         │ - Plot                             │
│ - Decoded                     │ - Protocol                         │
│ - Send                        │                                    │
│ - Logs                        │                                    │
└───────────────────────────────┴────────────────────────────────────┘
```

This layout is a recommendation, not a pixel-perfect requirement. The requirement is functional completeness and session-centric organization.

## 7.5 Raw console behavior

The raw console must:

- show RX and TX entries
- distinguish RX and TX visually
- show timestamps
- show message size
- show text preview
- show hex preview
- support pause/resume
- support clear
- support filter by direction
- auto-scroll while live unless the user disables it

The raw console is for transport-level visibility. It must work even with `raw` parser selected.

## 7.6 Send panel behavior

The send panel must always provide:

- text send
- hex send
- byte send path internally

Optional text send controls:

- encoding selector: UTF-8 only in first delivery
- line ending mode: none / LF / CRLF

The send panel may also show parser-provided templates or protocol commands.

For MAVLink sessions, MAVLink-specific actions such as ARM, DISARM, and RTL belong in the protocol-specific panel. They must not be the only send path.

## 7.7 Decoded messages panel behavior

The decoded messages panel generalizes the current MAVLink inspector.

It must show:

- message/topic/type name
- count
- rate
- last-seen time
- parser-specific metadata if available
- latest ordered field list for the selected message group

For MAVLink, this replaces the current overlay inspector behavior.

Decoded messages must be based on structured data emitted by the backend parser. The frontend must not have to re-parse debug strings.

## 7.8 Plot panel behavior

The plot panel generalizes the current Telemetry Plot.

It must:

- list all available numeric channels for the current session
- allow selecting one or more channels per chart
- support multiple charts
- preserve channel history while the panel is open
- support pause/resume
- support auto/fixed Y scale
- support wheel zoom and drag pan
- support clear buffer per session
- support resizing charts

Most importantly, chart selection must be based on `channelKey`, not on MAVLink message type.

Examples of valid channel keys:

- `mavlink.ATTITUDE.roll`
- `mavlink.GLOBAL_POSITION_INT.relative_alt`
- `custom.imu.ax`
- `custom.temperature.value`

## 7.9 Protocol-specific panel host

The workspace must include a protocol-specific panel host.

This panel host renders extra tools when a parser advertises them.

For MAVLink, the protocol-specific panel must contain:

- HUD
- map
- flight mode
- battery
- GPS
- arm/disarm
- RTL
- SD log browser
- SD log download progress
- "open downloaded log" action

For `raw` sessions, this panel may show an empty state.

## 7.10 MAVLink SD log browser behavior

The MAVLink protocol panel must include an SD log browser sub-panel.

The SD log browser must support:

- refresh log catalog from the flight controller
- show all discovered remote logs
- show log id and derived file name
- show size in bytes
- show download state
- download a selected log
- cancel an in-progress download
- save partial downloads when transfer cannot be completed
- open a completed or partial downloaded log as an HLOG file session

The log browser must not assume remote log ids are contiguous.

## 7.11 HLOG offline session behavior

When a local or downloaded `.hlog` file is opened, the application must create a read-only file session using parser id `hlog`.

An HLOG file session must:

- disable live transport send controls
- show decoded records
- expose numeric channels to the generic plot panel
- tolerate truncated files and still use the valid prefix
- clearly indicate whether the opened log is complete or partial

## 8. Domain Model

The following domain model is authoritative.

## 8.1 SessionConfig

```ts
type SessionConfig = {
  id: string
  name: string
  transport: TransportConfig
  parser: ParserConfig
  limits?: BufferLimits
}
```

## 8.1.1 BufferLimits

```ts
type BufferLimits = {
  rawFrames?: number
  decodedMessages?: number
  logs?: number
  numericSamplesPerChannel?: number
}
```

## 8.2 TransportConfig

```ts
type TransportConfig =
  | {
      kind: 'serial'
      port: string
      baudRate: number
    }
  | {
      kind: 'tcp-client'
      host: string
      port: number
    }
  | {
      kind: 'udp'
      localHost: string
      localPort: number
      remoteHost?: string
      remotePort?: number
    }
  | {
      kind: 'file'
      path: string
      readOnly: true
    }
```

## 8.3 ParserConfig

```ts
type ParserConfig =
  | {
      id: 'raw'
      options?: {
        textMode?: 'utf8' | 'hex'
      }
    }
  | {
      id: 'mavlink'
      options?: {
        dialect?: 'ardupilotmega'
        allowV1?: boolean
        allowV2?: boolean
      }
    }
  | {
      id: 'hlog'
      options?: {
        strictHeader?: boolean
      }
    }
  | {
      id: string
      options?: Record<string, unknown>
    }
```

## 8.4 SessionStatus

```ts
type SessionStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'loading'
  | 'ready'
  | 'disconnecting'
  | 'error'
```

## 8.5 RawFrameEvent

This is the normalized event for raw RX/TX visibility.

```ts
type RawFrameEvent = {
  sessionId: string
  frameId: string
  timestampMs: number
  direction: 'rx' | 'tx'
  sizeBytes: number
  textPreview: string | null
  hexPreview: string
  truncated: boolean
}
```

Note:

- The event payload is a preview object for UI rendering.
- Full raw byte retention is optional in first delivery.
- If the preview is truncated, `truncated` must be true.

## 8.6 DecodedMessage

```ts
type DecodedField =
  | { key: string; kind: 'number'; value: number; unit?: string }
  | { key: string; kind: 'string'; value: string }
  | { key: string; kind: 'boolean'; value: boolean }
  | { key: string; kind: 'array'; value: Array<number | string | boolean> }

type DecodedMessage = {
  sessionId: string
  messageKey: string
  messageName: string
  timestampMs: number
  fields: DecodedField[]
  meta?: Record<string, number | string | boolean | null>
}
```

Requirements:

- `fields` must preserve parser-declared field order.
- `messageKey` identifies a logical group for counting/rate calculation in the decoded panel.
- For MAVLink, `messageKey` must distinguish at least message id + sys id + comp id.

## 8.7 ChannelDescriptor

```ts
type ChannelDescriptor = {
  sessionId: string
  channelKey: string
  displayName: string
  unit?: string
  sourceMessageName?: string
  sourceFieldKey?: string
  tags?: string[]
}
```

## 8.8 ChannelSample

```ts
type ChannelSample = {
  sessionId: string
  timestampMs: number
  channelKey: string
  value: number
}
```

## 8.9 SessionLogEntry

```ts
type SessionLogEntry = {
  sessionId: string
  timestampMs: number
  level: 'debug' | 'info' | 'warn' | 'error'
  message: string
}
```

## 8.10 ParserCapabilities

```ts
type ParserCapabilities = {
  decodedView: boolean
  numericChannels: boolean
  protocolPanel: string | null
  txTemplates: boolean
}
```

`protocolPanel` examples:

- `null`
- `'mavlink-flight'`

## 8.11 ParserDescriptor

```ts
type ParserDescriptor = {
  id: string
  displayName: string
  capabilities: ParserCapabilities
  defaultOptions?: Record<string, unknown>
}
```

`list_parsers` must return a list of `ParserDescriptor`.

## 8.12 ProtocolCommandRequest

```ts
type ProtocolCommandRequest = {
  sessionId: string
  commandId: string
  payload?: Record<string, unknown>
}
```

Example MAVLink command ids:

- `mavlink.arm`
- `mavlink.disarm`
- `mavlink.rtl`
- `mavlink.log.request_list`
- `mavlink.log.download`
- `mavlink.log.cancel_download`

## 8.13 RemoteLogEntry

```ts
type RemoteLogEntry = {
  sessionId: string
  logId: number
  fileName: string
  sizeBytes: number
  numLogs: number
  lastLogNum: number
}
```

## 8.14 RemoteLogDownloadProgress

```ts
type RemoteLogDownloadProgress = {
  sessionId: string
  logId: number
  state: 'idle' | 'listing' | 'downloading' | 'retrying' | 'complete' | 'partial' | 'cancelled' | 'error'
  expectedSizeBytes: number
  receivedSizeBytes: number
  missingRanges: Array<{ start: number; end: number }>
  localPath?: string
  message?: string
}
```

## 9. Backend Architecture

## 9.1 Backend decomposition

The backend must be reorganized into four conceptual layers:

1. Session manager
2. Transport adapters
3. Protocol adapters
4. Tauri command/event bridge

Recommended target file layout:

```text
src-tauri/src/
  lib.rs
  bootloader.rs
  session/
    mod.rs
    manager.rs
    types.rs
  transport/
    mod.rs
    serial.rs
    tcp_client.rs
    udp.rs
    file.rs
  protocol/
    mod.rs
    raw.rs
    mavlink.rs
    hlog.rs
    registry.rs
```

This exact file layout is recommended. Minor renaming is acceptable only if responsibilities stay identical.

## 9.2 Session manager responsibilities

The session manager owns:

- session definitions
- active worker state
- transport open/close lifecycle
- parser selection
- event batching
- session-scoped log emission

The session manager must expose all runtime operations keyed by `sessionId`.

## 9.3 Transport adapter responsibilities

Transport adapters are responsible only for:

- opening the underlying transport
- reading bytes
- writing bytes
- reporting transport-level connection errors

Transport adapters must not know about MAVLink or any other protocol format.

## 9.4 Protocol adapter responsibilities

Protocol adapters are responsible for:

- consuming received bytes
- handling any protocol-specific framing internally
- emitting `DecodedMessage`
- emitting `ChannelDescriptor`
- emitting `ChannelSample`
- optionally exposing protocol-specific TX commands

Protocol adapters must not know about plotting or inspector UI details.

## 9.5 Protocol adapter interface

The backend must use a protocol adapter interface equivalent to the following:

```rust
pub trait ProtocolAdapter: Send {
    fn id(&self) -> &'static str;
    fn display_name(&self) -> &'static str;
    fn capabilities(&self) -> ParserCapabilities;

    fn on_connect(&mut self) -> Result<(), String> {
        Ok(())
    }

    fn on_rx(&mut self, bytes: &[u8], timestamp_ms: u64) -> ProtocolOutput;

    fn build_tx(&mut self, request: ProtocolTxRequest) -> Result<Vec<Vec<u8>>, String>;

    fn on_disconnect(&mut self) {}
}
```

Equivalent shapes are acceptable, but the responsibilities above are mandatory.

## 9.6 Protocol output contract

The protocol adapter output must be able to contain:

- zero or more decoded messages
- zero or more new channel descriptors
- zero or more numeric samples
- zero or more log entries

The backend event model must allow emitting batches of each type.

## 9.7 Event model

The backend must stop using MAVLink-specific events as the primary public interface.

New primary events:

- `session-status`
- `session-raw-frames`
- `session-decoded-messages`
- `session-channel-descriptors`
- `session-channel-samples`
- `session-logs`
- `session-remote-log-catalog`
- `session-remote-log-download-progress`

Optional compatibility events may exist temporarily during migration, but these eight are the authoritative final interface.

## 9.8 Commands

The backend must expose the following new primary commands:

- `list_serial_ports`
- `list_parsers`
- `create_session`
- `update_session`
- `remove_session`
- `connect_session`
- `disconnect_session`
- `send_session_text`
- `send_session_hex`
- `send_session_bytes`
- `send_session_protocol_command`
- `refresh_session_remote_logs`
- `download_session_remote_log`
- `cancel_session_remote_log_download`

Bootloader commands remain:

- `start_bootloader_detection`
- `stop_bootloader_detection`
- `flash_bootloader_firmware`
- `cancel_bootloader_flash`

Temporary compatibility commands may exist during migration, but the final UI must use the new session commands.

## 9.9 Buffering policy

The first delivery must use bounded ring buffers.

Default limits:

- raw frame previews: 2000 entries per session
- decoded messages: 5000 entries per session
- logs: 500 entries per session
- numeric samples: 60000 samples per channel

These values may be configurable in code, but the defaults above are the baseline.

## 9.10 Timestamp policy

All backend-generated event timestamps must use Unix epoch milliseconds.

Plot X-axis must use:

- `sessionRelativeSeconds = (sample.timestampMs - sessionStartedAtMs) / 1000`

The session start time is the timestamp recorded when the session first enters `connected`.

For file-based HLOG sessions:

- `sample.timestampMs` is the `time_ms` field from the HLOG record header
- `sessionStartedAtMs` is `0`

This is a required change from the current overlay-open-time X-axis behavior.

## 10. Frontend Architecture

## 10.1 Frontend decomposition

The frontend must be reorganized around a generic session store and session workspace components.

Recommended target layout:

```text
src/
  App.tsx
  components/
    session/
      SessionSidebar.tsx
      SessionWorkspace.tsx
      SessionToolbar.tsx
      RawConsolePanel.tsx
      SendPanel.tsx
      DecodedMessagesPanel.tsx
      PlotPanel.tsx
      PlotChartPanel.tsx
      SessionLogPanel.tsx
      ProtocolPanelHost.tsx
      mavlink/
        MavlinkFlightPanel.tsx
        MavlinkLogBrowserPanel.tsx
  services/
    SessionBridge.ts
  store/
    useSessionStore.ts
```

Minor naming changes are acceptable, but the responsibilities above are mandatory.

## 10.2 Global store

The primary frontend state must move to `useSessionStore`.

This store must contain:

- session definitions
- active session id
- session status
- parser capabilities
- raw frame buffers
- decoded message buffers
- channel descriptor registry
- channel sample buffers
- session logs

The existing `useUavStore.ts` must be removed or reduced to protocol-specific selectors after the refactor is complete.

## 10.3 Plot state model

The plot layer must no longer buffer by message type.

The plot layer must buffer by channel key:

```ts
Map<sessionId, Map<channelKey, Array<{ timestampMs: number; value: number }>>>
```

Charts are defined as a list of selected channel keys plus chart-local display options.

## 10.4 Decoded message state model

The decoded panel must maintain a grouped index by `messageKey`.

Each group tracks:

- latest message
- count
- recent timestamps for rate calculation
- last seen timestamp

This generalizes the current MAVLink inspector logic.

## 10.5 Session bridge

`TauriBridge.ts` must be replaced or wrapped by a generic `SessionBridge.ts` that exposes:

- session commands
- typed listeners for the six primary session events
- parser list retrieval

MAVLink-specific listener names must not remain the primary path after cutover.

## 10.6 Protocol-specific frontend panels

The frontend must support protocol-specific panels as plug-in renderers keyed by parser capability.

For first delivery, only one protocol-specific panel renderer is required:

- `mavlink-flight`

This panel reuses:

- `HudView`
- map
- command widgets

but it must read from generic session decoded/channel state rather than from a dedicated MAVLink-only global telemetry event.

## 11. How MAVLink Fits the New Design

MAVLink becomes one protocol adapter rather than the global architecture.

## 11.1 MAVLink parser responsibilities

The MAVLink adapter must:

- read MAVLink v1 and v2
- emit decoded message objects
- emit numeric channels for numeric fields
- expose protocol-specific commands for arm/disarm/RTL
- provide protocol capability `protocolPanel = 'mavlink-flight'`

## 11.2 MAVLink channel naming

MAVLink numeric channels must use:

`mavlink.<MESSAGE_NAME>.<FIELD_NAME>`

Examples:

- `mavlink.ATTITUDE.roll`
- `mavlink.ATTITUDE.pitch`
- `mavlink.SYS_STATUS.battery_remaining`

Flattened array fields must use indexed suffixes:

- `mavlink.RC_CHANNELS.chan_0`
- `mavlink.RC_CHANNELS.chan_1`

## 11.3 MAVLink decoded meta fields

For MAVLink, `DecodedMessage.meta` must include:

- `messageId`
- `systemId`
- `componentId`
- `packetSequence`

## 11.4 MAVLink flight panel data source

The MAVLink flight panel must derive its state from decoded/session data selectors.

Required displayed values:

- roll
- pitch
- yaw
- altitude
- battery
- GPS count
- armed state
- flight mode

These may be derived via frontend selectors over generic decoded data or generic channels. They must not require a dedicated `telemetry` event in the final architecture.

## 11.5 MAVLink SD log workflow

The MAVLink adapter must support remote SD log listing and download using standard MAVLink log messages.

Authoritative source for this workflow is the repository-root file:

- `hlog解析方式`

If that source and this specification diverge, this specification must be updated before implementation.

Required workflow:

1. The session must wait until it has observed a HEARTBEAT from the target before requesting logs.
2. The current hardware profile defaults are:
   - `system_id = 1`
   - `component_id = 254`
   - heartbeat rate about 1 Hz
3. These values must be treated as defaults, not as globally hard-coded constants. The implementation must allow configuration or runtime discovery.
4. To request the catalog, send `LOG_REQUEST_LIST` with:
   - `start = 0`
   - `end = 0xFFFF`
5. Catalog completion is determined by one of:
   - receiving `num_logs` distinct ids
   - no new `LOG_ENTRY` for 500-1000 ms after at least one entry
6. If the target reports `num_logs = 0` and `size = 0`, the catalog is empty.
7. Do not assume `id` values are contiguous.
8. To download a log, request `LOG_REQUEST_DATA` with:
   - `id = selected log id`
   - `ofs = 0`
   - `count = LOG_ENTRY.size`
9. Reassembly must be by `ofs`, not by receive order.
10. `LOG_DATA.count == 0` ends the current transfer or indicates invalid file/offset conditions.
11. The downloader must track missing ranges and retry them on timeout.
12. The downloader must send `LOG_REQUEST_END` when:
   - download completes
   - download is cancelled
   - the job is aborted after failure
13. If the transfer cannot be completed, the partial file must still be saved and may still be opened as an HLOG session.

## 11.6 HLOG parser requirements

The `hlog` parser consumes a local file session and parses the current `.hlog` binary format.

Authoritative source for the binary layout is the repository-root file:

- `hlog解析方式`

Required file format handling:

1. The file is little-endian.
2. File header is 32 bytes.
3. Required file header fields:
   - `magic = "HLOG"`
   - `version = 1`
   - `header_size = 32`
   - `record_header_size = 8`
4. Files smaller than 32 bytes are invalid.
5. Invalid magic is invalid.
6. Unsupported version is invalid.
7. Unsupported `header_size` or `record_header_size` is invalid.
8. Parsing begins at offset 32.
9. Each record has:
   - `type: uint16`
   - `length: uint16`
   - `time_ms: uint32`
10. Known record types in first delivery:
   - `type = 1`: schema record, ASCII string, trailing `\0` may be stripped
   - `type = 10`: `flight_sample`, `length` must be exactly 312
11. Unknown record types may be skipped if `length` stays in bounds.
12. If a record header is incomplete at EOF, stop parsing and keep all prior records.
13. If a record payload is incomplete at EOF, stop parsing and keep all prior records.
14. If `type = 10` and `length != 312`, treat the file as damaged from that point onward and stop parsing.
15. Do not discard the entire file because its tail is damaged.

Required decoded message names:

- `hlog.schema`
- `hlog.flight_sample`

Required channel naming:

- prefix all channels with `hlog.flight_sample.`
- use numeric suffixes for multi-value fields to avoid semantic assumptions not explicitly guaranteed by the format source

Examples:

- `hlog.flight_sample.desired_pos.0`
- `hlog.flight_sample.desired_pos.1`
- `hlog.flight_sample.state_euler.2`
- `hlog.flight_sample.motors.3`
- `hlog.flight_sample.rc_mode`

The parser must emit numeric channels for:

- all float values in `flight_sample`
- all scalar `uint8` values in `flight_sample`

The parser must preserve `time_ms` as the sample timestamp.

## 12. How Custom Protocols Fit the New Design

The architecture must make adding a custom protocol predictable.

To add a new protocol later, an implementer must only need to do the following:

1. Add a backend protocol adapter under `src-tauri/src/protocol/`
2. Register it in the protocol registry
3. Optionally add protocol-specific TX templates
4. Optionally add a protocol-specific frontend panel renderer

If the custom protocol emits `DecodedMessage` and `ChannelSample`, the generic decoded view and generic plot must work automatically without any additional plot or inspector code changes.

This is a mandatory design requirement.

## 13. Overlay Strategy

Final overlay policy:

- remove MAVLink inspector overlay
- remove Telemetry Plot overlay
- keep Bootloader overlay/dialog

Rationale:

- inspector and plot are now part of the normal data workflow
- bootloader is a specialized maintenance task and can remain isolated

## 14. Migration Plan

The migration must follow these phases in order.

## Phase 0: freeze the design

Deliverable:

- this specification file exists in repository root

No code restructuring is allowed before this file is accepted.

## Phase 1: backend generic session foundation

Detailed execution plan:

- [PHASE_1_BACKEND_EXECUTION_PLAN.md](./PHASE_1_BACKEND_EXECUTION_PLAN.md)

Tasks:

1. Add generic session types.
2. Add session manager.
3. Add transport abstraction for serial / tcp-client / udp and future file transport compatibility.
4. Add protocol registry with `raw` and `mavlink`, while keeping room for later `hlog`.
5. Add new session commands.
6. Add new generic session events.
7. Keep existing bootloader logic unchanged.
8. Keep old MAVLink-specific commands/events available temporarily.

Exit criteria:

- backend can create a session
- backend can connect a session
- backend can emit raw frame events
- backend can emit decoded/channel events for MAVLink
- the backend abstractions do not block later addition of file sessions and `hlog`

## Phase 2: frontend session shell

Detailed execution plan:

- [PHASE_2_FRONTEND_SESSION_SHELL_EXECUTION_PLAN.md](./PHASE_2_FRONTEND_SESSION_SHELL_EXECUTION_PLAN.md)

Tasks:

1. Add `useSessionStore`.
2. Add `SessionBridge.ts`.
3. Add sidebar with session list and create-session flow.
4. Add session toolbar.
5. Add active-session workspace container.
6. Continue to keep old overlay entry points temporarily if needed.

Exit criteria:

- user can create a session in the UI
- user can connect/disconnect it
- status and logs are shown in session-centric form

## Phase 3: raw console and send panel

Detailed execution plan:

- [PHASE_3_RAW_CONSOLE_SEND_PANEL_EXECUTION_PLAN.md](./PHASE_3_RAW_CONSOLE_SEND_PANEL_EXECUTION_PLAN.md)

Tasks:

1. Implement raw console panel.
2. Implement text/hex send panel.
3. Wire session raw RX/TX events into store.
4. Add pause / clear / filter behavior.

Exit criteria:

- raw sessions can send and receive without any parser
- raw traffic is visible in UI

## Phase 4: generic decoded panel

Detailed execution plan:

- [PHASE_4_DECODED_PANEL_EXECUTION_PLAN.md](./PHASE_4_DECODED_PANEL_EXECUTION_PLAN.md)

Tasks:

1. Replace MAVLink inspector overlay with generic decoded panel.
2. Port grouping, count, rate, and detail selection behavior.
3. Support parser metadata display.

Exit criteria:

- MAVLink decoded inspection works from the workspace
- no MAVLink overlay is needed for inspection

## Phase 5: generic plot panel

Detailed execution plan:

- [PHASE_5_GENERIC_PLOT_EXECUTION_PLAN.md](./PHASE_5_GENERIC_PLOT_EXECUTION_PLAN.md)

Tasks:

1. Refactor plot state from message type to channel key.
2. Reuse current chart interactions where possible.
3. Feed plot from `ChannelDescriptor` and `ChannelSample`.
4. Change X-axis to session-relative time.

Exit criteria:

- MAVLink plots work from generic channel data
- plot panel no longer depends on MAVLink field frames

## Phase 6: MAVLink protocol-specific panel

Detailed execution plan:

- [PHASE_6_MAVLINK_PROTOCOL_PANEL_EXECUTION_PLAN.md](./PHASE_6_MAVLINK_PROTOCOL_PANEL_EXECUTION_PLAN.md)

Tasks:

1. Extract current HUD / map / command controls into `MavlinkFlightPanel`.
2. Drive it from generic session data selectors.
3. Expose ARM / DISARM / RTL through protocol command path.

Exit criteria:

- MAVLink-specific flight tools work inside protocol panel host

## Phase 7: HLOG offline file-session support

Detailed execution plan:

- [PHASE_7_HLOG_FILE_SESSION_EXECUTION_PLAN.md](./PHASE_7_HLOG_FILE_SESSION_EXECUTION_PLAN.md)

Tasks:

1. Add `file` transport implementation for read-only sessions.
2. Add `hlog` parser.
3. Create UI flow to open local `.hlog` files as sessions.
4. Feed HLOG decoded records and numeric channels into generic decoded and plot panels.
5. Handle truncated/partial HLOG files according to the parser rules in this specification.

Exit criteria:

- a local `.hlog` file can be opened as a session
- decoded HLOG records are visible
- HLOG numeric channels can be plotted
- partial files still yield valid prefix data

## Phase 8: MAVLink SD log browser and download

Detailed execution plan:

- [PHASE_8_MAVLINK_SD_LOG_EXECUTION_PLAN.md](./PHASE_8_MAVLINK_SD_LOG_EXECUTION_PLAN.md)

Tasks:

1. Add MAVLink protocol-panel SD log browser UI.
2. Implement catalog refresh using `LOG_REQUEST_LIST` / `LOG_ENTRY`.
3. Implement log download using `LOG_REQUEST_DATA` / `LOG_DATA`.
4. Reassemble downloads by offset and retry missing ranges.
5. Save complete and partial downloads to disk.
6. Open downloaded logs as `file + hlog` sessions.
7. Support `LOG_REQUEST_END` on complete, cancel, and abort.

Exit criteria:

- remote logs can be listed from a MAVLink target
- a selected remote log can be downloaded
- complete downloads can be opened and plotted
- partial downloads can still be opened when their HLOG prefix is valid

## Phase 9: cutover and cleanup

Detailed execution plan:

- [PHASE_9_CUTOVER_CLEANUP_EXECUTION_PLAN.md](./PHASE_9_CUTOVER_CLEANUP_EXECUTION_PLAN.md)

Tasks:

1. Remove old `MavlinkInspector.tsx` overlay usage.
2. Remove old `TelemetryPlot.tsx` overlay usage.
3. Remove `useUavStore.ts` MAVLink-global dependency from main flow.
4. Remove old MAVLink-specific event listeners from App shell.
5. Keep bootloader intact.
6. Remove compatibility commands/events only after full feature parity is confirmed.

Exit criteria:

- the main product flow uses only the session architecture
- MAVLink remains fully functional
- raw and generic parser sessions work

## 15. Current File Mapping to Target Responsibilities

This section tells implementers what each current file becomes conceptually.

### Frontend

- `src/App.tsx`
  - from current GCS shell + overlay launcher
  - to app shell + session sidebar + active workspace host

- `src/components/MavlinkInspector.tsx`
  - replaced by generic `DecodedMessagesPanel.tsx`
  - may be deleted after Phase 9

- `src/components/TelemetryPlot.tsx`
  - replaced by generic `PlotPanel.tsx` and `PlotChartPanel.tsx`
  - may be partially reused internally, but public concept changes

- `src/components/HudView.tsx`
  - retained
  - becomes part of MAVLink protocol-specific panel

- `src/store/useUavStore.ts`
  - deprecated
  - flight-specific selectors move into session store or protocol selectors

- `src/services/TelemetryBuffer.ts`
  - deprecated
  - channel sample buffering moves into session store

- `src/services/TauriBridge.ts`
  - replaced or wrapped by generic session bridge

### Backend

- `src-tauri/src/mavlink_service.rs`
  - split into generic transport-independent MAVLink protocol adapter + command support

- `src-tauri/src/telemetry.rs`
  - replaced by generic session event types

- `src-tauri/src/lib.rs`
  - updated to register session manager and generic commands/events

- `src-tauri/src/bootloader.rs`
  - retained with minimal or no change

## 16. Compatibility Strategy During Migration

During Phases 1 through 6, compatibility wrappers are allowed.

Allowed temporary compatibility examples:

- old `connect(address)` calling `create_session + connect_session` behind the scenes
- old MAVLink-specific listeners being fed from new session events
- old plot overlay reading from translated channel events during a short transition window

Compatibility rules:

1. Compatibility wrappers must be clearly marked temporary.
2. New code must be written against the new session model, not the wrappers.
3. Wrappers must be removed in Phase 9.

## 17. Acceptance Criteria

The refactor is complete only when all of the following are true.

### 17.1 Raw session acceptance

- User can create a serial raw session.
- User can connect it.
- RX data appears in raw console.
- User can send text and hex.
- No parser is required for these basic functions.

### 17.2 MAVLink session acceptance

- User can create a MAVLink session.
- User can connect it over serial or TCP.
- Raw console shows traffic.
- Decoded panel shows MAVLink messages with count/rate/detail.
- Plot panel can plot MAVLink numeric channels.
- Protocol panel shows HUD/map/commands.
- ARM / DISARM / RTL still work.
- MAVLink protocol panel can list remote SD logs.
- MAVLink protocol panel can download a selected remote SD log.

### 17.3 HLOG session acceptance

- User can open a local `.hlog` file as a file session.
- User can open a downloaded `.hlog` file as a file session.
- Decoded panel shows HLOG records.
- Plot panel can plot HLOG numeric channels.
- Partial/truncated HLOG files still expose their valid prefix.

### 17.4 Generic architecture acceptance

- Plot panel works from channel keys, not message types.
- Decoded panel works from generic decoded messages, not MAVLink-specific payload strings.
- Bootloader still works.
- No inspector overlay is required.
- No plot overlay is required.

### 17.5 Extensibility acceptance

An implementer can add a custom protocol by:

1. adding one backend parser module
2. registering it
3. optionally adding one frontend protocol panel

without modifying generic plot internals or generic decoded panel internals

## 18. Manual Test Matrix

The following manual tests are mandatory.

### Transport tests

- serial connect / disconnect
- tcp-client connect / disconnect
- udp bind and receive
- file session open / close
- raw send text
- raw send hex

### MAVLink tests

- receive ATTITUDE and verify decoded panel updates
- receive numeric fields and verify channel list updates
- plot `mavlink.ATTITUDE.roll`
- plot multiple channels together
- arm / disarm / RTL commands still send successfully
- request remote log catalog and verify non-contiguous ids are handled
- download a remote `.hlog` and verify offset-based reassembly
- cancel a log download and verify `LOG_REQUEST_END` is sent

### HLOG tests

- open a valid `.hlog` file and verify schema + flight_sample parsing
- open a file with truncated tail and verify valid prefix is still usable
- open a file with invalid header and verify it is rejected
- plot `hlog.flight_sample.state_pos.0`
- plot multiple HLOG channels together

### Workspace tests

- create multiple session definitions
- switch active session in sidebar
- clear raw console
- clear decoded panel
- clear plot buffer
- pause and resume plot
- pause and resume raw console

### Regression tests

- bootloader detection still opens and runs
- firmware flash flow still launches
- no existing MAVLink functionality regresses after cutover

## 19. Performance and Safety Requirements

The refactor must preserve or improve current responsiveness.

Mandatory requirements:

- all UI lists use bounded buffers
- backend events are batched instead of per-byte or per-field event spam
- plot updates remain smooth under high-rate streams
- raw console previews must be truncated to avoid huge payload rendering
- decoder failure must not crash the app
- parser errors must be logged to session logs and connection may continue when possible

## 20. Deferred Enhancements After This Refactor

These should not block the initial refactor:

- save/load session definitions
- recording and replay
- parser auto-detection
- TCP server mode
- UI-defined parser schemas
- export plot data
- protocol plug-ins loaded dynamically

## 21. Implementation Checklist

An implementation is allowed to start only after each item is understood.

- [ ] Create generic session types and event names
- [ ] Implement transport abstraction
- [ ] Implement protocol registry
- [ ] Port MAVLink into protocol adapter form
- [ ] Add `raw` protocol adapter
- [ ] Add generic session commands
- [ ] Add generic session store
- [ ] Add workspace UI shell
- [ ] Add raw console
- [ ] Add send panel
- [ ] Add decoded panel
- [ ] Add generic plot panel
- [ ] Add MAVLink protocol panel
- [ ] Remove inspector overlay
- [ ] Remove plot overlay
- [ ] Remove legacy MAVLink-global state path
- [ ] Run full manual test matrix

## 22. Final Decision Summary

The correct refactor direction is:

- keep Bootloader separate
- replace MAVLink overlay + Plot overlay with one session workspace
- make raw RX/TX a first-class feature
- make decoding optional and parser-driven
- make plotting generic over numeric channels
- keep MAVLink as one supported protocol, not the architecture itself

This is the authoritative plan for the refactor.
