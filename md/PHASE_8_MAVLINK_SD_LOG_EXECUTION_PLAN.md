# Phase 8 MAVLink SD Log Execution Plan

Status: executable implementation plan  
Scope: remote MAVLink log catalog and download workflow  
Primary references:

- [DATA_WORKSPACE_REFACTOR_SPEC.md](./DATA_WORKSPACE_REFACTOR_SPEC.md)
- [hlog解析方式.md](./hlog解析方式.md)
- [PHASE_6_MAVLINK_PROTOCOL_PANEL_EXECUTION_PLAN.md](./PHASE_6_MAVLINK_PROTOCOL_PANEL_EXECUTION_PLAN.md)
- [PHASE_7_HLOG_FILE_SESSION_EXECUTION_PLAN.md](./PHASE_7_HLOG_FILE_SESSION_EXECUTION_PLAN.md)

## 1. Goal

Allow a live MAVLink session to browse remote SD logs, download a selected `.hlog`, and open it in the workspace as a file session.

## 2. Definition of Done

Phase 8 is complete only when:

1. The MAVLink protocol panel can request the remote log catalog.
2. The UI shows remote log entries without assuming contiguous ids.
3. A selected log can be downloaded with progress.
4. Missing ranges are retried on timeout.
5. Complete and partial downloads are saved to disk.
6. A downloaded log can be opened immediately as an HLOG session.

## 3. Backend Files to Modify

- `src-tauri/src/protocol/mavlink.rs`
- `src-tauri/src/session/manager.rs`
- `src-tauri/src/session/types.rs`
- `src-tauri/src/lib.rs`

## 4. Frontend Files to Add

- `src/components/session/mavlink/MavlinkLogBrowserPanel.tsx`
- optionally `src/components/session/mavlink/RemoteLogRow.tsx`

## 5. Frontend Files to Modify

- `src/components/session/mavlink/MavlinkFlightPanel.tsx` or its container
- `src/components/session/ProtocolPanelHost.tsx`
- `src/services/SessionBridge.ts`
- `src/store/useSessionStore.ts`

## 6. Task Breakdown

## Task 8.1 — Complete backend remote-log types and events

### Required events

- `session-remote-log-catalog`
- `session-remote-log-download-progress`

### Required payloads

Use the shapes defined in the main spec:

- `RemoteLogEntry`
- `RemoteLogDownloadProgress`

## Task 8.2 — Add backend commands

### Required commands

- `refresh_session_remote_logs`
- `download_session_remote_log`
- `cancel_session_remote_log_download`

### Rules

- all commands keyed by `sessionId`
- only valid for MAVLink sessions

## Task 8.3 — Implement MAVLink catalog workflow

### Required protocol behavior

- wait for target heartbeat before requesting logs
- send `LOG_REQUEST_LIST`
- collect distinct `LOG_ENTRY.id`
- stop on `num_logs` distinct ids or timeout window
- treat `num_logs = 0` as empty catalog

## Task 8.4 — Implement download workflow

### Required behavior

- send `LOG_REQUEST_DATA`
- rebuild file by `ofs`
- ignore invalid `count > 90`
- maintain missing ranges
- retry missing ranges after timeout
- send `LOG_REQUEST_END` on finish, cancel, or abort

### Required save behavior

- save complete file
- save partial file if transfer cannot complete

## Task 8.5 — Extend store and bridge

### Required store state

- remote log catalog per session
- active download progress per session

### Required actions

- apply catalog refresh
- apply progress updates
- clear old catalog when appropriate

## Task 8.6 — Implement `MavlinkLogBrowserPanel`

### Required features

- refresh button
- log list table
- size display
- download button
- download progress display
- cancel download button
- open downloaded log button
- empty-state and error-state UI

### Required interaction flow

1. refresh catalog
2. choose log
3. start download
4. observe progress
5. open downloaded log as file session

## 7. Verification

Required checks:

- `cargo check`
- `cargo test`
- `npm run build`
- `npm run typecheck`

Manual verification:

1. Connect a MAVLink session to a target with logs.
2. Refresh the remote log list.
3. Verify non-contiguous ids are shown correctly.
4. Download a selected log.
5. Verify progress updates.
6. Cancel a download and confirm clean termination.
7. Open a completed download as HLOG session.
8. If possible, simulate interrupted transfer and verify partial file save.

## 8. Phase 8 Exit Constraint

Do not start Phase 9 until remote-log catalog, download, and open-as-session flows all work end-to-end.
