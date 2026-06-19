# Phase 7 HLOG File Session Authoritative Execution Plan

Status: authoritative execution plan  
Document type: how-to / implementation specification  
Audience: engineer or coding agent implementing Phase 7  
Goal: add local `.hlog` opening as a first-class read-only file session that feeds the existing generic decoded and plot panels correctly  
Scope: backend file-session runtime path, HLOG parser, local file-open UX, and only the minimum frontend/store changes required to represent read-only file sessions clearly

Primary references:

- [DATA_WORKSPACE_REFACTOR_SPEC.md](./DATA_WORKSPACE_REFACTOR_SPEC.md)
- [hlog解析方式.md](./hlog解析方式.md)
- [PHASE_4_DECODED_PANEL_EXECUTION_PLAN.md](./PHASE_4_DECODED_PANEL_EXECUTION_PLAN.md)
- [PHASE_5_GENERIC_PLOT_EXECUTION_PLAN.md](./PHASE_5_GENERIC_PLOT_EXECUTION_PLAN.md)
- [PHASE_6_MAVLINK_PROTOCOL_PANEL_EXECUTION_PLAN.md](./PHASE_6_MAVLINK_PROTOCOL_PANEL_EXECUTION_PLAN.md)

## 1. Purpose

Phase 6 made the new workspace usable for live MAVLink operation.  
Phase 7 makes the same workspace usable for offline HLOG inspection and plotting.

After Phase 7, a user must be able to:

- open a local `.hlog` file from the new workspace
- get a read-only file session automatically configured as `file + hlog`
- inspect schema and flight-sample records in the generic `Decoded` tab
- plot HLOG numeric channels in the generic `Plot` tab
- keep valid prefix data when the file tail is truncated or damaged
- see whether the opened HLOG is complete or only a valid partial prefix

This phase finishes the local offline log path.  
It does not yet implement MAVLink SD log browsing or download. That is Phase 8.

## 2. Preconditions

Do not start Phase 7 work until all of the following are true.

1. Phase 6 is complete and accepted.
2. `Protocol` tab already works for MAVLink sessions.
3. `Decoded` tab already works from generic decoded messages.
4. `Plot` tab already works from generic channel keys.
5. `PlotPanel` already distinguishes `file` transport as `source-relative`.
6. `SendPanel` already disables send behavior for `file` transport.
7. `npm run typecheck` passes before Phase 7 changes begin.
8. `npm run build` passes before Phase 7 changes begin.
9. `cargo check` passes before Phase 7 changes begin.
10. The repo still has these current Phase 7 starting conditions:
    - backend `TransportConfig::File` type already exists
    - backend `ParserConfig::Hlog` type already exists
    - frontend `TransportConfig` / `ParserConfig` file+hlog types already exist
    - backend `open_transport()` still returns “not yet implemented” for file
    - backend parser registry still exposes only `raw` and `mavlink`

## 3. Definition of Done

Phase 7 is complete only when every item below is true.

1. A user can open a local `.hlog` file from the new workspace without using the legacy shell.
2. The open flow creates a read-only file session using parser id `hlog`.
3. The backend can parse valid HLOG files incrementally from disk.
4. Invalid HLOG headers are rejected cleanly.
5. Truncated or damaged HLOG tails still expose all valid prefix records and channels.
6. The generic `Decoded` tab shows `hlog.schema` and `hlog.flight_sample` records.
7. The generic `Plot` tab can plot `hlog.flight_sample.*` numeric channels.
8. File-session timestamps remain source-relative:
   - `sample.timestampMs` equals HLOG `time_ms`
   - `sessionStartedAtMs` remains `0`
9. The UI clearly indicates that the session is read-only.
10. The UI clearly indicates whether the opened HLOG is `complete` or `partial`.
11. Opening or closing a file session does not break live serial/TCP/UDP sessions.

## 4. Hard Rules

The implementing agent must follow all of these rules.

1. Do not add any new full-screen overlay.
2. Do not make HLOG plotting use a protocol-specific chart path. It must use the generic `Plot` tab.
3. Do not make HLOG inspection use a protocol-specific decoded UI. It must use the generic `Decoded` tab.
4. Do not reinterpret HLOG sample timestamps as Unix time.
5. Do not reinterpret HLOG sample timestamps as session-open time.
6. Do not set `sessionStartedAtMs` for HLOG file sessions.
7. Do not allow `file + raw` or `serial/tcp/udp + hlog` session combinations in Phase 7.
8. Do not synthesize fake live connection semantics for file sessions.
9. Do not emit `connected` for a successfully opened HLOG file session.
10. Do not treat EOF as a transport failure for file sessions.
11. Do not discard the entire HLOG file because its tail is truncated.
12. Do not emit raw TX or allow send operations for file sessions.
13. Do not encode HLOG-specific plotting behavior inside `PlotPanel` or `PlotChartPanel`.
14. Do not broaden scope into Phase 8 remote MAVLink log catalog/download work.
15. Do not remove any legacy MAVLink or bootloader path in this phase.

## 5. Non-goals

The following are explicitly out of scope for Phase 7.

- MAVLink SD log listing UI
- MAVLink SD log download UI
- remote-log retry/resume UX
- HLOG file deletion
- binary export / re-save of parsed logs
- live tail-follow of a growing log file
- non-HLOG file parsers
- protocol auto-detection for arbitrary files
- multi-file batch import
- flight-path map rendering for HLOG sessions
- custom units or engineering conversions not explicitly guaranteed by the HLOG format source

Do not expand scope into any of these items.

## 6. Files to Add

Required backend additions:

- `src-tauri/src/transport/file.rs`
- `src-tauri/src/protocol/hlog.rs`

Recommended frontend additions:

- `src/components/session/OpenHlogButton.tsx`
- `src/components/session/FileSessionBadge.tsx`

Optional additions, only if they materially improve clarity:

- `src/components/session/fileSessionHelpers.ts`
- backend test fixtures under a dedicated HLOG fixture directory

## 7. Files to Modify

Required backend modifications:

- `src-tauri/src/transport/mod.rs`
- `src-tauri/src/protocol/mod.rs`
- `src-tauri/src/protocol/registry.rs`
- `src-tauri/src/session/manager.rs`
- possibly `src-tauri/src/session/types.rs` if an explicit file-status metadata type is added

Required frontend/store modifications:

- `src/components/session/SessionSidebar.tsx`
- `src/components/session/SessionToolbar.tsx`
- `src/components/session/SessionCreateDialog.tsx`
- `src/store/useSessionStore.ts`

Possible frontend modifications, only if needed:

- `src/services/SessionBridge.ts`
- `src/components/session/SendPanel.tsx`

No changes are expected in:

- `PlotPanel.tsx`
- `PlotChartPanel.tsx`
- `DecodedMessagesPanel.tsx`

If the implementing agent discovers a real contract gap in those components, document it explicitly instead of casually broadening scope.

## 8. Existing Contracts That Phase 7 May Assume

Phase 7 may assume the following contracts already exist.

### 8.1 Existing type surface already includes file+hlog concepts

Current repo already has:

- backend `TransportConfig::File { path, read_only }`
- backend `ParserConfig::Hlog`
- frontend `TransportConfig = { kind: 'file', path, readOnly }`
- frontend `ParserConfig = { id: 'hlog' }`

These are placeholders today.  
Phase 7 must make them functional.

### 8.2 Plot path is already prepared for file sessions

Current repo already routes file sessions to source-relative plotting:

- `PlotPanel` chooses `timelineMode = 'source-relative'` when `transport.kind === 'file'`

This must remain true.

### 8.3 Send path is already prepared for read-only file sessions

Current repo already disables `SendPanel` for file transport.

Phase 7 may refine the UX, but it must not remove that protection.

### 8.4 Native file dialog support already exists

Frontend dependencies already include `@tauri-apps/plugin-dialog`.  
Phase 7 should reuse that rather than inventing a custom backend file-picker command.

## 9. Required Session Configuration Rules

Phase 7 must enforce these configuration invariants.

1. `transport.kind === 'file'` requires `parser.id === 'hlog'`
2. `parser.id === 'hlog'` requires `transport.kind === 'file'`
3. `transport.kind === 'file'` requires `readOnly === true`

These rules must be enforced in backend validation, not only in the frontend form.

Acceptable validation locations:

- `create_session`
- `update_session`
- a shared validation helper used by both

Do not rely only on UI constraints for these invariants.

## 10. Required File-Session Runtime Architecture

## 10.1 File session status lifecycle

HLOG file sessions must use this exact runtime lifecycle:

1. `idle`
2. `loading`
3. `ready`
4. `disconnecting`
5. `idle`

Required rules:

- do not emit `connecting`
- do not emit `connected`
- emit `error` only for actual open/parse failure
- after a successful parse, remain in `ready` until the user closes the file session

Reason:

- `connected` would incorrectly stamp `sessionStartedAtMs` for a file session
- file sessions are finite, read-only sources, not live links

## 10.2 File-session worker behavior

Phase 7 must add an explicit finite-source session path.  
The implementation must not pretend a file transport is an endless live socket.

Required behavior:

1. Open the file path.
2. Emit `loading`.
3. Stream file bytes through the `hlog` protocol adapter in chunks.
4. When EOF is reached, finalize the parser explicitly.
5. If parsing succeeded:
   - emit any remaining protocol output
   - emit `ready`
   - keep the session open in a command-waiting state until the user closes it
6. If parsing failed before any usable prefix exists:
   - emit `error`
   - do not emit `ready`

The worker must continue to accept `disconnect` while in `ready`.

## 10.3 Required protocol-adapter finalization hook

The current `ProtocolAdapter` contract is not sufficient for HLOG finalization because HLOG must distinguish:

- complete file
- valid partial prefix
- invalid file

Therefore Phase 7 must extend the protocol adapter contract with an explicit end-of-input hook.

One acceptable shape is:

```rust
enum InputCompleteness {
    Complete,
    Partial,
}

struct InputCloseOutput {
    output: ProtocolOutput,
    completeness: InputCompleteness,
}

trait ProtocolAdapter {
    fn on_input_closed(&mut self) -> Result<InputCloseOutput, String> { ... }
}
```

Equivalent names are acceptable, but all three concepts must exist:

1. final parser hook
2. remaining output
3. complete-vs-partial result

The file-session worker must use that result to emit the final `ready` state message.

## 10.4 Required final `ready` message contract

When an HLOG file session reaches `ready`, `SessionStatusEvent.message` must be set to one of:

- `"complete"`
- `"partial"`

This is the required contract for the frontend “complete vs partial” indicator.

If the parse fails:

- use `SessionStatus::Error`
- put the human-readable failure reason in `message`

## 11. Required Store Contract for File Sessions

Phase 7 must extend `useSessionStore` just enough to represent file-session runtime correctly.

## 11.1 Required status-message retention

The store must retain the latest non-null session status message per session id.

Required use cases:

- file session `ready` message:
  - `complete`
  - `partial`
- session `error` message

An explicit `sessionStatusMessageById` map is acceptable and recommended.

## 11.2 Required status application rules

`applySessionStatus` must satisfy these rules after Phase 7.

1. Clear buffered channel samples when status becomes:
   - `connecting`
   - `loading`
2. Set `sessionStartedAtMs` only when status becomes `connected`
3. Never set `sessionStartedAtMs` when status becomes `ready`
4. Clear `workspaceError` when status becomes:
   - `connected`
   - `ready`
   - `idle`
5. Preserve `sessionStartedAtMs === 0` for file sessions

This is required so HLOG plots remain source-relative.

## 12. Required HLOG Parser Contract

## 12.1 File-format rules

The HLOG parser must follow the repository’s authoritative format source:

- [hlog解析方式.md](./hlog解析方式.md)

The required format rules are:

1. little-endian
2. file header size = 32 bytes
3. required header fields:
   - `magic = "HLOG"`
   - `version = 1`
   - `header_size = 32`
   - `record_header_size = 8`
4. parse records from offset `32`
5. each record header is:
   - `type: uint16`
   - `length: uint16`
   - `time_ms: uint32`

## 12.2 Invalid-vs-partial classification rules

Phase 7 must classify files using these exact rules.

### Invalid file

Treat the file as invalid and fail the session if:

1. file size `< 32`
2. `magic != "HLOG"`
3. `version != 1`
4. `header_size != 32`
5. `record_header_size != 8`

These are hard failures.  
Do not emit `ready`.

### Partial but usable file

Treat the file as `partial` but usable if the header is valid and parsing stops because:

1. fewer than 8 bytes remain for the next record header
2. record header is complete but payload extends beyond file size
3. `type = 10` and `length != 312`
4. an unknown record type claims a payload that extends beyond file size

In these cases:

- keep all previously parsed valid records
- emit `ready` with `message = "partial"`

### Complete file

Treat the file as `complete` if parsing reaches EOF cleanly without any of the partial conditions above.

In this case:

- emit `ready` with `message = "complete"`

## 12.3 Known record types for Phase 7

Phase 7 only needs to understand these record types:

- `type = 1` → schema record
- `type = 10` → `flight_sample`

Unknown record types:

- may be skipped if their payload stays in bounds
- must not make the file invalid by themselves

## 12.4 Required decoded output

The HLOG parser must emit decoded messages with these exact message names:

- `hlog.schema`
- `hlog.flight_sample`

Required `messageKey` rules:

- all schema records use `messageKey = "hlog.schema"`
- all flight-sample records use `messageKey = "hlog.flight_sample"`

This means the generic decoded panel will group HLOG records by record type, which is acceptable and intended.

## 12.5 Required decoded field contract

### Schema record

Emit one decoded message:

- `messageName = "hlog.schema"`
- one string field:
  - `key = "schema"`
  - `value = ASCII text with trailing '\0' removed if present`

### Flight-sample record

Emit one decoded message:

- `messageName = "hlog.flight_sample"`
- `timestampMs = record.time_ms`

Required field structure:

- emit `DecodedField::Number` fields in the exact binary layout order
- use flattened field keys without the `hlog.flight_sample.` prefix

Examples:

- `desired_pos.0`
- `desired_pos.1`
- `desired_quat.3`
- `state_euler.2`
- `motors.3`
- `rc_mode`
- `arm`

Do not collapse the record into one opaque string.

Do not reorder fields alphabetically.

## 12.6 Required channel contract

The HLOG parser must emit numeric channels for:

- every `float` in `flight_sample`
- every scalar `uint8` in `flight_sample`

Required channel-key rules:

- prefix all HLOG numeric channels with `hlog.flight_sample.`
- append the same flattened field key used by the decoded sample record

Examples:

- `hlog.flight_sample.desired_pos.0`
- `hlog.flight_sample.state_pos.2`
- `hlog.flight_sample.state_euler.1`
- `hlog.flight_sample.rc_mode`
- `hlog.flight_sample.signal_lost`

Required channel descriptor rules:

1. `displayName` should omit the `hlog.flight_sample.` prefix for readability
2. `sourceMessageName = "hlog.flight_sample"`
3. `sourceFieldKey` equals the flattened field key
4. no unit is required in Phase 7 unless the format source explicitly guarantees one

## 12.7 Required timestamp contract

For every emitted HLOG `ChannelSample`:

- `timestampMs = record.time_ms`

Do not convert this to Unix epoch time.  
Do not add `Date.now()`.  
Do not offset it by file-open time.

## 13. Required UX Contract

## 13.1 Primary local-open entry path

Phase 7 must add one explicit user-visible “Open HLOG” action in the session shell.

Required placement:

- `SessionSidebar`

The exact pixel layout is flexible, but the action must be clearly discoverable without opening the legacy UI.

## 13.2 Required open flow

The local-open flow must perform these steps:

1. open native file dialog filtered to `.hlog`
2. if the user cancels, do nothing
3. if a file is chosen:
   - create a new session config
   - `transport.kind = "file"`
   - `transport.path = chosen path`
   - `transport.readOnly = true`
   - `parser.id = "hlog"`
   - `name = basename(path)` is recommended
4. add the session definition
5. activate the new session
6. immediately open/connect the file session

This must be one workflow.  
Do not require the user to create the session first and then separately find and press `Connect`.

## 13.3 Required create/edit dialog behavior

The session create/edit dialog must become safe for file sessions.

Minimum required behavior:

1. if editing an existing file session, the dialog must render its config correctly
2. `buildTransport()` must support `kind: 'file'`
3. if `transport.kind === 'file'`, the UI must display the file path
4. if `transport.kind === 'file'`, parser selection must be constrained to `hlog`

Optional:

- allow manual file-session creation from the dialog with a Browse button

This is not the primary open UX, but the dialog must not corrupt file sessions.

## 13.4 Required toolbar behavior for file sessions

`SessionToolbar` must stop using live-link wording for file sessions.

Required button semantics:

- file session + `idle` or `error` → show `Open`
- file session + `loading` → show `Opening...`
- file session + `ready` → show `Close`

Required additional indicators:

- read-only badge or text
- completeness indicator from final ready message:
  - `COMPLETE`
  - `PARTIAL`

The completeness indicator may live in the toolbar and does not need to be repeated in the sidebar.

## 13.5 Required session-sidebar behavior

The sidebar must remain generic, but for file sessions it must at minimum show:

- session name
- transport kind as `FILE`
- parser as `HLOG`
- runtime status color/state

An additional file icon or read-only hint is acceptable but not required.

## 13.6 Raw / Send / Decoded / Plot behavior for file sessions

### Raw

No raw frame synthesis is required in Phase 7.

Acceptable Phase 7 behavior:

- raw console remains empty for HLOG file sessions

Do not treat that as a bug in this phase.

### Send

The send panel must remain disabled for file transport.  
If any backend send path is hit anyway, it must reject cleanly.

### Decoded

Decoded panel must work unchanged against HLOG decoded messages.

### Plot

Plot panel must work unchanged against HLOG numeric channels and source-relative timestamps.

## 14. Task Breakdown

## Task 7.1 — Validate and freeze the file+hlog contract

Before writing code, verify the current repo still matches these assumptions.

Required checks:

1. `TransportConfig::File` and frontend file transport types already exist
2. `ParserConfig::Hlog` and frontend hlog parser types already exist
3. `PlotPanel` still selects `source-relative` for file transport
4. `SendPanel` still disables file transport
5. backend parser registry still does not expose `hlog`
6. backend `open_transport()` still does not implement file

If any of these assumptions are false, repair the contract first before proceeding.

## Task 7.2 — Implement backend config validation for file+hlog invariants

Add one shared validation helper for `SessionConfig`.

Required rules:

- file requires hlog
- hlog requires file
- file requires read-only

Use the same validation in:

- `create_session`
- `update_session`

Do not duplicate validation logic in multiple unrelated places.

## Task 7.3 — Add finite-source file runtime path

Implement the backend file-session runtime behavior.

Required work:

1. add `transport/file.rs`
2. update `transport/mod.rs`
3. add file-session specific connect/open behavior in `session/manager.rs`
4. add explicit end-of-input parser finalization support

Required runtime behavior:

- emit `loading`
- parse file bytes incrementally
- finalize at EOF
- emit `ready` with `complete` or `partial`
- remain open until user closes

## Task 7.4 — Implement `hlog` parser

Add `src-tauri/src/protocol/hlog.rs`.

Required parser responsibilities:

1. parse HLOG header
2. parse records incrementally
3. emit schema decoded messages
4. emit flight-sample decoded messages
5. emit channel descriptors
6. emit channel samples
7. classify complete vs partial vs invalid on input close

Recommended internal structure:

- explicit parser state machine
- buffered byte accumulation
- helper to parse one full record at a time
- helper to emit one flight-sample record in binary layout order

## Task 7.5 — Register `hlog` parser

Update the parser registry.

Required descriptor:

- `id = "hlog"`
- `displayName = "HLOG"`
- `decodedView = true`
- `numericChannels = true`
- `protocolPanel = null`
- `txTemplates = false`

Update `create_parser("hlog")` accordingly.

## Task 7.6 — Add primary “Open HLOG” frontend flow

Add the direct local-open entry in the session shell.

Required work:

1. add native file open using dialog plugin
2. create session definition programmatically
3. add it to backend + store
4. activate it
5. call `connectSession`

Required failure behavior:

- cancel → silent no-op
- create/open error → visible error to the user

## Task 7.7 — Make toolbar and dialog file-session aware

Update frontend shell components for file-session semantics.

Required work:

1. `SessionToolbar`
   - use Open/Opening/Close labels for file sessions
   - show read-only hint
   - show COMPLETE/PARTIAL badge
2. `SessionCreateDialog`
   - safely render file sessions
   - support `buildTransport()` for file
   - constrain parser to hlog for file transport
3. `useSessionStore`
   - retain status messages
   - clear samples on `loading`
   - preserve `sessionStartedAtMs = 0` for file sessions

## Task 7.8 — Verification and polish pass

Before declaring Phase 7 complete, perform one focused pass for the following.

Required checks:

1. file sessions never emit `connected`
2. file sessions reach `ready`
3. `ready.message` is `complete` or `partial`
4. `sessionStartedAtMs` remains `0` for file sessions
5. HLOG channels appear under `hlog.flight_sample.*`
6. `SendPanel` remains read-only for file sessions
7. invalid headers fail cleanly
8. truncated tails still expose valid prefix data
9. build, typecheck, cargo check, and cargo test all pass

## 15. Rejection Criteria

Phase 7 must be considered incorrect if any of the following is true.

- local `.hlog` open still requires the legacy UI path
- file sessions still show `Connect` / `Disconnect` wording as if they were live links
- file sessions emit `connected`
- file sessions stamp `sessionStartedAtMs` like live sessions
- HLOG timestamps are converted to overlay-open time or Unix time
- invalid HLOG headers are treated as successful `ready` sessions
- truncated HLOG tails cause the whole file to be discarded
- HLOG numeric channels are not exposed through the generic plot path
- HLOG data is plotted through a special-case MAVLink or protocol panel
- parser allows `hlog` on serial/tcp/udp transport
- parser allows `file` with `raw` or `mavlink`
- UI does not indicate `complete` vs `partial`

## 16. Verification Procedure

Run all required checks.

### 16.1 Automated checks

- `cargo check`
- `cargo test`
- `npm run typecheck`
- `npm run build`

### 16.2 Manual verification

Required sequence:

1. Open the new workspace path.
2. Use the new `Open HLOG` action.
3. Select a valid `.hlog` file.
4. Confirm a file session is created and activated.
5. Confirm status goes to `loading` and then `ready`.
6. Confirm toolbar shows read-only state.
7. Confirm toolbar shows `COMPLETE` or `PARTIAL`.
8. Open `Decoded`.
9. Confirm `hlog.schema` and `hlog.flight_sample` records are visible.
10. Open `Plot`.
11. Confirm HLOG channels appear under `hlog.flight_sample.*`.
12. Plot `hlog.flight_sample.state_pos.0`.
13. Plot at least one second channel at the same time.
14. Confirm X values are source-relative from HLOG `time_ms`.
15. Open `Send` and confirm it remains read-only.
16. Close the file session and confirm it returns to `idle`.
17. Reopen the same file session and confirm old HLOG samples do not leak across openings.
18. Open a truncated-tail HLOG file and confirm valid prefix data still renders with `PARTIAL`.
19. Open an invalid-header file and confirm a clean error path without a false `ready`.

## 17. Phase 7 Exit Constraint

Do not start Phase 8 until local HLOG open, partial-prefix handling, decoded inspection, and generic plotting all work end-to-end.
