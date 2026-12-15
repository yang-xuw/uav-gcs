# UAV GCS Developer Reference

UAV GCS is a Tauri v2 desktop ground control station. React renders application
state and sends user intent; Rust owns transports, protocol parsing, file I/O,
MAVLink command generation, and the PX4 bootloader protocol.

## Engineering Rules

Follow [CONTRIBUTING.md](CONTRIBUTING.md), the shared coding standard for developers
and AI agents. It defines module boundaries, readability, state ownership, data
integrity, test placement and validation expectations.

This file records feature-specific behavior and implementation references. Keep
general coding rules in CONTRIBUTING.md and update the relevant sections below
when behavior changes. The agent entry point is [AGENTS.md](AGENTS.md).

## Current Features

- Live sessions over serial, TCP client, TCP server, and UDP.
- Peer-aware TCP server and UDP sessions with source selection and targeted TX.
- Parsers: Raw, MAVLink, Line CSV, HLG, HLOG, and ULG.
- Unified `.ugs`, `.hlg`, `.hlog`, and `.ulg` file opening from the sidebar.
- Persisted live connection profiles, restored disconnected at startup.
- Recent document shortcuts with path validation and stale-entry removal.
- `.ugs` session archive save/load, including raw history, decoded data,
  numeric samples, logs, peer state, remote-log state, and Plot UI state.
- Optional one-minute live-session recovery snapshots after an unexpected exit.
- Unified RX/TX I/O panel with complete Text/Hex data, pause, auto-scroll,
  buffer limits, and optional RX timeout line breaks.
- MAVLink Inspector with alphabetical message ordering and protocol statistics.
- Shared ULG/HLOG/HLG Messages view with actual counts, field details, a source-time
  slider and record stepping; original fields are read from disk on demand.
- Shared MAVLink parameter browser/editor for PX4 standard parameters and the
  Flying Hammer extension, with nested name groups and device/PX4 metadata.
- Flying Hammer actuator configuration with arbitrary FLU geometry, ordered
  per-motor servo chains, local kinematic preview and board-specific output maps.
- MAVLink SD-log catalog, resumable missing-range retries, local persistence,
  and reopening downloaded ULG/HLOG files.
- Multi-chart uPlot dashboard with WebGL 2 curves and Canvas fallback, cross-topic series, custom X fields, live
  follow, pause, pan/zoom, Auto/Fix Y ranges, cursor values, and persisted UI.
- Automatic PX4 Flight Overview charts for newly opened ULG files.
- Per-chart 3D position/attitude mode: local XYZ, Euler or Hamilton quaternions,
  independent references, log playback/scrubbing, live follow and persisted camera.
  The default quadrotor sketch stays 0.2 × 0.2 metres in either attitude mode;
  the position-only marker stays a fixed screen size. Grid cells are always 1 × 1 metre,
  drawn procedurally so large trajectory spans do not allocate additional grid geometry.
- Parallel Tools entries for PX4 bootloader `.bin` flashing and FWUP v1 USB CDC `.pkg` updates.
  CDC updates validate package CRC32/SHA-256 and device policy, preserve all payload bytes,
  retry identical requests with their sequence, and resume via GET_INFO/BEGIN on the same device.
  Tracked updates capture the running USB serial port before reset. Windows uses the USB
  device's location paths to link a re-enumerated COM port to that connection.
  Only END SUCCESS confirms commit; missing REBOOT acknowledgement does not invalidate it.
  `cdc_firmware/` owns wire framing, packages, transfer and worker state. Its revisioned status
  survives view navigation. Never scan continuously after completion; PX4 and CDC tasks are mutually exclusive.
  Both panels share `components/firmware/` progress, log and stage presentation. Native workers own
  task-scoped logs: stage changes, device identity, transfer summaries and warnings only; probe and wire
  detail is emitted at debug level to application diagnostics. `percent` is the share of image bytes the
  device acknowledged (PX4 programming, CDC DATA). Waits without byte progress show elapsed time, and a
  transfer without a new acknowledgement for 2 s says the device may be erasing or writing flash; never
  synthesize progress. Both tools scan while visible and idle, probing every candidate serial port
  (`serial_probe.rs`: USB/ACM ports, newly enumerated first, exponential backoff), and retain the
  handshaken bootloader for the next task. CDC never identifies its bootloader by USB VID/PID:
  automatic mode probes every port; tracking probes every port newly enumerated on the source's USB
  connection; only GET_INFO confirms the bootloader. A fixed port must match exactly one port. CDC discovery GET_INFO
  frames choose a sequence so no byte equals PX4 EOC (0x20). Scanning pauses after a task until the
  operator chooses Scan again; starting either tool's scan or task stops the other tool's scan.
- Lazy panel loading with idle-time preload.
- Settings, connection dialogs and tool modules load on first use. Keep map code
  and Leaflet CSS behind the Overview import; manual vendor chunks must not pull
  their shared React dependencies into the startup path. Initial document directory
  preparation runs in a blocking worker, outside the native setup callback.
- Live, Logs, and Tools resource workspaces with parser-capability-aware views.
- Session-scoped view tabs and error reporting.
- Session-scoped dynamic tabs and MAVLink parameter write acknowledgements.
- Repeat TX runs in the Rust session worker, survives panel/workspace/session
  navigation, and reports progress through the application-level event store.
- Embedded firmware and diagnostics panels under Tools; firmware progress stays
  active while navigating between workspaces.
- Tools → LAN Transfer is a conversation view between UAV GCS computers: text
  messages, files and directory trees over HTTP, mDNS discovery or add-by-address,
  per-contact auto-receive, persistent history, and temporary browser downloads.
- Application diagnostics are also available with `Ctrl+Alt+L`.
- Diagnostics support search, level filtering, pause, clipboard copy, and export.
- The session toolbar reports RX rate, staleness, and MAVLink packet loss.
- Settings includes runtime/build information and a copyable support summary.
- Settings → AI access manages the automatically started loopback MCP server.
  Revocable client grants persist across restarts and contain token hashes and
  tool scopes. There is no folder authorization: file tools take any absolute
  path, which Rust `automation/paths.rs` canonicalizes and checks for its access.
  New credentials start with all seven scopes; grants holding every earlier scope
  gain later scopes once through `scope_revision`. Owners in the desktop app, and
  clients with the `access` scope through native `access_*` tools, create, edit
  and revoke credentials and decide permission requests. Editing a grant keeps
  its bearer token. Device writes, Terminal and Console input (including repeats
  until stopped), PX4 NSH commands, continuous Hammer actuator tests and firmware
  maintenance proceed directly after validation, with no operator draft or review.
  The catalog has no tool-count limit; each tool declares an effect that becomes
  its MCP annotations. `md/mcp-guide.md` is compiled into the server: its text
  before the first `##` heading is the MCP `instructions` (keep it under 2 KB) and
  the native `guide` tool returns the whole file. Update it with tool changes; a
  test rejects tool names it mentions that no longer exist. `lan_*` tools reuse
  `services/lanTransfer`. Link health,
  cache management, source log reloads and plot playback reuse their desktop
  application services. See the [automation architecture](md/architecture.md#ai-接入).

## Stack

| Area | Technology |
| --- | --- |
| Desktop | Tauri 2.11 |
| Backend | Rust 2021 |
| Frontend | React 19, TypeScript 6, Vite 8 |
| Styling | Tailwind CSS 3 |
| State | Zustand 5 |
| Charts | uPlot 1.6 + WebGL 2 curves; Three.js 0.186 for 3D |
| Map | Leaflet / React-Leaflet |
| Icons | Lucide React |
| MAVLink | `mavlink` crate 0.18, `ardupilotmega` + XML-generated Hammer dialect |
| Serial | `serialport` crate 4.9 |
| Native dialogs | `tauri-plugin-dialog` 2 |

## Architecture and Reading Guide

See [README.md](README.md) for development commands and code entry points,
[md/architecture.md](md/architecture.md) for data flow and ownership, and
[md/adding-protocol.md](md/adding-protocol.md) for the extension workflow.

- `session/manager.rs` registers definitions and workers. `session/worker/`
  owns live I/O, peer routing, repeat TX, and file lifecycles.
- `session/file_source.rs` drains bounded parser batches and checks cancellation.
- `session/events.rs` is the single protocol-output-to-IPC boundary; `sample_frame.rs`
  encodes numeric samples for it.
  `session/delivery.rs` bounds pending events and parser allocations; telemetry
  credits return only after frontend application. Disconnect wakes blocked producers.
- `protocol/registry.rs` declares construction, source kind, extensions, and capabilities.
- `protocol/mavlink/` separates framing, parameters, catalog, download, deletion,
  idle scheduling, and local files. The adapter owns their separate state structs.
  `parameters/client.rs` coordinates automatic protocol selection and standard
  missing-index retries. `hammer/` handles private transactions, metadata paging
  and whole typed values. `build.rs` generates its codec from
  `md/param_mavlink/development.xml`; do not duplicate field layouts or CRC extras.
  `hammer/actuator_test.rs` sends XML-generated 200010 targets at 20 Hz and handles
  200011 ACKs; see `md/actuator-test-protocol.md`. Existing protocol-command IPC
  starts, updates or stops the native sender. A 500 ms UI-update deadline prevents
  indefinite resending after the view disappears; ACK rejection, a 1 s ACK gap or
  an armed or stale heartbeat stops sending. Stop uses timeout_ms=0. No extra
  wire handshake or session fields. `tools/generate-actuator-test-vectors.py`
  regenerates independent Python/C wire fixtures; normal Rust tests require no Python.
  `hammer/bulk.rs` prefers INFO/METADATA/SNAPSHOT/VALUES, falling back to legacy
  LIST/READ for unsupported or unanswered INFO. `metadata.rs` validates gzip,
  SHA-256, types and contiguous snapshot offsets; `metadata_cache.rs` stores only
  static JSON under the app cache directory, keyed by format version and hash.
  The cache is optional: an unwritable directory does not prevent downloads.
- `src/models/` holds IPC and plot contracts without React/Tauri dependencies.
- `src/store/session/` contains runtime, telemetry, parameter, remote-log and
  workspace reducers. `useSessionStore.ts` composes them and enforces cache budgets
  at the write boundary. `models/bufferLimits.ts` owns count limits and normalization.
  Rust `session/memory.rs` reads available physical memory and grants shared growth
  headroom to frontend caches and parsers. `useMemoryBudget` polls at app level;
  connections and archive loads refresh it first. Memory budgets are machine-local,
  never persisted in session definitions or archives.
- `src/data/ChannelSampleBuffer.ts` stores timestamp/value pairs in immutable Float64
  chunks, shares source identity within each chunk, and materializes objects only
  when read. Appends share completed chunks with paused/archive snapshots. Numeric
  appends write a tail chunk's spare capacity in place only while the buffer ends at
  that chunk's `filled` frontier; otherwise they copy it, so no snapshot sees later data.
  Reads stay within each buffer's own length; `timeAt`/`valueAt`/`range` avoid objects.
- `PlotChartPanel` renders controls; `plot/PlotController` owns uPlot, frame scheduling and teardown.
  `PlotViewport` owns axis state; `sampleWindow` locates retained time windows
  without a full history scan and preserves duplicate timestamps. Windows of buffers are
  shared-chunk views. Charts use uPlot mode 2: each series keeps its own `[xs, ys]`, never
  merged rows. `PlotSeriesCache` reuses a series' arrays while its history is unchanged and
  its window covers the view, so adding a field builds only that field and zooming inside a
  loaded window rebuilds nothing. `lineDetail` caches per-array min/max block indices: Auto Y
  and tooltip widths read extents from them, and time-ordered curves draw from them.
  `xyDetail` does the same for custom X: block bounding boxes for drawing, and X buckets for
  Auto Y and the nearest sample under the cursor, without scanning every sample.
  `refreshPolicy` limits data-driven refreshes to a quarter of the main thread while data
  changes (measured including uPlot's deferred draw), then catches up once it settles.
- `analysis/SessionAnalysis` shares one playback clock and interval per session;
  view subscriptions update markers/scenes without rewriting chart state each frame.
  Source generation, peer and clear changes reset the shared cursor. `AnalysisOverlay`
  owns click/drag markers and keeps pan/zoom gestures separate. Messages keeps actual
  record ordinals when publishing times, including repeated timestamps.
- `analysis.worker` computes sample-weighted interval statistics and arithmetic
  derived channels. Worker inputs are copied in bounded batches; derived inputs and
  outputs update affected suffixes. Formula changes invalidate old results. Terminate
  workers when their views close. Store only definitions in UGS; never add computed
  samples to telemetry buffers. Keep explicit NaN result gaps as line breaks in curve
  geometry and Canvas fallback.
  `plot/gpu/webglPlugin` replaces curve paths; `WebglLineRenderer` shares one WebGL 2
  context across charts, composites into uPlot's canvas, and releases buffers on teardown.
  Opaque curves first draw the band each segment covers fully with depth writes, so the GPU
  skips pixels a curve already covers instead of blending thousands of segments into them.
- `plot3d/` loads only when a chart switches to 3D. Every source uses the same
  complete numeric cache as 2D plots, with no per-view disk queries. `frames` joins
  same-timestamp components in Float64 blocks; `services/spatialCoordinates` converts
  source conventions to scene ENU and model FLU. `pose` interpolates positions and
  uses quaternion slerp. `SpatialPlayback` owns time,
  `SpatialScene` owns camera and geometry, and `session/scene/SceneSurface` shares a Three.js
  WebGL context across 3D charts and actuator configuration. Playback frames update the scene/timeline without
  writing the session store each frame. References, cursor, speed and camera are
  saved in `PlotChartConfig.spatial`; playback activity itself is not persisted.
  `spatial.desired` stores independent desired-position/attitude references. Share
  reference editors and model geometry; use an amber dashed trail and translucent
  model. Position-only targets use a hollow screen-sized marker; attitude-only
  targets follow measured position (origin only when no position is configured).
  Desired geometry stays at neutral joint angles; never feed servo targets into
  the desired model. Servo targets deform only the measured-pose model.
  Use previous-value sampling for commands, not interpolation. `desired/DesiredTrack`
  anchors on clock/validity records and preserves missing/invalid frames, so a masked
  command immediately clears the target even when NaN component channels are absent.
  Native MAVLink caches numeric target type_mask/coordinate_frame alongside unchanged
  decoded enum labels. Require valid full XYZ in LOCAL_NED, or ATTITUDE_IGNORE clear;
  missing validity fields in older archives do not imply valid targets. `PositionTrail`
  shares incremental GPU path buffers and dash distances; seeking only changes instance
  counts. Desired references and their validity bindings round-trip through UGS.
- `protocol/samples.rs` groups parser samples by channel. Resolve channel keys once
  per schema/format and slots once per batch; never build key strings or full
  messages per log record. File parsers keep each message's latest values or bytes
  and build summary messages at EOF.
- `protocol/hlg/layout.rs` flattens each topic once after schema validation; loading,
  history queries and the EOF summaries (with `recordCount`) share it. Only `hlg.loss`
  records are still published one message per record.
- `protocol/hlog/` separates schema decoding and original-message queries;
  `protocol/ulg/` separates field decoding, per-subscription layouts and
  flight-derived channels. Records a layout cannot read use the exact decoder in
  `ulg/messages.rs`, which reports why; both paths share `flight.rs` derivations.
- `protocol/message_history.rs` indexes message timestamps and source offsets for
  all native logs; each parser's `messages.rs` decodes the selected original record.
  Keep the schema/subscription version active at that record's offset. Index and
  retained definition allocations count toward parser memory budgets.
- `bootloader/` separates wire commands, detection and flashing.
- `archiveStream.ts` and Rust `archive.rs` save bounded chunks through a temporary file;
  `archiveReader.worker.ts` validates nested UGS structures before store hydration.
- Rust-generated IPC fixtures in `test/frontend/fixtures/` are checked by Cargo and TypeScript.
  Regenerate them with `UPDATE_SESSION_CONTRACTS=1 cargo test --manifest-path src-tauri/Cargo.toml --lib typescript_session_contract`.

The frontend must not open sockets or serial ports, parse binary MAVLink/ULG
frames, or compute protocol checksums.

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
- `hlg`: HLG v1 files with embedded JSON schemas and CRC-checked records.
- `hlog`: HLOG format v2 files; legacy HLOG formats are intentionally unsupported.
- `ulg`: PX4 ULog files with complete retained samples.

File transport accepts only HLG, HLOG, or ULG parsers and must be read-only.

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
The toolbar peer selector filters the whole workspace. Protocol commands require
a selected peer when multiple peers are present. Catalog snapshots retain session
and peer identity even when empty; download and deletion progress are kept per peer.

## IPC and Events

Primary commands include session CRUD, connect/disconnect, byte TX,
repeat TX, parser listing, protocol commands, session archive save/load, and
`query_session_message` for one native log record by index or microsecond timestamp.
Message queries require the current worker generation and a loaded source file.

All session events travel on one ordered Tauri Channel. `SessionBridge` subscribes once
per page with `subscribe_session_events`; a new subscription replaces the old one and
releases credits the previous page can no longer acknowledge. Never send session data
through Tauri events: they are evaluated as JavaScript on the WebView thread. JSON events
use the envelope `{ sessionId, generation, name, payload, deliveryId? }`.
`session-channel-samples` is a binary frame (`session/sample_frame.rs`): the header carries
the session, generation, delivery ID and peer, followed by per-channel little-endian Float64
timestamp/value pairs. `services/channelSampleFrame.ts` decodes it into `ChannelSampleBatch`
views that `ChannelSampleBuffer.appendNumeric` copies without per-sample objects. Rust drops
non-finite samples before encoding. File loads coalesce parser batches to about 64K samples
per frame. The channel's message index keeps JSON and binary messages in emission order.
The frontend rejects stale generations; raw frame IDs also include the generation.
The payload names are:

- `session-status`
- `session-raw-frames`
- `session-decoded-messages`
- `session-channel-descriptors`
- `session-channel-samples`
- `session-logs`
- `session-peers`
- `session-mavlink-params`
- `session-mavlink-param-activity`
- `session-mavlink-message-interval`
- `session-remote-log-catalog`
- `session-remote-log-download-progress`

`useSessionEvents.ts` batches high-volume frontend updates and flushes pending
data before applying lifecycle events. Sample batches also flush once they hold half
of the native per-worker delivery window, so file loads never idle on the batch timer. Reducers ignore events for removed sessions. Rust also batches raw
frames and numeric samples before emitting them.

Non-status events carry delivery credits; acknowledge them after store application,
including ignored stale events. Reject over-budget file loads with an error and stop
the producer. Never silently thin file data to satisfy a memory budget. Retained-data
estimates are not total process RSS. See [md/resource-limits.md](md/resource-limits.md)
for budget scope, defaults, queue sizes and failure behavior.

## I/O Panel

- RX and TX use independent Text/Hex modes, pause state, and auto-scroll.
- Text mode shows only text. Hex mode shows only hexadecimal data.
- Console payloads remain selectable; timestamps, sizes, sources and headers are
  not selectable so native cross-row copying includes data only in both modes.
- `ContextMenuHost` replaces browser context menus. Register local actions with
  `openContextMenu`; ordinary blank areas have no menu, editors keep editing actions.
  Console copy actions use the current RX/TX, peer filter and paused snapshot,
  including off-screen buffered frames. Text fragments retain their source frame
  so copying a frame remains correct across joined chunks and wrapped rows.
- Keep input focus while its menu is open. Native editing commands preserve undo
  history; delayed clipboard reads must not write into changed or closed inputs.
  Terminal menus use xterm selection/paste APIs and reject stale stream instances.
- Rust sends complete raw-frame representations; it no longer truncates preview
  data.
- Text rows honor received newlines and wrap to the current panel width.
- `RawTextIndex` processes appended frames incrementally and generates visible rows only.
- Optional RX timeout line breaking starts the next logical line when the gap
  between receive chunks reaches the configured threshold.
- Raw frames share the dynamic memory budget by default. An optional manual limit of 100 to 1,000,000 applies to RX and TX combined. Clear the I/O limit to return to Auto.
- Horizontal scrollbar wheel handling must not scroll the vertical list.

## Decoded and MAVLink Tools

- Generic and MAVLink message lists sort alphabetically by message name.
- Native logs share one Messages UI via the `messageHistory` parser capability.
  Preserve count, rate, time and field types without per-field divider lines.
  Logs show their full-span average rate; live sessions show a rolling rate.
  Keep fields visible and use a time slider plus previous/next record controls.
  Queries return the last record at or before a time, clamped to source bounds;
  ordinal navigation also distinguishes identical timestamps. Preserve selection
  and position in `workspaceSlice`, with at most one native read in flight per detail.
- `LatestRequestQueue` serves message history. Coalesce to the
  next animation frame, never wait for dragging to stop. Show completed results
  from the current source during movement; source changes and teardown invalidate
  them.
- UGS details use per-group snapshots. Live UGS files may also carry retained decoded
  history for export. Older archives export the available group snapshots.
- Messages exports JSON, JSONL and field-oriented CSV. Capture the current peer,
  type and pause snapshot. Read indexed logs by ordinal and preserve source microseconds.
  Commit chunked exports atomically and release temporary files on failure or cancel.
- Message context actions capture the displayed record at menu opening, including
  history query timestamps and paused snapshots. Match plot channels by message,
  field and peer, and reject ambiguous sources or changed worker generations.
  Add fields without replacing the chart's existing series. Time charts open paused
  around that record; custom-X charts retain their view. Chart reveal requests live
  in workspaceSlice and are consumed by PlotPanel.
- Message list JSON menus target the clicked row without changing selection.
  Native logs reuse the displayed record for the selected row and read other
  messages at that source time. Prepare disk-backed records before enabling Copy
  so clipboard writes run in the user's click; ignore reads for closed menus or
  changed session generations. Share JSON formatting with the detail menu.
- `models/fieldNames.ts` formats parser array keys as zero-based brackets for detail,
  clipboard paths, search and Plot labels. Keep internal field/channel identities
  intact for archive selection, native index queries and flight presets. Never
  interpret numeric parts of peer or message instance identifiers as array indices.
- MAVLink Inspector shows message rate, source, fields, and aggregate packet
  loss/sequence statistics.
- Live message-level menus offer Set message rate via `mavlink.telemetry.interval`
  (standard COMMAND_LONG 511). Capture session generation, peer and system/component;
  never send to a file, broadcast peer or heartbeat stream. Hz converts to a positive
  microsecond interval; -1 stops and 0 restores the firmware startup default. Hammer
  requires at least 2000 us. Keep measured receive rate distinct from requested rate.
  Native `message_interval.rs` serializes changes per link and validates ACK source
  and recipient. Retry twice with increasing confirmation; missing final ACK stays
  unconfirmed and only the same stream/interval may be retried. After a retried request
  ends, wait six seconds before another request to that source to drain duplicate
  ACKs (COMMAND_ACK has no stream ID). IPC success never means device acceptance.
  `messageIntervalSlice` retains progress across page changes, clears it on reconnect,
  and rejects older request IDs. These settings are runtime-only, not archived.
- Generated Hammer telemetry 200002–200004 goes through `hammer/telemetry.rs` and the
  shared `mavlink/telemetry.rs` publisher. Preserve FRD signs, time_boot_ms, all raw
  array fields and the motor unit enum. Servo angles stay radians. Visualization
  must honor count, use logical indices rather than physical port numbers, and treat
  these as targets rather than output feedback. Never invent newtons, N·m or RPM for
  normalized commands. Cached packets can repeat old source timestamps; ordinary
  numeric channels still use receive time, not a reconstructed boot-time timeline.
  Product channels include system/component in their key and a `mavlink-source:S/C`
  tag; Plot groups those sources independently and field menus check the address.
  Keep the decoded motor unit enum string and publish its numeric unit code as a
  channel too, so archived playback can distinguish normalized commands from RPM.
- Preserve rust-mavlink's tagged enum fields (`{"type": "MAV_..."}`) as strings in
  the decoded IPC model, including HEARTBEAT autopilot/type/status. Shell detection
  waits for missing or invalid autopilot identity. Validate PX4 detection with the
  Rust-generated heartbeat fixture so tests exercise the actual wire decoder.
- Parameter UI treats the live vehicle list as authoritative. Generated PX4
  metadata adds groups, descriptions, units, ranges, and enum options. Hammer
  records carry device metadata; never replace it with PX4 metadata. Both use
  `models/parameters.ts`, the parameter store slice and one browser/editor.
- `ParameterWorkspace` shares the Parameters layout with HLG's read-only
  `LogParameterPanel`: groups, search, virtual rows and typed details use
  `ParameterRecord`, without requiring a MAVLink address. Device selection,
  refresh and writes remain in `ParameterBrowser`; log controls select a complete
  snapshot and export it with the existing full parameter profile format.
- HLG parameter records are not Decoded messages or message-history entries.
  The parser publishes complete CRC-checked snapshots only; snapshot IDs use file
  offsets so equal timestamps do not merge records. Session events split large
  snapshots into bounded chunks, and `logParameterSlice` publishes them only after
  reassembly. Reload/removal clears the state; shared memory limits include it.
- HLG Parameters defaults to the first complete snapshot and retains selection
  across tab switches. INT64/UINT64 values remain decimal strings, boolean arrays
  remain booleans, and FLOAT32 negative zero remains `"-0"`. Missing metadata stays
  absent. No refresh/edit/write controls or automatic parameter reads are exposed.
  Export captures the entire selected snapshot before opening the file dialog;
  search does not filter it, and replacement/closed views discard delayed results.
  UGS saves complete snapshots with backward-compatible empty defaults.
- `useAutomaticParameters` starts parameter reads at app scope once a live MAVLink
  target has sent a heartbeat. `parameters/requests` coordinates background and page
  requests, publishing loading before IPC and serializing operations on each peer.
  Reuse completed/in-flight reads across Parameters, Actuator, Radio and Tuning;
  never interrupt writes or batch saves. Failures/cancellation stay manual-retry-only.
  Session/peer reconnects allow a fresh read; stale command errors cannot overwrite it.
  File sessions, GCS heartbeats and disconnected peers do not trigger reads.
- Hammer names form parent/child groups; PX4 uses metadata groups and puts missing
  definitions in Uncategorized, with no prefix-based inference. Groups appear only
  in the sidebar; the virtualized parameter list shows full names without group
  header rows. A separate detail/editor stays mounted while scrolling. Protocol
  and metadata selectors live in the options popover.
- Enum editors synchronize a current-option dropdown with direct numeric input.
  Save validates and writes directly without a confirmation dialog; device
  acknowledgement handling still determines the resulting status.
  Hammer enums apply to an integer element type, including arrays: validate each
  option using the scalar width, never the full array byte count. Array editors
  expose zero-based element selectors synchronized with the complete JSON draft;
  SET still writes the entire array. Preserve incomplete drafts and exact 64-bit
  strings. Invalid optional enums attach enumError to that parameter and fall back
  to numeric editing; they must not abort otherwise valid metadata/value downloads.
- Parameters (`mavlink-params`), Actuator (`mavlink-actuator`), Radio (`mavlink-radio`) and Tuning (`mavlink-tuning`) are separate dynamic
  tabs, each using `useParameterDevice`. Preserve in-flight downloads and batch saves
  when navigating; entering any configuration page must not interrupt an ongoing transaction.
- Hammer parameter files use versioned JSON from complete device values, never Shell
  output or PX4 metadata. Keep v1 `uav-gcs-parameter-diff` files readable; full exports
  use `uav-gcs-parameters` with the same entry schema. Both native file I/O and frontend
  parsing accept these formats. Differences require defaults; full exports include
  defaults and read-only fields even when default metadata is absent. Capture values
  and comparison defaults together before opening the large preview; Save file writes
  exactly that snapshot, unaffected by later values, filtering or pagination.
  Save/load share `ParameterProfileTable` in a large Modal with a scrolling table and
  fixed actions; expand long values instead of allowing them to consume the entire list.
  The load table header checkbox selects all compatible file entries across filtering
  and pagination, clears selection when checked, and shows an indeterminate partial state.
  Match full names to current IDs, then validate type,
  shape, writability and device limits. File loading only previews values and checkboxes;
  Apply submits exactly the selected compatible entries (up to 512), leaving other values
  untouched. Same-value selections still need SET OK for persistence. Reuse native batch
  preflight, disarmed guards, acknowledgements and readback; retain results across navigation.
  Invalidate pending file dialogs/selections on target or connection replacement. Preserve
  INT64/UINT64 strings and encode FLOAT32 negative zero as "-0" across JSON/IPC; native
  FLOAT32 encoding accepts that sentinel and batch comparison checks encoded bytes.
- Radio binds the documented `rc.*` and `control.attitude.tilt_rate` names to the
  current device's metadata IDs, types and array sizes. Never write legacy
  `control.rc_map` arrays or synthesize current values from defaults. Missing fields
  disable only their own controls. Shared RC channels are allowed; optional channel
  zero means disabled. All six mode-map elements survive editor switches and SET.
  Three-position edits update indices 0..2, 3..4 and 5 only after an explicit choice.
  Receiver enum labels and ranges come from metadata; no board UART table.
  `rc.tilt.reset` is an optional UINT32 channel mapping in Tilt controls, labeled
  Reset Roll / Pitch, for zeroing full-actuation attitude targets. Use the current
  metadata ID and bounds; zero disables the mapping. Editing it only changes the
  draft until Save changes, and missing/incompatible/read-only definitions disable
  that control without disabling the other radio settings.
- `services/mavlink/parameters` shares typed draft parsing. Hammer configuration
  reconciliation lives in `services/mavlink/hammer/parameters`. Match batch field
  names as well as IDs; keep storage errors and
  unconfirmed writes dirty. Radio drafts, views and last saves live in `radioSlice`,
  including interruptions while the page is unmounted. Metadata changes block dirty
  drafts from rebinding to different IDs. Radio reuses native batch preflight/readback.
- Radio and Tuning share `numericConfiguration` metadata binding/validation,
  `useConfigurationEditor` save orchestration and `ConfigurationChanges`. Preserve
  module-specific view state and validation without copying the transaction controller.
- Tuning currently contains the 8 gain arrays, rate derivative cutoff and 8 scalar
  thrust/limit settings from `md/control-parameters.md`. Combine attitude P with rate
  PID, and position P with velocity PID. Body axes are Roll/Pitch/Yaw; local axes are
  X/Y/Z with Z up, not geographic N/E. Never synthesize absent I/D terms. Gains are
  unchanged numeric values; convert only physical rad/rad/s to degrees and normalized
  thrust to percent in controls and displayed bounds. Integral output limit is shared;
  max_torque is a rate-controller output scale, never a calibrated N·m quantity.
- Tuning saves use native batch `purpose: "tuning"`, allowing armed vehicles with a
  fresh heartbeat. The native layer checks exact supported runtime parameter names
  and FLOAT32 counts/sizes; do not replace this with a global allow-armed flag or a
  `control.*` prefix match. Default batches remain disarmed-only. Keep preflight and
  per-write heartbeat guards, definition/value checks and final readback in both modes.
  Draft edits do not transmit until Save. Advanced settings are deferred.
- Tuning response plots consume decoded standard MAVLink messages at store ingestion,
  scoped by peer/system/component. `ATTITUDE_TARGET` supplies attitude/rate targets;
  `ATTITUDE` or `ATTITUDE_QUATERNION` supplies feedback. Convert FRD/NED angles and rates
  to FLU/NWU degrees consistently. Position/velocity compare `POSITION_TARGET_LOCAL_NED`
  in absolute LOCAL_NED only with `LOCAL_POSITION_NED`, retaining geographic N/E/Down
  labels rather than equating them with the controller's local XYZ axes.
- Respect decoded bitflag strings and numeric masks, invalid values and telemetry gaps.
  Normalize WXYZ quaternions and unwrap continuous roll/yaw; do not apply the display-only
  repr_offset_q to control feedback. A Rust-generated fixture verifies the decoded shape.
  `$tuning/` histories use ChannelSampleBuffer and the shared adaptive budget, clear with
  session lifecycle, and do not enter archives. Never mix devices using unscoped raw
  channel keys. Reuse PlotController/WebGL with explicit NaN gaps in either renderer.
  Persist per-axis view settings within generation/time-origin/clear scope; paused plots
  pin their source and samples. Response plots do not request additional telemetry.
- Radio input monitoring reads only `RC_CHANNELS` from the selected peer/system/component.
  Respect chancount and UINT16_MAX; missing, invalid, disconnected and >1-second-old
  telemetry is not zero input. Keep raw yaw unchanged. Nominal mode bins and manual
  previews are not authoritative flight-mode state. UI units are °/s and percent;
  SET units remain rad/s and normalized deadband. Do not add a separate save command.
- Actuator bindings require the documented stable ID, full name, type and shape.
  `services/mavlink/hammer/actuators` owns configuration, validation and pure kinematics;
  `actuators/` owns editors and scene interaction. Do not hardcode airframe layouts.
  FLU zero-pose axes/origins are body-frame values. Compose transforms in each
  motor's tilt_servos list order, body to motor, with the matching tilt_ratios slot.
  Each motor owns float32[48] tilt_axes/tilt_origins; joint k uses elements 3*k..3*k+2.
  Keep these triples together with the servo and ratio during reordering/removal.
  Ignore inactive joints in kinematics, axis-norm checks and camera fitting. Do not
  restore global servo geometry: one servo can drive distinct axes/pivots on different motors.
  Geometry IDs use bases 0x0800 through 0x0860 in steps of 0x10; check names and shapes
  before binding reused IDs. The 192-byte arrays use existing whole-value Hammer reads/writes.
  Servo min/max are calibration endpoints; logical travel is [min - trim, max - trim].
  Use `servoLogicalRange`/`clampServoTarget` for preview, slider/curve bounds and test TX.
  Trim shifts the full travel without shortening it; do not require abs(trim) <= span.
  Reset clamps logical zero to the nearest reachable endpoint. Preview geometry uses
  the applied logical angle; reverse affects PWM only.
  Servo preview keeps one animation clock while slider targets or parameter objects
  change. Slew from the previous applied logical angle and stop at the clamped target,
  allowing floating-point roundoff; do not retain a hidden angle beyond the endpoint.
  A zero-time first frame does not mean completion. Cancel pending frames on
  unmount, and verify model geometry during continuous input as well as after release.
- Actuator layout uses one orbit camera, initially at negative X/negative Y/positive Z
  (rear right). Set Z-up before constructing OrbitControls, which caches the up axis.
  Label body XYZ axes and draw motor spin arrows in the thrust-normal plane; positive
  km is clockwise when viewed toward the rotor from +thrust. Raycast only explicit
  rotor/servo surfaces; decorative lines and arrows must not become selection targets.
  Place actuator labels using their measured screen rectangles, avoiding projected
  rotor disks and other labels. Clearance must follow orbit, zoom and joint motion,
  including joints whose origins coincide with motor centres.
- Plot 3D target layers use `models/spatialActuation`, coherent cached numeric tuples,
  and the existing playback cursor. Generic frame/scene code must not depend on Hammer
  parameter types. `services/mavlink/actuationGeometry` composes the Hammer reader;
  `services/actuatorGeometry` owns shared FLU kinematics in radians. The Actuator editor
  converts its degree-based preview at that boundary. `scene/ActuatorModel` is the
  single renderer for rotor disks, spin markers, arms, joints, body axes and HTML
  labels in both views. Editing owns camera normalization/selection; Plot owns
  the FLU-to-ENU pose, metre scale and FLU target overlays. Plot suppresses motor/servo
  number labels on every update and theme refresh, while retaining body XYZ labels;
  editor selection labels remain enabled. Keep defaults in `models/vehicleModels`: implement
  `DefaultVehicleModel` and register the definition, without adding scene/UI branches.
  Use stable IDs for persistence; preserve unknown IDs and render the fallback.
  Standard native MAVLink pose selections use their NED/FRD, body-to-world contract;
  unknown raw-log topics use preferences. Never rewrite saved reference conventions.
  Restore incompatible saved MAVLink conventions only through the settings action.
  Euler rotations are intrinsic ZYX; source quaternions are Hamilton WXYZ, while
  Three.js constructors use XYZW. All frame flips belong in `spatialCoordinates`.
  Model snapshots read confirmed device parameters, never actuator drafts; file models
  require the active geometry fields but no port table or PWM configuration. Persist
  snapshots and bindings in UGS and validate their shape, units and active chains.
  `Quadrotor(default)` has a 20-cm XY reference span, including its rotor markers.
  Default models use the same renderer; their decorative rotors must not be treated
  as actual actuator bindings. Missing enabled servo targets must not hide the airframe:
  render affected joints at the model's neutral pose, keep their telemetry unavailable,
  identify the preview, and withhold motor target arrows whose joint angles are unknown.
  Captured models remain visible when pose telemetry is absent, at the origin/neutral
  attitude for missing references. Report these fallbacks and withhold target vectors
  until the configured pose is available; unreferenced body-frame views remain supported.
  Commands use previous-value sampling with bounded freshness. Repeated time_boot_ms
  retains the first tuple and its original receive time. Live wall time expires stopped
  streams even when the timeline stops advancing; paused/history views use cursor time.
  Keep logical counts, motor unit changes and servo axis-angle signs. Camera fitting
  includes arrows without overriding a manually adjusted camera. Control-frame caches
  are incremental for live data and weakly cached for complete files.
  Reject drag, cancellation and non-primary-button gestures when selecting.
- Read output resources from the optional versioned actuator_capabilities block in
  Hammer METADATA. Never restore a board selector/table or infer ports from parameter
  bounds. `capabilities.rs` isolates missing, unsupported and invalid blocks from
  ordinary parameter reads. `session-mavlink-param-definitions` publishes capabilities
  and metadata hashes; scope them by session/peer/system/component and clear on reconnect.
- Respect independent shared_protocol/shared_rate flags; compare rates only within
  the same protocol. Honor exclusive_ports and the global max_dshot_channels pool,
  counting enabled outputs only. Get DShot choices from the parameter enum map and PWM
  ranges from parameter metadata. Enum keys become typed values, with 64-bit keys kept
  as decimal strings; labels never enter SET payloads. Unknown optional JSON fields are ignored.
  Geometry remains editable regardless of current firmware allocator support.
  `ActuatorTestPanel` shares motor and servo controls below the model. Motor arrows
  respond immediately; servo curves and rate-limited values remain local estimates.
  Keep the test area compact with a bounded scrolling body. Motor percentage inputs
  sit beside their sliders; servo plot endpoints align with slider thumb centres.
  Servo curves are 72 px high; their applied-value dots use fixed CSS-pixel circles
  outside the SVG transform so resizing the plot cannot stretch them.
  `services/mavlink/hammer/actuators/testing.ts` converts raw degree targets to radians,
  excludes unassigned outputs and serializes start/update/stop on the existing peer
  connection. In the panel, Send enables TX and stop preserves local preview values.
  Leaving the view, changing target/generation or invalidating its send conditions
  closes the sender. Never send the simulated rate-limited angle as the target.
  MCP tests are native timed tests keyed by task ID: the worker resends targets at
  20 Hz with a 500 ms frame timeout until the deadline, which an update may move
  along with new targets. It stops on deadline, rejection, a 1 s ACK gap or loss
  of the disarmed heartbeat.
- Actuator drafts, conflicts and batch results live in `configurationSlice`, scoped
  by session and device. `hammer/batch.rs` performs a fresh baseline read, sequential
  SET acknowledgements and final readback. Count reductions precede other writes;
  count increases follow them. Require a fresh disarmed heartbeat before and during
  writes. A partial batch is not rolled back. Keep storage errors and uncertain
  writes dirty even if RAM matches; never resume automatically after reconnect.
  Include the metadata hash in actuator saves and compare it again after the fresh
  baseline read so capability-only changes cannot slip through per-parameter checks.
- Hammer values include booleans, strings and whole arrays. Preserve INT64/UINT64
  as decimal strings in IPC and editors. Cache keys include peer, system/component
  and stable parameter ID; LIST ordinals are never parameter identities.
- Only one parameter transaction is outstanding per link. Retry the exact frame
  and request ID on timeout/BUSY. Wire request IDs continue across adapter replacement;
  new save attempts after STORAGE_ERROR use a new ID. Only SET OK confirms saved;
  STORAGE_ERROR updates RAM but reports persistence failure, and lost acknowledgements
  remain unconfirmed. Flush parameter batches before applying activity confirmations.
- A bulk snapshot uses one request ID for SNAPSHOT and every VALUES offset; validate
  source, operation and offset as well as the ID. STALE_SNAPSHOT discards incomplete
  bytes and starts a new capture. Publish values only after the complete snapshot
  validates, and bound parameter IPC batches by serialized size. Current values are
  never read from disk cache. Read retry timing adapts to observed replies (200–2000 ms,
  initially 500 ms); SET retains its 2-second timeout. Send the next block immediately
  after each valid reply, with no fixed request count or inter-block delay.
- XML type value 0 is `HAMMER_PARAM_TYPE_UNSPECIFIED`, used by read requests,
  bulk replies and unresolved error responses. This enum entry changes no message layout or CRC.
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
- Read-only sessions show the complete source range. Hide live pause controls on static files.
- Running plots follow the latest X value, including after wheel zoom.
- Live wheel and box zoom use the full retained source bounds, not the rendered window.
- Reset fits all currently retained data; running time plots then follow new data at that span.
  Custom-X plots reset to automatic full-range fitting.
- X panning is available while paused.
- Coalesce wheel and pan gestures per animation frame, accumulating input against
  pending ranges. Cancel pending gestures on reset, source/mode changes and teardown.
- Auto Y follows visible non-hidden data; Fix Y supports manual pan/zoom.
- Axis ticks use only the decimals their spacing needs, capped by the chart's Decimals
  setting. Canvas axes and the terminal read the shared `--mono` stack from `index.css`.
- Below 640px a chart toolbar moves its field strip to a second row (container query).
- Log samples are not thinned. Numeric history is governed by the shared adaptive memory budget.
- Time-ordered curves draw `lineDetail.visiblePoints`: every visible sample when a pixel
  column holds at most four, otherwise each column's first, lowest, highest and last sample
  in source order, plus one neighbour outside each edge. This covers the same pixels as every
  segment, keeps spikes, and bounds a frame by chart width. Gaps inside a column are returned
  as their own indices so lines break exactly where the full series breaks. Plotted arrays,
  cursor values, statistics and archives always keep every sample. WebGL and the Canvas
  fallback share this selection.
- Custom-X curves draw `xyDetail.visibleXyPoints`, walking bounding boxes of consecutive
  samples in source order. A block without line breaks that lies beyond the view (plus a
  4-pixel margin) or within one device pixel draws from its first to its last sample;
  consecutive drawn samples in one pixel, or all beyond the same view edge, keep only the
  first and last of the run. Entry/exit segments stay the actual neighbours, so pixels match
  every segment. It returns null (draw every sample) for sparse series, invalid views, and
  views where more than half the samples would remain, such as a zoomed noise cloud whose
  segments all cross the view; drawing more cannot be wrong, dropping a visible segment is.
  Do not lower that threshold because GPU drawing got cheaper: covered-pixel skipping cannot
  help sub-pixel segments piling up where nothing crosses them (a vehicle at rest), and only
  the selection detects them. The walk keeps its state in object fields and its indices in
  a growable Uint32Array; closures and array pushes per sample cost several times more.
- GPU curves upload the points selected for the current view and device-pixel width, reusing
  the buffer while X range, width and source arrays are unchanged (Y-only changes redraw it).
  Custom-X selections also depend on the Y range and height. A buffer holding every sample is
  kept separately while later views select fewer points, until the samples change, so zooming
  back does not pack them again; the selection buffer is freed while every sample is drawn.
  Opaque strokes wider than the antialiased edge first write the band they cover fully
  (`CORE_INSET` inside the stroke edge, no caps) into the depth buffer, cleared per curve,
  then draw the antialiased stroke with a depth test. Fully covered pixels keep the exact
  stroke colour, partly covered pixels are unchanged, and later curves stay on top.
  Translucent or thin strokes and contexts without depth draw one pass. Allocate buffers
  with STATIC_DRAW: ANGLE's D3D11 backend reads DYNAMIC_DRAW buffers several times slower.
  Pack coordinates relative to the first packed point as high/low Float32 pairs; keep
  original Float64 samples for cursor values and persistence.
  Preserve gaps and unordered XY segments. Use triangle strokes for consistent width
  and antialiasing. Context loss, allocation failure or unsupported ranges restore
  native Canvas paths without changing samples or axes. Log the renderer under `plot`.
  Browser pixel/resource checks live in `test/frontend/browser/plot-webgl/`, including dense
  data compared against drawing every segment, overlapping opaque clouds compared by colour,
  and covered-pixel skipping compared with blending every fragment (series alpha 0.999);
  `plot-cache/` bounds zoom upload sizes.
- HLOG, ULG and HLG emit complete numeric batches during parsing, without a second
  full backend numeric cache. Samples use fractional milliseconds in Float64 so
  source microseconds survive IPC, alignment, interpolation and archiving.
- 2D time, custom-X and 3D charts share the retained sample buffers. Zoom reuses loaded
  arrays and never changes the retained samples or reopens the log. The old HLOG summaries, preview stride and plot-query command
  have been removed. Keep message-history indexes for original field inspection.
- Existing UGS archives can only show the numeric samples they contain. New HLOG
  archives include the complete loaded numeric data. Preserve memory-pressure
  handling; do not silently fall back to reduced samples.
- The custom message menu uses themed scrollbars; native `<select>` is avoided
  for long message lists.

### ULG Flight Overview

When a completed `.ulg` or `.partial.ulg` file has no existing charts, the Plot
panel applies one two-column preset after the ready-event data flush:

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

The preset is applied once after the ready event has flushed pending samples,
and never overwrites user-created or archived Plot state.

## File and Archive Handling

The sidebar `Open` action detects:

- `.ugs`: restore a session archive directly into Zustand.
- `.hlg`: create a read-only HLG file session.
- `.hlog`: create a read-only HLOG file session.
- `.ulg`: create a read-only ULG file session.

The application creates these document directories:

```text
Documents/uav-gcs/session/
Documents/uav-gcs/hlog/
Documents/uav-gcs/ulg/
Documents/uav-gcs/hlg/
```

Session archives default to `session/*.ugs`. PX4 MAVLink log downloads are saved
directly under `ulg/` without session/client subdirectories. Completed local
paths are retained on the matching SD-log catalog entry so each downloaded log
keeps its `Open` action.

Recovery snapshots are stored under `session/recovery/`. They are disabled by
default, contain data only (never automatic reconnection), and are offered from
the Logs sidebar after an unclean shutdown.

## LAN Transfer

- Desktop reception starts by default and the pause setting persists. A paused
  receiver can send and can explicitly create a browser link. Use the displayed
  IPv4 address and port when mDNS discovery is unavailable.
- The panel is a chat layout: conversation list on the left, the selected
  conversation on the right, composer at the bottom (Enter sends, Shift+Enter and
  IME composition do not). The composer has separate Attach files and Attach folders
  buttons (native dialogs pick one kind); chosen or dropped items are staged as removable composer
  attachments and sent only with Send. Keep `LanTransferPanel` self-contained.
- Each process on a computer locks an instance slot (`lan-transfer-N.lock`). Slot 1
  keeps `lan-transfer-id`, `lan-transfer-reception` and its records directly in `lan/`;
  slot N uses `-N` config suffixes, records in `lan/instances/N/` and a "host (N)" name.
  Every slot saves into the shared `lan/received/`; name reservation and no-overwrite
  saves are atomic, so concurrent processes are safe. Never share one identity,
  `contacts.json` or history between running processes: discovery and messages
  reject the own ID. Do not create sibling `lan-N/` folders.
- Device identity persists in `lan-transfer-id` (app config). mDNS TXT carries
  `id`, `name` and `chat=1`; `GET /v1/identity` serves the same for add-by-address.
  Offers include `senderId`/`replyPort` only for `chat=1` receivers, because older
  receivers reject unknown fields. Older senders are filed under `ip-a-b-c-d`
  contacts, which are files-only.
- `POST /v1/messages` bounds body size, text length and per-address rate, and
  deduplicates message IDs so retries reuse the same ID. Delivery failures stay in
  history with a manual Retry; there is no offline queue.
- Records live in `Documents/uav-gcs/lan/` (slot N: `lan/instances/N/`): `contacts.json`
  (atomic replace) and append-only `history/<contact>.jsonl`. Received files go to the
  shared `lan/received/<display name>/`; Records opens `lan/`. All record
  I/O goes through one FIFO writer thread so reads see earlier appends. Never
  overwrite an unreadable or newer `contacts.json`; fall back to in-memory history
  and report `recordsError`. History is never pruned or exported.
- History folds records by ID: later delivery and transfer-end records supersede
  earlier state. A transfer with no recorded end and no live job is shown as
  interrupted. Transfer ends are appended once per terminal phase by the history
  task woken from `changed()`, and again before pruning and on shutdown.
- Each incoming offer shows its peer and file summary before acceptance.
  Accept saves into the contact's received folder; Save to… chooses another
  location. With per-contact auto-receive the native service approves directly
  into that folder. Entries go directly into the chosen folder, with no folder per
  transfer: top-level folders are created at approval to reserve their names, and
  taken top-level names get ` (N)` suffixes; never overwrite existing entries.
  Regular files and empty directories are retained.
  Symbolic links, reparse points and unsupported or conflicting names are rejected.
- A file is complete after SHA-256 and length verification and an atomic save
  without overwriting. Retry reuses the transfer ID. Completed files remain in
  place after cancellation or a later file failure.
- Receivers advertise `trailerDigest` in the offer decision. Senders then stream each
  file once as a chunked PUT, hashing as they read, and send the SHA-256 as the
  `x-content-sha256` trailer; a length or modification-time change withholds the
  trailer and fails the file. Without it, senders hash first and send the digest
  header with Content-Length. Never pre-read files for receivers that accept trailers.
  Decision polling starts at 100 ms and backs off to 600 ms.
- Completed incoming views and TransferEnd records carry `saved`: the final path of
  each listed root, including ` (N)` renames. Bubbles offer Open in UAV GCS for saved
  UGS or file-parser documents via `openDocumentPath`; the host (`onOpenSession`)
  shows Logs. Never rebuild saved paths from `roots` and `destination`.
- Live/Logs resource rows and Recent documents offer Send to computer… through the
  lazy `SendToComputerDialog`. Documents send their own path; live sessions first
  write a timestamped UGS snapshot to `session/` (kept there), saved once per dialog
  so retries to another computer reuse it. Sending only queues `lan_chat_send_files`;
  failures stay in the conversation with Retry.
- Desktop upload progress follows bytes reported by the receiver. Byte advances
  keep the upload active, and saving has a separate confirmation deadline.
  Older receivers remain compatible and update sender progress after each save.
  Transfers show the current rate while bytes advance. Live progress merges into
  history entries by transfer ID.
- Contacts expose a per-process `revision`; the frontend reloads a conversation's
  history only when it changes. Unread counts increase for incoming messages and
  transfers. Announce (toast + system sound) only when the conversation is not open
  and focused; the open conversation marks itself read. Clicking the toast opens it.
- The Browser link dialog keeps the browser share flow: selected files generate a
  link automatically. Editing the selection invalidates the previous link for new
  requests. In-progress responses can finish. Stop sharing revokes the current link
  and cancels browser responses. Editing the selection after stopping creates a new link.
  Links expire after 15 minutes. HTTP sends data and tokens in plaintext on a trusted LAN;
  there is no pairing, and auto-receive trusts the sender's self-declared device ID.

## MAVLink Remote Logs

- Confirmed Hammer devices use [MAVLink FTP](md/mavlink-log-download.md)
  for `@MAV_LOG`; PX4 and generic devices retain `LOG_REQUEST_LIST` /
  `LOG_ENTRY` and offset-based `LOG_REQUEST_DATA` reassembly.
- FTP lists count every returned directory entry, retain the exact file name,
  and finish on NAK/EOF. OpenFileRO's size is authoritative. Burst ACKs carry
  data immediately; duplicate bytes do not advance progress and ReadFile fills
  holes before the next burst. Requests time out after one second, retry three
  times with identical frames, and keep a fixed peer/system/component.
- Successful FTP opens terminate on completion, cancellation, or failure.
  Completion waits for TerminateSession confirmation. A broken transport can
  prevent closure confirmation; disconnect discards local temporary files and
  marks the task interrupted. No automatic ResetSessions or CRC command is sent.
- Progress events are throttled; stalled downloads request several missing
  ranges per retry round in the legacy LOG flow.
- Legacy terminal states send `LOG_REQUEST_END`.
- Downloaded payloads are identified by file magic after transfer: `HLOG`
  becomes `.hlog`, `ULog` becomes `.ulg`, and `HLG\0` becomes `.hlg`;
  incomplete usable prefixes use a `.partial` suffix before the extension.
  FTP downloads preserve the listed filename, including `.HLG`, under `hlg/`.
  Opening the file uses the existing HLG parser and its embedded CRC checks.
- Opening Vehicle Logs automatically requests the current catalog. Completed
  HLOG/ULG/HLG rows expose an `Open` action that creates a read-only file session.
- Delete uses the exact `@MAV_LOG/<name>` path in FTP mode, serializes selected
  files, reports per-file failures, then refreshes once. UI commands include
  connection generation; changing devices clears selection and requires that
  device's catalog before downloading/deleting.
- Download payload messages are not added to Decoded history.
- `test/frontend/browser/vehicle-logs/` exercises the real panel with a catalog
  generated by Rust FTP tests, including device selection and narrow themes.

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
- Keep the current Live / Logs / Tools rail and resource sidebar structure.
  The resource sidebar resizes from its right edge, persists its width, supports
  arrow-key resizing and double-click reset, and constrains itself on narrow windows.
- MAVLink Overview uses three compact status cards and balanced map/attitude panels.
  Bound their height and use the workspace container width for responsive layout.
  Status and position details open beside their controls; the removed Flight data
  table and its altitude/speed detail cases should not be restored implicitly.
  While disconnected, received card values stay visible as "Last known" in neutral text,
  never in their live status colours; the attitude display and map marker are greyed the
  same way. Battery headlines voltage when no percentage arrives.
- The attitude SVG keeps the aircraft fixed while pitch translates inside roll
  rotation. Require both axes before showing a horizon and wrap heading at north.
  Map sizing follows ResizeObserver, including resource sidebar resizing. GPS fix
  display accepts decoded enum names as well as numeric telemetry.
- `useWorkspaceNavigation` remembers the last live session, document and tool
  during workspace switches. Session panel selection remains in the session store.
- Use a stable 16px root size, 14px body text, 12px data/control text, and 11px
  auxiliary text (`text-2xs`). Base panel toolbars are 40px high.
- Plot message and field selection share one toolbar row with Pan/Zoom, pause and reset.
  Selected-series legends remain visible. Axis settings, precision and chart removal
  live in the compact chart settings popover.
- Use Lucide icons for familiar actions.
- Session headers and resource rows show registry parser display names and shared
  transport labels from `services/sessionLabels`. Tools rows use the same row grammar
  as Live/Logs resources (flat 64px rows, emerald left bar when selected).
- Single-choice groups use `ui/SegmentedControl`. Hammer configuration pages share the
  one-row `ConfigurationToolbar` (status left, actions right); the session tab names the
  page, so do not add a second page title above the content.
- Use custom dropdowns when a native control cannot provide themed scrollbars.
- Preserve horizontal wheel behavior for toolbar and field strips.

## Development

```bash
npm install
npm run dev
npm run tauri dev
npm run typecheck
npm run test:run
npm run test:bench
npm run build
cargo test --manifest-path src-tauri/Cargo.toml
npm run tauri build
```

Useful simulators:

```bash
python3 test/simulators/mock_drone_tcp.py
python3 test/simulators/mock_line_csv_tcp.py
```

TCP/UDP tests bind loopback ports and may require running outside a restricted
sandbox.

## Tauri Configuration

- Product/window title: `UAV GCS`.
- Default window: 1400 x 900.
- Native decorations are disabled; `AppTitleBar.tsx` owns the custom title bar.
- Dev URL: `http://localhost:5173`.
- Capabilities live in `src-tauri/capabilities/default.json`.
- App startup prepares document storage directories in a background task. React schedules idle panel
  preloading after a session becomes active.
