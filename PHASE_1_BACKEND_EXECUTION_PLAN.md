# Phase 1 Backend Execution Plan

Status: executable implementation plan  
Scope: Phase 1 only  
Primary reference: [DATA_WORKSPACE_REFACTOR_SPEC.md](./DATA_WORKSPACE_REFACTOR_SPEC.md)

## 1. Purpose

This document breaks Phase 1 of the refactor into concrete backend tasks that can be executed sequentially by an engineer or AI agent with minimal ambiguity.

Phase 1 goal:

- build the generic backend session foundation
- keep the current app working
- introduce new generic commands and events
- leave explicit extension points for later HLOG file sessions and MAVLink remote log download
- keep MAVLink behavior available through compatibility wrappers during migration

This plan does not include frontend workspace migration. It is backend-only.

## 2. Phase 1 Definition of Done

Phase 1 is complete only when all of the following are true:

1. The backend has a generic session manager keyed by `sessionId`.
2. The backend supports these transport kinds:
   - serial
   - tcp-client
   - udp
3. The backend supports these parser ids:
   - `raw`
   - `mavlink`
4. The backend emits these new generic events:
   - `session-status`
   - `session-raw-frames`
   - `session-decoded-messages`
   - `session-channel-descriptors`
   - `session-channel-samples`
   - `session-logs`
5. The backend exposes these new generic commands:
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
6. Existing bootloader commands still work unchanged.
7. Existing MAVLink compatibility path still works well enough for the current frontend to run during migration.
8. `cargo check` and the existing frontend `npm run build` still pass.
9. The resulting abstractions do not require redesign to add later:
   - `file` transport
   - `hlog` parser
   - MAVLink remote-log listing/downloading workflow

## 3. Hard Implementation Rules

1. Do not rewrite the frontend in Phase 1.
2. Do not remove current bootloader code paths.
3. Do not remove current MAVLink commands/events until compatibility wrappers exist.
4. Do not make transports protocol-aware.
5. Do not make protocols UI-aware.
6. Do not introduce parser-specific logic into the session manager beyond parser registration and dispatch.
7. All new public runtime operations must be keyed by `sessionId`.
8. It must be possible to add a new protocol adapter later without editing plot-specific code or inspector-specific code.
9. Do not assume every transport is an endless live stream; later phases will add finite EOF-based file sessions.
10. Do not make the Phase 1 command/event surface impossible to extend with later remote-log operations.

## 4. Out of Scope for Phase 1

- replacing current React UI flow
- replacing `useUavStore`
- removing `MavlinkInspector` overlay
- removing `TelemetryPlot` overlay
- implementing protocol-specific frontend panels
- recording and replay
- parser auto-detection
- implementing the actual `file` transport
- implementing the actual `hlog` parser
- implementing MAVLink remote SD log catalog/download workflow

## 5. Recommended File Layout After Phase 1

Target backend layout:

```text
src-tauri/src/
  lib.rs
  bootloader.rs
  telemetry.rs                  # temporary compatibility/event payloads may remain
  session/
    mod.rs
    manager.rs
    types.rs
  transport/
    mod.rs
    serial.rs
    tcp_client.rs
    udp.rs
    # future: file.rs
  protocol/
    mod.rs
    registry.rs
    raw.rs
    mavlink.rs
    # future: hlog.rs
```

Notes:

- `mavlink_service.rs` may remain temporarily as a compatibility wrapper or as a source for extracted logic.
- Long term it should disappear, but Phase 1 does not require deleting it.

## 6. Task Order

Tasks must be executed in the order defined below unless this document is updated.

## Task 1 — Introduce Phase 1 backend module skeleton

### Goal

Create the new backend module structure without changing runtime behavior yet.

### Files to add

- `src-tauri/src/session/mod.rs`
- `src-tauri/src/session/types.rs`
- `src-tauri/src/session/manager.rs`
- `src-tauri/src/transport/mod.rs`
- `src-tauri/src/transport/serial.rs`
- `src-tauri/src/transport/tcp_client.rs`
- `src-tauri/src/transport/udp.rs`
- `src-tauri/src/protocol/mod.rs`
- `src-tauri/src/protocol/registry.rs`
- `src-tauri/src/protocol/raw.rs`
- `src-tauri/src/protocol/mavlink.rs`

### Files to modify

- `src-tauri/src/lib.rs`

### Actions

1. Add empty or minimally compiling modules.
2. Register the new top-level modules in `lib.rs`.
3. Ensure the project still compiles with stub implementations.

### Acceptance criteria

- `cargo check` passes
- no runtime behavior changes yet

## Task 2 — Define authoritative generic backend types

### Goal

Create the backend domain types that all later work depends on.

### Primary file

- `src-tauri/src/session/types.rs`

### Types to define

At minimum define backend equivalents for:

- `SessionId`
- `SessionStatus`
- `SessionConfig`
- `TransportConfig`
- `ParserConfig`
- `ParserDescriptor`
- `ParserCapabilities`
- `RawFrameEvent`
- `DecodedMessage`
- `DecodedField`
- `ChannelDescriptor`
- `ChannelSample`
- `SessionLogEntry`
- `ProtocolCommandRequest`
- `BufferLimits`
- `RemoteLogEntry`
- `RemoteLogDownloadProgress`

### Required Rust traits / derives

For all Tauri event or command payloads, derive as needed for:

- `Clone`
- `Debug`
- `Serialize`
- `Deserialize` where command input is required

### Naming rules

1. Use `camelCase` serialization for event payloads to match existing frontend style.
2. Use explicit enums instead of opaque strings wherever possible in Rust command internals.
3. Keep transport and parser config types public to support command payloads.
4. Include any HLOG- and remote-log-related types now if doing so reduces future incompatible churn.

### Acceptance criteria

- all generic types compile
- `lib.rs` can import them
- types align with `DATA_WORKSPACE_REFACTOR_SPEC.md`
- later HLOG-related payloads do not require rethinking the core type layout

## Task 3 — Define transport abstraction

### Goal

Create a protocol-agnostic transport interface with serial, TCP client, and UDP implementations.

### Primary files

- `src-tauri/src/transport/mod.rs`
- `src-tauri/src/transport/serial.rs`
- `src-tauri/src/transport/tcp_client.rs`
- `src-tauri/src/transport/udp.rs`

### Required abstraction

Define a transport interface equivalent to:

```rust
pub trait Transport: Send {
    fn kind(&self) -> &'static str;
    fn read(&mut self, buf: &mut [u8]) -> Result<usize, std::io::Error>;
    fn write_all(&mut self, data: &[u8]) -> Result<(), std::io::Error>;
    fn flush(&mut self) -> Result<(), std::io::Error>;
}
```

Equivalent design is acceptable if:

- reads are byte-oriented
- writes are byte-oriented
- implementations are `Send`
- the session manager can own one transport instance per active session worker

### Transport implementation requirements

#### Serial

- use existing serial configuration behavior
- respect configured baud rate
- produce clear connection errors

#### TCP client

- connect to remote host/port
- support read/write
- set nonblocking or timeout behavior consistent with the worker loop design

#### UDP

- bind local address
- optionally remember a remote peer for outgoing sends
- receive datagrams
- support sending to configured remote peer
- if no remote peer is configured and no peer has been learned, sending must return a clear error

### Additional required helper

Add a factory function in `transport/mod.rs`:

```rust
pub fn open_transport(config: &TransportConfig) -> Result<Box<dyn Transport>, String>
```

### Acceptance criteria

- each transport implementation compiles
- transport factory opens the correct implementation from `TransportConfig`
- transport layer contains no parser-specific logic
- transport abstraction can later accommodate a finite file-backed transport without redesign

## Task 4 — Define protocol adapter interface and registry

### Goal

Create the protocol abstraction that turns raw bytes into generic decoded and channel events.

### Primary files

- `src-tauri/src/protocol/mod.rs`
- `src-tauri/src/protocol/registry.rs`

### Required protocol interface

Define:

- `ProtocolAdapter` trait
- `ProtocolOutput`
- `ProtocolTxRequest`
- protocol factory / registry

### Required `ProtocolOutput` contents

It must be able to carry:

- `decoded_messages: Vec<DecodedMessage>`
- `new_channels: Vec<ChannelDescriptor>`
- `channel_samples: Vec<ChannelSample>`
- `logs: Vec<SessionLogEntry>`

It may also carry:

- protocol state flags
- compatibility payloads for temporary migration

### Registry requirements

1. `list_parsers` must be driven by the registry, not hardcoded elsewhere.
2. Registry must support at least:
   - `raw`
   - `mavlink`
3. Adding a new protocol later must require:
   - one new protocol module
   - one registry entry
4. The registry design must allow later addition of `hlog` without changing the session manager contract.

### Acceptance criteria

- registry can return parser descriptors
- registry can instantiate `raw`
- registry can instantiate `mavlink`
- later adding `hlog` is structurally additive

## Task 5 — Implement `raw` protocol adapter

### Goal

Provide the simplest protocol adapter that does no structured decoding.

### Primary file

- `src-tauri/src/protocol/raw.rs`

### Behavior

1. `raw` parser emits no decoded messages.
2. `raw` parser emits no numeric channels.
3. `raw` parser exposes capabilities:
   - `decodedView = false`
   - `numericChannels = false`
   - `protocolPanel = null`
   - `txTemplates = false`
4. `raw` parser must still accept outgoing raw TX requests.

### Acceptance criteria

- `raw` parser instantiates through the registry
- connecting a `raw` session does not crash
- receiving bytes through a `raw` session can still drive raw frame events from the session manager

## Task 6 — Extract MAVLink logic into protocol adapter form

### Goal

Move MAVLink-specific parsing and numeric field extraction into a new protocol adapter.

### Primary file

- `src-tauri/src/protocol/mavlink.rs`

### Source file to reuse from

- `src-tauri/src/mavlink_service.rs`

### Required extraction scope

Move or adapt the following responsibilities:

- MAVLink frame receive parsing
- MAVLink v1/v2 permissive receive behavior
- MAVLink decoded message creation
- numeric field extraction
- protocol-specific command building for:
  - arm
  - disarm
  - rtl

### Required output mapping

#### Decoded messages

For every MAVLink message, emit a `DecodedMessage` with:

- `messageKey`
- `messageName`
- `timestampMs`
- ordered `fields`
- `meta` containing:
  - `messageId`
  - `systemId`
  - `componentId`
  - `packetSequence`

#### Channel descriptors

Emit channel descriptors lazily when first seen.

Required naming:

- `mavlink.<MESSAGE_NAME>.<FIELD_NAME>`

Array flattening rule:

- indexed suffixes only

#### Channel samples

Emit one `ChannelSample` per numeric field value.

### Command path

MAVLink adapter must support `ProtocolCommandRequest` with:

- `mavlink.arm`
- `mavlink.disarm`
- `mavlink.rtl`

Phase 1 does not have to implement MAVLink remote log jobs yet, but the command path must remain extensible for later commands such as:

- `mavlink.log.request_list`
- `mavlink.log.download`
- `mavlink.log.cancel_download`

### Compatibility note

It is acceptable in Phase 1 to reuse helper functions from `mavlink_service.rs` temporarily, but the new generic session path must depend on `protocol/mavlink.rs`, not on the old global MAVLink state object.

### Acceptance criteria

- MAVLink protocol adapter instantiates through registry
- it can parse incoming MAVLink and emit generic decoded/channel outputs
- it can build bytes for supported protocol commands

## Task 7 — Build session manager core

### Goal

Create a generic session manager that owns session definitions and runtime workers.

### Primary file

- `src-tauri/src/session/manager.rs`

### Responsibilities

The session manager must own:

- stored session definitions
- active session runtime state
- connect/disconnect lifecycle
- transport opening
- protocol instantiation
- per-session worker thread
- session-scoped event emission

### Required runtime model

At minimum support:

- multiple stored sessions
- zero or one active worker per session
- safe repeated connect/disconnect calls

Concurrent active sessions are not required in frontend behavior yet, but backend structures must not assume only one global connection.

The runtime model must also avoid assumptions that all sessions are live forever; later phases will add file-backed sessions that load finite content and then become ready.

### Required public methods

Equivalent methods are required for:

- `list_parsers()`
- `create_session(config)`
- `update_session(config)`
- `remove_session(session_id)`
- `connect_session(session_id, app_handle)`
- `disconnect_session(session_id)`
- `send_session_bytes(session_id, bytes)`
- `send_session_protocol_command(request)`

### Worker loop requirements

Each connected session worker must:

1. open the transport
2. instantiate the parser
3. emit `session-status = connecting`
4. emit `session-status = connected`
5. read transport bytes in a loop
6. emit raw RX preview events
7. feed bytes into the protocol adapter
8. emit protocol output as generic events
9. accept TX requests
10. emit raw TX preview events
11. emit session logs
12. on disconnect or error, emit final `session-status`

### Threading requirements

Acceptable implementations:

- one thread per active session worker
- one command channel per active session worker

Do not introduce async runtime migration in Phase 1 unless absolutely required.

### Acceptance criteria

- sessions can be created, updated, and removed
- a session can connect and disconnect
- one worker thread can run end-to-end using generic transport + generic parser interfaces

## Task 8 — Add generic Tauri commands and events

### Goal

Expose the session manager through Tauri.

### Primary file

- `src-tauri/src/lib.rs`

### Commands to add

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

### Event names to emit

- `session-status`
- `session-raw-frames`
- `session-decoded-messages`
- `session-channel-descriptors`
- `session-channel-samples`
- `session-logs`

Phase 1 does not need to emit remote-log events yet, but the event naming and dispatch structure must be able to add later events without redesign.

### Command behavior rules

#### `send_session_text`

- convert string to bytes using UTF-8
- optionally append configured newline mode if command input supports it

#### `send_session_hex`

- validate hex input
- reject invalid length or invalid characters with clear errors

#### `send_session_bytes`

- accept raw byte array

#### `send_session_protocol_command`

- pass through to parser-specific TX builder

### Acceptance criteria

- commands compile and are registered in `invoke_handler`
- generic events can be emitted through Tauri
- bootloader commands remain registered and unchanged

## Task 9 — Add compatibility bridge for current frontend

### Goal

Keep the current frontend functional during backend migration.

### Files to modify

- `src-tauri/src/lib.rs`
- `src-tauri/src/mavlink_service.rs` or a new compatibility wrapper file
- possibly `src-tauri/src/telemetry.rs`

### Compatibility requirements

At minimum preserve current behavior for:

- `connect(address)`
- `disconnect()`
- `send_command(command)`
- `set_inspector_active(active)`
- `set_plot_active(active)`
- event names:
  - `conn-status`
  - `telemetry`
  - `bytes-received`
  - `log-msg`
  - `mavlink-messages`
  - `mavlink-fields`

### Preferred compatibility strategy

Preferred approach:

1. legacy commands create or update one hidden compatibility session
2. compatibility session uses parser id `mavlink`
3. generic events are translated into legacy event names where necessary

This is preferred over maintaining two independent MAVLink receive loops.

### Constraints

- there must not be two competing reads on the same connection
- compatibility layer must be clearly marked temporary

### Acceptance criteria

- current frontend still launches and can connect using legacy buttons
- MAVLink inspector still receives events
- plot still receives events

## Task 10 — Add session-scoped raw preview generation

### Goal

Ensure both RX and TX are visible through generic raw frame events.

### Primary implementation location

- `src-tauri/src/session/manager.rs`

### Required behavior

For both RX and TX:

- generate `frameId`
- timestamp event
- compute byte length
- generate `textPreview`
- generate `hexPreview`
- set `truncated` when preview is shortened

### Preview rules

- raw preview storage is preview-only in Phase 1
- use bounded preview length
- do not emit unbounded payload strings

Recommended defaults:

- text preview max 256 chars
- hex preview max 256 bytes represented

### Acceptance criteria

- generic raw frame events are emitted for RX and TX
- previews are bounded

## Task 11 — Add generic session logging path

### Goal

Replace global logging assumptions with session-scoped logs for generic paths.

### Primary implementation location

- `src-tauri/src/session/manager.rs`

### Required behavior

Session logs must exist for:

- connect begin
- connect success
- connect failure
- transport read/write errors
- parser warnings/errors
- disconnect
- protocol command send failures

### Compatibility note

Legacy `log-msg` may continue to be emitted from compatibility translation, but the source-of-truth backend path must be `session-logs`.

### Acceptance criteria

- session log events appear for all key lifecycle changes

## Task 12 — Add parser listing and parser descriptors

### Goal

Make parser availability queryable.

### Primary files

- `src-tauri/src/protocol/registry.rs`
- `src-tauri/src/lib.rs`

### Required behavior

`list_parsers` must return descriptors for at least:

- `raw`
- `mavlink`

It may optionally expose a placeholder or disabled descriptor for `hlog`, but this is not required in Phase 1.

Each descriptor must include:

- `id`
- `displayName`
- `capabilities`
- optional default options

### Acceptance criteria

- a caller can discover parsers without hardcoded frontend assumptions

## Task 13 — Add backend test coverage for Phase 1 primitives

### Goal

Add enough tests to prevent obvious regressions during later phases.

### Recommended test targets

- transport config parsing / opening helpers
- hex input validation
- MAVLink field-to-channel naming
- array flattening naming
- parser registry list contents
- raw preview truncation
- session manager state transitions

### Acceptable forms

- unit tests
- focused integration tests where practical

### Acceptance criteria

- tests compile and run with `cargo test` for covered modules

## Task 14 — Run Phase 1 verification

### Goal

Verify the backend foundation works before frontend migration begins.

### Required checks

Run all of the following:

- `cargo check`
- `cargo test`
- `npm run build`

### Manual verification checklist

1. Existing app still launches.
2. Existing legacy MAVLink connect path still works.
3. Existing inspector still receives data.
4. Existing plot still receives data.
5. Bootloader dialog still opens.
6. New backend commands compile and are callable.
7. `list_parsers` returns `raw` and `mavlink`.
8. No Phase 1 design choice obviously blocks later `file + hlog + remote log download` work.

### Acceptance criteria

- all required checks pass
- no known blocker remains for Phase 2

## 7. Execution Dependencies

Use this dependency order:

1. Task 1
2. Task 2
3. Task 3
4. Task 4
5. Task 5 and Task 6
6. Task 7
7. Task 8
8. Task 9
9. Task 10 and Task 11
10. Task 12
11. Task 13
12. Task 14

Do not start Task 9 before Tasks 7 and 8 exist.

## 8. Suggested Commit Boundaries

Recommended commit slices:

1. module skeleton + generic types
2. transport abstraction
3. protocol abstraction + registry + raw parser
4. MAVLink protocol adapter
5. session manager + generic commands/events
6. compatibility bridge
7. tests + verification cleanup

These are recommendations, not requirements.

## 9. Known Risk Areas

Implementers must pay special attention to:

1. avoiding duplicate MAVLink receive loops during compatibility period
2. UDP send semantics when no remote peer is configured
3. preserving field order in decoded messages
4. preserving numeric channel naming stability
5. keeping session event payloads bounded
6. not breaking bootloader commands while editing `lib.rs`

## 10. Final Deliverable of Phase 1

At the end of Phase 1, the repository must contain:

- a generic backend session foundation
- a generic transport layer
- a generic protocol layer
- MAVLink implemented as a protocol adapter
- new generic commands and events
- compatibility wrappers for current frontend behavior

After Phase 1, the project must be ready for Phase 2 frontend session shell work without further backend redesign.
