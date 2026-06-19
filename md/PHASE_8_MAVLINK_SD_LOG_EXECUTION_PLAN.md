# Phase 8 MAVLink SD Log Authoritative Execution Plan

Status: authoritative execution plan  
Document type: how-to / implementation specification  
Audience: engineer or coding agent implementing Phase 8  
Goal: add remote MAVLink SD-log catalog, offset-based download, and open-downloaded-HLOG workflow inside the new session workspace  
Scope: live MAVLink sessions only; protocol-panel SD-log browser UI; backend catalog/download state machine; downloaded-log handoff into the Phase 7 `file + hlog` flow

Primary references:

- [DATA_WORKSPACE_REFACTOR_SPEC.md](./DATA_WORKSPACE_REFACTOR_SPEC.md)
- [hlog解析方式.md](./hlog解析方式.md)
- [PHASE_6_MAVLINK_PROTOCOL_PANEL_EXECUTION_PLAN.md](./PHASE_6_MAVLINK_PROTOCOL_PANEL_EXECUTION_PLAN.md)
- [PHASE_7_HLOG_FILE_SESSION_EXECUTION_PLAN.md](./PHASE_7_HLOG_FILE_SESSION_EXECUTION_PLAN.md)

## 1. Purpose

Phase 6 made the new workspace usable for live MAVLink flight operations.  
Phase 7 made the workspace usable for local HLOG inspection and plotting.  
Phase 8 connects those two paths by letting a live MAVLink session fetch SD-card logs from the vehicle and open the downloaded result as a normal HLOG file session.

After Phase 8, a user must be able to:

- refresh the remote SD-log catalog from a live MAVLink target
- see discovered logs even when ids are sparse or non-contiguous
- download a selected log with visible progress
- recover from missing ranges by retrying by offset
- save both complete and partial downloads to disk
- open the saved result immediately as a Phase 7 `file + hlog` session

This phase finishes the remote-log retrieval path.  
It does not yet remove the legacy UI path. That remains Phase 9 work.

## 2. Preconditions

Do not start Phase 8 work until all of the following are true.

1. Phase 6 is complete and accepted.
2. Phase 7 is complete and accepted.
3. Local `file + hlog` session open already works end-to-end.
4. The MAVLink protocol panel already exists and remains reachable through the generic `Protocol` tab.
5. The generic session command path already exists through `send_session_protocol_command`.
6. The current repo already includes placeholder remote-log payload types in:
   - backend `src-tauri/src/session/types.rs`
   - frontend `src/services/SessionBridge.ts`
7. `npm run typecheck` passes before Phase 8 changes begin.
8. `npm run build` passes before Phase 8 changes begin.
9. `cargo check` passes before Phase 8 changes begin.
10. `cargo test` passes before Phase 8 changes begin.

## 3. Definition of Done

Phase 8 is complete only when every item below is true.

1. A live MAVLink session can request the remote SD-log catalog from the new workspace.
2. The UI shows discovered log entries without assuming contiguous ids.
3. Catalog refresh waits for an observed HEARTBEAT before it sends log requests.
4. A selected remote log can be downloaded through the new workspace.
5. Download reassembly is by `ofs`, not by packet arrival order.
6. Missing ranges are retried after timeout.
7. Invalid `LOG_DATA.count > 90` packets are ignored.
8. `LOG_REQUEST_END` is sent on complete, cancel, and abort.
9. A complete transfer is saved as a normal `.hlog` file.
10. An incomplete but usable transfer is saved as a partial `.hlog` file.
11. A completed or partial saved file can be opened immediately as a Phase 7 file session.
12. Remote-log behavior does not break generic decoded, plot, or flight-panel behavior for live MAVLink sessions.

## 4. Hard Rules

The implementing agent must follow all of these rules.

1. Do not add any new full-screen overlay.
2. Do not create a second special log-view path outside the session workspace.
3. The SD-log browser must live inside the MAVLink protocol panel.
4. Do not bypass the existing generic `send_session_protocol_command` architecture by inventing a separate frontend command path for MAVLink UI actions.
5. Do not assume remote log ids are contiguous.
6. Do not append log bytes in receive order; reassembly must be by `ofs`.
7. Do not discard a valid partial download just because the transfer could not finish.
8. Do not auto-open a downloaded log without an explicit user action.
9. Do not create a special-case viewer for downloaded logs; opening a downloaded log must reuse Phase 7 `file + hlog`.
10. Do not add remote log deletion (`LOG_ERASE`) in this phase.
11. Do not add a multi-download queue in this phase.
12. Do not broaden scope into cutover, legacy removal, or bootloader changes.

## 5. Non-goals

The following are explicitly out of scope for Phase 8.

- `LOG_ERASE` / deleting remote logs
- background auto-refresh of the catalog
- concurrent downloads within one session
- persisted download resume across app restarts
- custom save-path picker UI
- automatic download on connect
- automatic open on download completion
- streaming partially downloaded HLOG data directly into plot before a file session is opened
- support for non-MAVLink remote log transports

Do not expand scope into any of these items.

## 6. Files to Add

Required frontend additions:

- `src/components/session/mavlink/MavlinkLogBrowserPanel.tsx`

Optional additions, only if they materially improve clarity:

- `src/components/session/mavlink/RemoteLogRow.tsx`
- `src/components/session/openDownloadedHlog.ts`
- `src-tauri/src/protocol/mavlink_remote_log.rs`

If the remote-log state machine is extracted into a helper Rust file, it must remain internal to the MAVLink protocol implementation rather than becoming a generic session subsystem.

## 7. Files to Modify

Required backend modifications:

- `src-tauri/src/protocol/mod.rs`
- `src-tauri/src/protocol/mavlink.rs`
- `src-tauri/src/session/manager.rs`
- `src-tauri/src/lib.rs` only if command registration or app-path wiring requires it
- `src-tauri/src/session/types.rs` only if the current remote-log payload contract is insufficient

Required frontend/store modifications:

- `src/components/session/mavlink/MavlinkFlightPanel.tsx`
- `src/services/SessionBridge.ts`
- `src/store/useSessionStore.ts`

Possible frontend modifications, only if needed:

- `src/components/session/OpenHlogButton.tsx`
- `src/components/session/SessionToolbar.tsx`
- `src/components/session/SessionSidebar.tsx`

No changes are expected in:

- `PlotPanel.tsx`
- `PlotChartPanel.tsx`
- `DecodedMessagesPanel.tsx`

If the implementing agent discovers a real contract gap in those components, document it explicitly instead of casually broadening scope.

## 8. Existing Contracts That Phase 8 May Assume

Phase 8 may assume the following contracts already exist.

### 8.1 Phase 7 HLOG open path already exists

The repo already supports:

- local `.hlog` file open from the sidebar
- `file + hlog` validation in backend session creation
- source-relative HLOG plotting
- complete-vs-partial HLOG session status

Phase 8 must reuse that path.  
Downloaded logs are not a new file format or a new session type.

### 8.2 Remote-log payload types already exist

Current repo already declares:

- backend `RemoteLogEntry`
- backend `RemoteLogDownloadProgress`
- frontend `RemoteLogEntry`
- frontend `RemoteLogDownloadProgress`

These are placeholders today.  
Phase 8 must make them live and authoritative.

### 8.3 MAVLink protocol panel host already exists

The MAVLink parser already advertises:

- `protocolPanel = "mavlink-flight"`

Phase 8 must extend that panel, not replace it with a separate host id.

### 8.4 Generic protocol command path already exists

Current repo already routes MAVLink UI actions through:

- frontend `sendSessionProtocolCommand`
- backend `send_session_protocol_command`
- parser `build_tx(...)`

Phase 8 must keep remote-log actions inside that same architecture.

## 9. Required Command Contract

Phase 8 must continue to use the generic protocol-command path.  
Do not add separate top-level Tauri commands such as `refresh_session_remote_logs` or `download_session_remote_log`.

Required new protocol command ids:

- `mavlink.logs.refresh`
- `mavlink.logs.download`
- `mavlink.logs.cancel`

Required payload rules:

- `mavlink.logs.refresh`
  - no payload required
- `mavlink.logs.download`
  - payload must contain `logId: number`
- `mavlink.logs.cancel`
  - payload may be omitted
  - it always cancels the currently active download job for that session

Invalid-state rules:

- if the session is not a live MAVLink session, reject the command
- if no MAVLink HEARTBEAT target has been observed yet, reject `refresh` and `download`
- if a download is already active, reject a second `download`
- if `cancel` is requested with no active download, reject cleanly

The frontend may add convenience wrappers in `SessionBridge.ts`, but those wrappers must still call `sendSessionProtocolCommand`.

## 10. Required Protocol/Worker Architecture

## 10.1 Protocol output must carry remote-log events

Phase 8 must extend the generic protocol output contract so the MAVLink adapter can emit remote-log state through the same worker pipeline that already carries decoded data and channels.

One acceptable shape is to extend `ProtocolOutput` with:

- `remote_log_catalog: Vec<RemoteLogEntry>`
- `remote_log_progress: Vec<RemoteLogDownloadProgress>`

Equivalent field names are acceptable, but both concepts must exist:

1. catalog snapshot output
2. download progress output

The live session worker must emit these through dedicated frontend event names:

- `session-remote-log-catalog`
- `session-remote-log-download-progress`

## 10.2 Live worker must expose a timer/idle hook

Catalog completion and missing-range retries cannot depend only on incoming MAVLink frames.  
Therefore Phase 8 must extend the protocol adapter contract with a timer-style hook called regularly by the live worker loop.

One acceptable shape is:

```rust
trait ProtocolAdapter {
    fn on_idle(&mut self, timestamp_ms: u64) -> ProtocolOutput {
        ProtocolOutput::new()
    }
}
```

Equivalent names are acceptable.  
The requirement is that the live worker can periodically ask the parser to:

- detect catalog inactivity timeout
- detect download stall timeout
- emit retry requests
- emit listing / retrying / terminal progress state changes

The file-session worker does not need to use this hook.

## 10.3 MAVLink runtime context may include a download directory

The MAVLink adapter needs a deterministic location to save downloaded files.

Phase 8 may extend parser construction so the MAVLink adapter receives a per-session download root, for example:

- `<app_local_data_dir>/remote-logs/<sessionId>/`

Raw and HLOG parsers may ignore this runtime context.

If parser-construction context is added, it must remain narrowly scoped to actual runtime needs rather than becoming a generic dependency bag.

## 11. Required MAVLink Remote-Log State Machine

## 11.1 Target identity and heartbeat gating

The remote-log path must not send requests blindly.

Required rules:

1. The MAVLink adapter must track the latest observed HEARTBEAT source.
2. `refresh` and `download` are disabled until at least one target HEARTBEAT has been observed.
3. `target_system` must come from the observed HEARTBEAT system id.
4. `target_component` for log requests must use `0` in Phase 8.

Reason:

- `hlog解析方式.md` explicitly allows `target_component = 0 或 254`
- using `0` avoids overfitting to one heartbeat component id
- this phase does not need a separate user-configurable target-component UI

Do not hard-code `system_id = 1` or `component_id = 254` in command generation.  
Those values remain current hardware defaults, not Phase 8 code constants.

## 11.2 Catalog refresh workflow

When the user triggers `mavlink.logs.refresh`, the MAVLink adapter must:

1. reject the request if no HEARTBEAT target is known
2. clear any previous catalog snapshot for that session
3. enter catalog-refresh state
4. send one `LOG_REQUEST_LIST` with:
   - `start = 0`
   - `end = 0xFFFF`
   - `target_system = observed heartbeat system id`
   - `target_component = 0`

Required `LOG_ENTRY` handling:

1. collect entries by `id`, not by list position
2. if duplicate `id` values arrive, the latest entry replaces the earlier one
3. derive `file_name` as `LOG%05d.hlog` from `id`
4. keep `num_logs` and `last_log_num` from the message payload
5. sort the emitted snapshot by `log_id` descending before sending it to the frontend

Catalog completion must be determined by one of:

1. receiving `num_logs` distinct ids
2. receiving an explicit empty-catalog entry with:
   - `num_logs = 0`
   - `size = 0`
3. receiving no new `LOG_ENTRY` for 500-1000 ms after at least one valid entry

Required timeout choice for Phase 8:

- use one concrete inactivity timeout in the range above
- recommended default: `750 ms`

If no entries arrive and no explicit empty-catalog entry is seen before timeout, treat the refresh as an error, not as an empty catalog.

## 11.3 Catalog event contract

Catalog events sent to the frontend must be full snapshots, not deltas.

Required rules:

1. every `session-remote-log-catalog` event payload is the full current catalog for that session
2. store application replaces the session catalog rather than merging deltas
3. an empty catalog must be represented by an empty array after a successful empty response

This contract makes retry, duplicate ids, and refresh replacement unambiguous.

## 11.4 Download start workflow

When the user triggers `mavlink.logs.download` for one log id, the MAVLink adapter must:

1. reject the request if no HEARTBEAT target is known
2. reject the request if a download is already active for that session
3. look up the selected log in the current catalog snapshot
4. allocate an in-memory reassembly buffer sized from `RemoteLogEntry.size_bytes`
5. initialize full-file missing coverage `[0, size)`
6. enter active download state
7. send one initial `LOG_REQUEST_DATA` with:
   - `id = selected log id`
   - `ofs = 0`
   - `count = size_bytes`

Phase 8 supports one active download per session only.

## 11.5 Required `LOG_DATA` handling

For every received `LOG_DATA` message for the active log:

1. ignore packets whose `id` does not match the active job
2. if `count == 0`, treat this as end-of-current-transfer-attempt
3. if `count > 90`, ignore the packet and log a warning
4. if `ofs >= expected_size_bytes`, ignore the packet and log a warning
5. if `ofs + count > expected_size_bytes`, clamp the write to the advertised file size and log a warning
6. write bytes into the reassembly buffer by `ofs`
7. update missing ranges from the actual covered byte interval
8. update `received_size_bytes` from unique covered bytes, not from packet count
9. update `last_progress_at_ms` whenever new unique bytes are filled

Do not append bytes in the order they arrive.  
Do not assume the first packet has `ofs = 0`.  
Do not assume packets arrive in order.

## 11.6 Missing-range retry workflow

The downloader must retry missing ranges after timeout.

Required rules:

1. maintain missing ranges as disjoint `[start, end)` intervals
2. if no new unique bytes arrive for the chosen stall timeout, select the earliest missing range
3. send one retry `LOG_REQUEST_DATA` for that missing range:
   - `ofs = missing.start`
   - `count = missing.end - missing.start`
4. emit progress state `retrying` while waiting for retry data
5. return to `downloading` when new matching data arrives

Required timeout choice for Phase 8:

- use one concrete stall timeout
- recommended default: `1000 ms`

Required retry budget:

- use one explicit global retry-round budget
- recommended default: `5` no-progress retry rounds per job

If the retry budget is exhausted and bytes are still missing:

- stop the job
- save a partial file
- emit terminal state `partial`

## 11.7 Required terminal classification

At the end of a download job, classify the result as follows.

### Complete

Use terminal state `complete` only when:

- the full advertised byte range `[0, size)` has been received

In this case:

- save `LOG00003.hlog`
- emit `localPath`
- send `LOG_REQUEST_END`

### Partial

Use terminal state `partial` when:

- at least one byte was received
- the transfer cannot be completed after retries, timeout handling, or non-fatal abort

In this case:

- save `LOG00003.partial.hlog`
- emit `localPath`
- send `LOG_REQUEST_END`

### Cancelled

Use terminal state `cancelled` when:

- the user explicitly cancels the active download

In this case:

- if at least one byte was received, save `LOG00003.partial.hlog`
- include `localPath` when such a file exists
- send `LOG_REQUEST_END`

### Error

Use terminal state `error` only when:

- the job cannot start
- the job fails before any meaningful bytes are received
- the target immediately returns an invalid/empty transfer for the selected offset and no usable prefix exists

In this case:

- no openable file is required
- `localPath` may be omitted
- send `LOG_REQUEST_END` when a remote transfer had actually started

## 11.8 Required save-path contract

Downloaded files must be saved to a deterministic backend-managed directory.

Required path pattern:

- base directory: app local data directory
- per-session subdirectory: `remote-logs/<sessionId>/`

Required file naming:

- complete: `LOG00003.hlog`
- incomplete terminal save: `LOG00003.partial.hlog`

If the same log id is downloaded again for the same session:

- overwrite the prior file for that same terminal class

Do not prompt the user for a save path in Phase 8.

## 12. Required Frontend Bridge and Store Contract

## 12.1 Required frontend bridge additions

`src/services/SessionBridge.ts` must add typed listeners for:

- `onSessionRemoteLogCatalog(...)`
- `onSessionRemoteLogDownloadProgress(...)`

Recommended convenience wrappers:

- `refreshMavlinkRemoteLogs(sessionId)`
- `downloadMavlinkRemoteLog(sessionId, logId)`
- `cancelMavlinkRemoteLogDownload(sessionId)`

These wrappers must internally call `sendSessionProtocolCommand`.

## 12.2 Required store state

`useSessionStore` must add at least:

- `remoteLogCatalogBySession: Record<string, RemoteLogEntry[]>`
- `remoteLogDownloadBySession: Record<string, RemoteLogDownloadProgress | null>`

Equivalent names are acceptable if the ownership and semantics are unchanged.

## 12.3 Required store actions

The store must provide actions to:

- apply a full catalog snapshot
- apply the latest download progress event
- clear remote-log state when a session is removed

Required clearing behavior:

1. clear the catalog snapshot when a new refresh begins
2. clear active download progress when a new download begins
3. clear both catalog and download state when the session definition is removed
4. clear both catalog and download state when a MAVLink live session transitions from `idle` to a fresh `connecting` cycle

Do not let a prior target’s catalog leak into a new connection cycle.

## 13. Required UI Contract

## 13.1 Mavlink protocol panel composition

The existing MAVLink protocol panel must remain the same panel id:

- `mavlink-flight`

Phase 8 must extend it with one SD-log browser sub-panel rather than replacing the entire layout.

Acceptable placements include:

- below the current flight/status cards
- as a lower section in the right column
- as a sub-tab inside the protocol panel

The exact layout is flexible.  
Functional completeness is the requirement.

## 13.2 Required `MavlinkLogBrowserPanel` features

The SD-log browser must provide:

- refresh button
- catalog loading state
- empty-catalog state
- error state
- table or list of discovered logs
- per-log derived file name
- per-log size display
- per-log download action
- active download progress display
- cancel action for active download
- open-downloaded-log action when a local file exists

Required visible columns/fields:

- log id
- file name
- size

Optional but recommended:

- latest terminal state badge
- progress percentage
- received bytes / expected bytes
- missing-range count during retrying

## 13.3 Required interaction rules

The panel must satisfy these rules.

1. Refresh is disabled while catalog listing is already active.
2. Starting a download is disabled while another download is already active for that session.
3. Cancel is shown only when a download is active.
4. Open-downloaded-log is shown only when:
   - `localPath` exists
   - terminal state is one of:
     - `complete`
     - `partial`
     - `cancelled` with saved partial file
5. The panel must clearly distinguish:
   - no target heartbeat yet
   - listing in progress
   - no logs on target
   - active download
   - retrying missing ranges
   - terminal complete / partial / cancelled / error states

## 13.4 Required open-downloaded-log flow

Opening a downloaded log must reuse the same conceptual path as Phase 7 local-open.

Required behavior:

1. derive session name from the downloaded file basename
2. create a new session config with:
   - `transport.kind = 'file'`
   - `transport.readOnly = true`
   - `parser.id = 'hlog'`
3. add and activate the session
4. connect the file session immediately

Do not build a one-off plot-only or decoded-only viewer for downloaded logs.

If a shared helper can remove duplication between:

- sidebar `Open HLOG`
- Phase 8 “Open downloaded log”

then add that helper.

## 14. Required Task Breakdown

## Task 8.1 — Extend generic protocol contracts for remote-log events

Required work:

1. extend `ProtocolOutput` to carry:
   - remote-log catalog snapshots
   - remote-log download progress
2. extend `ProtocolAdapter` with an idle/timer hook for timeout-driven behavior
3. extend the session worker emission path so those outputs reach the frontend through:
   - `session-remote-log-catalog`
   - `session-remote-log-download-progress`

This is foundational work. Do not start UI implementation before this contract exists.

## Task 8.2 — Implement MAVLink catalog state machine

Required work:

1. track observed HEARTBEAT target identity
2. accept `mavlink.logs.refresh`
3. send `LOG_REQUEST_LIST`
4. collect `LOG_ENTRY` by distinct `id`
5. detect completion by:
   - `num_logs` distinct ids
   - explicit empty catalog
   - inactivity timeout after valid entries
6. emit full catalog snapshots to the frontend

## Task 8.3 — Implement MAVLink download state machine

Required work:

1. accept `mavlink.logs.download`
2. allocate reassembly buffer by advertised size
3. send initial `LOG_REQUEST_DATA`
4. write received data by `ofs`
5. ignore invalid `count > 90`
6. maintain missing ranges
7. retry missing ranges on timeout
8. classify terminal state as:
   - complete
   - partial
   - cancelled
   - error
9. send `LOG_REQUEST_END` on complete, cancel, and abort

## Task 8.4 — Save downloads to disk

Required work:

1. choose deterministic per-session save directory under app local data
2. save complete downloads as `.hlog`
3. save incomplete terminal downloads as `.partial.hlog`
4. include `localPath` in terminal progress events when a file exists

## Task 8.5 — Extend bridge and store

Required work:

1. add frontend event listeners for catalog and download progress
2. add store state for:
   - catalog snapshots
   - latest download progress
3. clear stale state on refresh, reconnect, and session removal

## Task 8.6 — Implement `MavlinkLogBrowserPanel`

Required work:

1. render refresh action and listing state
2. render discovered log table
3. render active download progress
4. render cancel action
5. render “open downloaded log” action from `localPath`
6. integrate the panel into `MavlinkFlightPanel`

## Task 8.7 — Verification and polish pass

Before declaring Phase 8 complete, perform one focused pass for the following.

Required checks:

1. remote log requests are blocked until HEARTBEAT is observed
2. catalog refresh handles non-contiguous ids
3. catalog refresh emits an empty list for explicit empty catalog
4. download reassembly is by `ofs`
5. invalid `count > 90` packets are ignored
6. missing ranges are retried after timeout
7. `LOG_REQUEST_END` is sent on complete, cancel, and abort
8. complete downloads save `.hlog`
9. incomplete terminal downloads save `.partial.hlog`
10. saved files open through the existing Phase 7 file-session path
11. `npm run typecheck` passes
12. `npm run build` passes
13. `cargo check` passes
14. `cargo test` passes

## 15. Rejection Criteria

Phase 8 must be considered incorrect if any of the following is true.

- the SD-log browser is implemented as a new overlay instead of inside the protocol panel
- a separate top-level frontend/backend command path is introduced instead of using generic protocol commands
- log ids are treated as contiguous
- downloads are reassembled by receive order rather than `ofs`
- missing-range retry is absent
- partial downloads are discarded instead of saved
- downloaded logs open in a special-case viewer instead of `file + hlog`
- `LOG_REQUEST_END` is not sent on cancel
- the browser can start requesting logs before any HEARTBEAT target is known
- stale catalog data survives a fresh connection cycle

## 16. Manual Verification Procedure

Run this procedure before declaring Phase 8 complete.

1. Connect a MAVLink session to a target with reachable HEARTBEAT.
2. Open the `Protocol` tab.
3. Confirm the SD-log browser is visible inside the MAVLink protocol panel.
4. Before HEARTBEAT arrives, verify refresh/download actions are disabled or reject clearly.
5. After HEARTBEAT arrives, refresh the catalog.
6. Verify discovered logs appear even if ids are sparse.
7. Verify file names display as `LOGxxxxx.hlog`.
8. Start a download for one log.
9. Verify progress updates while data arrives.
10. If possible, force out-of-order packets and verify final file still reconstructs correctly.
11. If possible, simulate a stall and verify the job enters retry behavior.
12. Cancel a download and verify the job terminates cleanly.
13. Verify `LOG_REQUEST_END` is sent on cancel.
14. Complete a full download and verify a `.hlog` file is saved.
15. Open the completed file as a new session and verify Phase 7 decoded/plot behavior still works.
16. Simulate an interrupted transfer that leaves a valid prefix.
17. Verify a `.partial.hlog` file is saved.
18. Open the partial file as a new session and verify:
    - the HLOG session reaches `ready`
    - it reports `PARTIAL`
    - decoded and plot still show valid prefix data

## 17. Phase 8 Exit Constraint

Do not start Phase 9 until remote-log catalog, offset-based download, retry handling, partial-save handling, and open-as-session flows all work end-to-end in the new workspace.
