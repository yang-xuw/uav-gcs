# Phase 9 Cutover and Cleanup Authoritative Execution Plan

Status: authoritative execution plan  
Document type: how-to / implementation specification  
Audience: engineer or coding agent implementing Phase 9  
Goal: make the new session workspace the only primary product path and remove the legacy MAVLink-global shell safely  
Scope: final cutover, parity audit, frontend cleanup, backend cleanup, and regression verification

Primary references:

- [DATA_WORKSPACE_REFACTOR_SPEC.md](./DATA_WORKSPACE_REFACTOR_SPEC.md)
- [PHASES_2_9_INDEX.md](./PHASES_2_9_INDEX.md)
- [PHASE_6_MAVLINK_PROTOCOL_PANEL_EXECUTION_PLAN.md](./PHASE_6_MAVLINK_PROTOCOL_PANEL_EXECUTION_PLAN.md)
- [PHASE_7_HLOG_FILE_SESSION_EXECUTION_PLAN.md](./PHASE_7_HLOG_FILE_SESSION_EXECUTION_PLAN.md)
- [PHASE_8_MAVLINK_SD_LOG_EXECUTION_PLAN.md](./PHASE_8_MAVLINK_SD_LOG_EXECUTION_PLAN.md)

## 1. Purpose

Phases 2 through 8 built the new session workspace in parallel with the old product shell.

Phase 9 is the first phase that is allowed to:

- make the session workspace the default app path
- remove the legacy MAVLink-only top-level shell
- remove legacy overlay entry points
- remove the legacy global MAVLink state/event pipeline
- reduce the application to one first-class runtime architecture

After Phase 9, the product must have one clear structure:

- one main app shell
- one session sidebar
- one active workspace
- protocol-specific UI inside the workspace
- bootloader as a separate maintenance workflow

There must not still be two competing first-class product paths.

## 2. Current Repo Baseline Before Phase 9

Phase 9 must begin from the actual current state of this repo, not from the earlier design drafts.

At the start of Phase 9, the repo already has:

- generic session creation, update, connect, disconnect, send, and protocol-command flows
- generic workspace tabs for raw, send, decoded, plot, protocol, and logs
- a MAVLink protocol panel inside the workspace
- HLOG file sessions
- MAVLink remote SD-log download and open-as-HLOG flow
- bootloader workflow

At the start of Phase 9, the repo still also has a legacy app path in parallel:

- `src/App.tsx` still contains a `workspaceMode` split between:
  - a new workspace shell
  - a legacy MAVLink-global shell
- the legacy shell still owns:
  - old serial/TCP connect controls
  - legacy top-level HUD
  - legacy top-level map
  - legacy top-level command card
  - legacy log panel
  - `MavlinkInspector` overlay entry
  - `TelemetryPlot` overlay entry
- the legacy path still depends on:
  - `src/services/TauriBridge.ts`
  - `src/store/useUavStore.ts`
  - `src/services/TelemetryBuffer.ts`
  - `src-tauri/src/mavlink_service.rs`
  - legacy Tauri commands/events registered in `src-tauri/src/lib.rs`

Phase 9 must remove this dual-path state cleanly.

## 3. Preconditions

Do not start Phase 9 work until all of the following are true.

1. Phase 6 is complete and accepted.
2. Phase 7 is complete and accepted.
3. Phase 8 is complete and accepted.
4. The workspace path is already practically usable for:
   - raw live sessions
   - MAVLink live sessions
   - HLOG file sessions
   - MAVLink remote-log download -> open HLOG
   - bootloader entry
5. There is no known blank-screen or selection-destroys-layout blocker left in the workspace path.
6. `npm run typecheck` passes before Phase 9 changes begin.
7. `npm run build` passes before Phase 9 changes begin.
8. `cargo check` passes before Phase 9 changes begin.
9. `cargo test` passes before Phase 9 changes begin.
10. `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --all-features -- -D warnings` passes before Phase 9 changes begin.

## 4. Definition of Done

Phase 9 is complete only when every item below is true.

1. The application opens directly into the new session workspace shell.
2. `workspaceMode` and the legacy shell split are removed.
3. The product no longer exposes primary entry points for:
   - `MavlinkInspector`
   - `TelemetryPlot`
   - old top-level MAVLink connect controls
4. All practical workflows are reachable from the session workspace path:
   - serial/TCP/UDP live session
   - raw RX/TX
   - decoded view
   - generic plot
   - MAVLink protocol panel
   - HLOG file open
   - remote SD-log download and open
   - bootloader
5. The main product flow no longer depends on `useUavStore`.
6. The main product flow no longer depends on `TelemetryBuffer`.
7. The main product flow no longer depends on the legacy `TauriBridge` MAVLink runtime API.
8. The frontend no longer imports or mounts the old MAVLink-global UI components.
9. Legacy Tauri commands/events used only by the old shell are removed from the main runtime contract.
10. Regression verification passes across both frontend and backend.

## 5. Hard Rules

The implementing agent must follow all of these rules.

1. Do not delete legacy code before completing a parity audit for each affected workflow.
2. Do not remove bootloader functionality or make it depend on session connection state.
3. Do not re-introduce MAVLink-specific full-screen overlays as a replacement for cutover.
4. Do not keep two first-class connect architectures after cutover.
5. Do not leave hidden-but-still-shipping product toggles such as `workspaceMode`.
6. Do not let Phase 9 become a vague “cleanup later” bucket. Remove dead product paths now if parity is accepted.
7. Do not silently drop a legacy capability that is still considered required. Port it first into the workspace, or explicitly mark it out of product scope before deletion.
8. Do not keep unused backend commands or event emitters “just in case” once all frontend references are gone.
9. Do not broaden scope into new features unrelated to cutover.
10. Bootloader may remain a special dialog/overlay. Raw, decoded, plot, and MAVLink runtime tooling may not.

## 6. Non-goals

The following are explicitly out of scope for Phase 9.

- multi-session concurrent runtime beyond current support
- persistent saved session definitions across restarts
- protocol plugin loading
- mission planning
- parameter editor
- remote log erase
- new plot features unrelated to cutover
- bootloader redesign
- a new app visual redesign unrelated to cutover

Do not expand scope into any of these items.

## 7. Required Parity Audit Before Deletion

Before deleting any legacy UI or backend path, the implementing agent must explicitly verify whether the legacy path still contains user-visible capability that is not yet adequately represented in the workspace.

The audit must cover at least the following.

### 7.1 Serial connect UX parity

The old shell included serial-port discovery and quick connect controls.  
The new workspace currently uses session creation for connection setup.

Before deleting the old shell, explicitly decide whether the product still requires:

- enumerated serial-port selection UI
- quick reconnect convenience
- baud presets

If any of these are still considered required product behavior, add them to the session creation/edit flow first.  
Do not delete the old path and only later discover that the new path lost required operator ergonomics.

### 7.2 MAVLink inspector parity

The old `MavlinkInspector` overlay provided a MAVLink-message-focused operator view with:

- per-message grouping
- live rates
- payload inspection
- sysid/compid visibility

Before deleting `MavlinkInspector`, explicitly decide whether the accepted replacement is:

- the generic `Decoded` tab alone
- the generic `Decoded` tab plus `Raw`
- a small Phase 9 addition inside the workspace

If the old inspector still contains one must-have operator function that the workspace lacks, port that function before deletion.  
If not, delete the overlay completely.

### 7.3 Plot parity

The old `TelemetryPlot` overlay used the legacy MAVLink field stream and `TelemetryBuffer`.

Before deleting `TelemetryPlot`, explicitly verify that the generic workspace `Plot` tab is sufficient for the current product requirement:

- multi-series plotting
- pause/resume
- pan/zoom
- clearing data
- plotting MAVLink live channels
- plotting HLOG channels

If parity is accepted, remove the old plot stack entirely.

## 8. Target Product Structure After Phase 9

After Phase 9, the product structure must be:

1. `App.tsx` renders one workspace-oriented main shell.
2. Session creation and connection are handled only through the session architecture.
3. MAVLink-specific runtime UX lives only inside the workspace:
   - generic decoded tab
   - generic plot tab
   - MAVLink protocol panel
4. HLOG open/download workflows reuse session/file architecture.
5. Bootloader remains separately accessible, but not as a reason to preserve the old shell.

The cutover result must be operationally clear:

| Old location | Required new location after Phase 9 |
| --- | --- |
| top-level serial/TCP connect controls | session create/edit + session toolbar |
| top-level HUD | MAVLink protocol panel |
| top-level map | MAVLink protocol panel |
| top-level command card | MAVLink protocol panel |
| top-level log panel | session log tab |
| `MavlinkInspector` overlay | accepted workspace replacement or removed after parity audit |
| `TelemetryPlot` overlay | generic plot tab |
| local HLOG open side path | session/file + hlog path |

## 9. Files to Modify

Required frontend modifications:

- `src/App.tsx`
- `src/components/session/SessionSidebar.tsx` if bootloader/open-file/product-entry placement needs adjustment
- `src/components/session/SessionToolbar.tsx` if product-shell actions need relocation
- `src/services/TauriBridge.ts`
- `src/store/useUavStore.ts`
- `src/services/TelemetryBuffer.ts`

Required backend modifications:

- `src-tauri/src/lib.rs`
- `src-tauri/src/mavlink_service.rs`
- `src-tauri/src/telemetry.rs`

Possible documentation updates if cleanup changes product architecture materially:

- `md/DATA_WORKSPACE_REFACTOR_SPEC.md`
- `md/PHASES_2_9_INDEX.md`

## 10. Files Expected to Delete or Fully Detach from Product Path

These are Phase 9 candidate removals once parity is accepted and no imports remain.

Frontend candidates:

- `src/components/MavlinkInspector.tsx`
- `src/components/TelemetryPlot.tsx`
- `src/components/LegacyMapPanel.tsx`
- `src/components/HudView.tsx`
- `src/store/useUavStore.ts`
- `src/services/TelemetryBuffer.ts`

Backend candidates:

- `src-tauri/src/mavlink_service.rs`
- `src-tauri/src/telemetry.rs`

If a file is not deleted in Phase 9, it must still be removed from the shipping product path and documented as intentionally retained.

## 11. Backend API Boundary After Phase 9

### 11.1 Commands that should remain

The session architecture commands remain first-class:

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

Bootloader commands remain:

- `start_bootloader_detection`
- `stop_bootloader_detection`
- `flash_bootloader_firmware`
- `cancel_bootloader_flash`

Utility commands may remain if still used:

- `list_serial_ports`

### 11.2 Commands that should be removed if no frontend references remain

Legacy MAVLink-global commands are not part of the target architecture and should be removed:

- `connect`
- `disconnect`
- `send_command`
- `open_mavlink_inspector`
- `set_inspector_active`
- `set_plot_active`

### 11.3 Events that should disappear from primary product flow

The new product path should not depend on these legacy events:

- `conn-status`
- `telemetry`
- `bytes-received`
- `conn-error`
- `log-msg`
- `mavlink-messages`
- `mavlink-fields`

If a remaining non-legacy consumer still needs one of these, document that dependency explicitly.  
Do not keep them by accident.

## 12. Task Breakdown

## Task 9.1 — Freeze the final Phase 9 target UX

Before deleting code, define the exact surviving user path in this repo.

Required decisions:

1. The app launches directly into the workspace shell.
2. Session creation is the only live-connect entry path.
3. Bootloader remains separately reachable from the workspace shell.
4. `Open HLOG` remains reachable from the workspace shell.
5. No top-level legacy MAVLink operator dashboard remains.

Deliverable:

- a clear final-shell decision reflected directly in `App.tsx`

## Task 9.2 — Complete the parity audit and resolve any blockers

The implementing agent must inspect the old shell and determine whether any still-required behavior is missing from the workspace.

Required audit checklist:

1. serial connection ergonomics
2. MAVLink inspector must-have behavior
3. plot must-have behavior
4. bootloader entry visibility
5. local HLOG open visibility

Rules:

- if a capability is still required, port it now into the workspace path
- if a capability is not required, delete the legacy path now

Do not leave unresolved “maybe we still need this” ambiguity in Phase 9.

## Task 9.3 — Make the workspace shell the default app path

`src/App.tsx` must be simplified so that the workspace shell is the product shell, not an alternate mode.

Required changes:

1. remove `workspaceMode`
2. remove the “Back to Legacy UI” behavior
3. remove the “Workspace” mode toggle button
4. remove legacy shell-only state such as:
   - legacy connection-form state
   - legacy overlay toggles
   - legacy top-level log state
5. keep only workspace-shell state that still belongs in `App.tsx`, such as:
   - bootloader dialog visibility
   - session create/edit dialog visibility

The resulting `App.tsx` must be structurally simpler than the current dual-mode version.

## Task 9.4 — Promote the workspace shell to complete product shell

Any top-level action that is still needed after cutover must exist in the workspace shell itself.

Required checks:

1. user can create a session without the old shell
2. user can edit/remove sessions without the old shell
3. user can open HLOG without the old shell
4. user can reach bootloader without the old shell
5. user can reach all session panels without the old shell

Acceptable placements:

- app header
- session sidebar
- session toolbar

Exact placement is flexible.  
Functional completeness is not.

## Task 9.5 — Remove legacy overlay entry points and components

Once parity is accepted, remove legacy runtime overlays from product code.

Required removals:

- `MavlinkInspector` product entry
- `TelemetryPlot` product entry
- `LegacyMapPanel` product entry
- old top-level HUD product entry

If the corresponding files become unused, delete them.

If the files are retained briefly for reference, they must not remain imported by the shipping app shell.

## Task 9.6 — Remove legacy global frontend state and bridges

The product path must stop depending on the old MAVLink-global frontend model.

Required cleanup:

1. remove `useUavStore` usage from product flow
2. remove `TelemetryBuffer` usage from product flow
3. remove legacy `TauriBridge` MAVLink runtime listeners from product flow
4. reduce `TauriBridge.ts` to:
   - bootloader API only
   - shared utility API only
   - or delete it entirely if all surviving functions move elsewhere

`SessionBridge.ts` must remain the primary runtime bridge for session features.

## Task 9.7 — Remove legacy Rust MAVLink-global runtime path

After no frontend reference remains, remove the backend path that existed only to support the old shell.

Required cleanup target:

- `MavLinkState`
- `mavlink_service.rs`
- old MAVLink-global commands
- old event emissions used only by the legacy shell

Required safety order:

1. remove frontend imports/calls first
2. remove Tauri invoke handlers second
3. remove managed state and source files last

Do not remove backend commands while frontend still invokes them.

## Task 9.8 — Remove dead code and stale compatibility comments

After the cutover compiles:

1. remove dead imports
2. remove temporary comments that refer to “Phase 2 migration switch” or similar transitional language
3. remove stale compatibility wrappers
4. update any document that still incorrectly says the legacy shell remains primary

Phase 9 is not complete if the code still reads like a half-migrated app.

## Task 9.9 — Final verification pass

Required automated checks:

- `cargo check --manifest-path src-tauri/Cargo.toml`
- `cargo test --manifest-path src-tauri/Cargo.toml`
- `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets --all-features -- -D warnings`
- `npm run typecheck`
- `npm run build`

Required manual verification:

1. Launch the app and confirm the workspace is the default shell.
2. Confirm there is no visible legacy/product mode toggle.
3. Create a serial session and connect.
4. Create a TCP session and connect.
5. Create a UDP session and connect.
6. Use raw RX/TX.
7. Use decoded view.
8. Use generic plot.
9. Use MAVLink protocol panel including ARM / DISARM / RTL if a live MAVLink target is available.
10. Open a local HLOG file.
11. Download a remote MAVLink log and open it as an HLOG session.
12. Open bootloader workflow and verify it still works.
13. Confirm the app no longer exposes `MavlinkInspector` or `TelemetryPlot` as primary product features.

## 13. Explicit Acceptance Criteria for Deletion

The following deletions are allowed only after the corresponding acceptance check passes.

### 13.1 Delete `MavlinkInspector.tsx` only if:

- the team explicitly accepts the workspace replacement for its required use cases
- no app import remains
- no TauriBridge MAVLink-message listener remains in product flow

### 13.2 Delete `TelemetryPlot.tsx` and `TelemetryBuffer.ts` only if:

- the workspace plot tab is accepted for required use cases
- no app import remains
- no old `mavlink-fields` consumer remains

### 13.3 Delete `useUavStore.ts`, `mavlink_service.rs`, and `telemetry.rs` only if:

- no runtime product path reads their data
- no invoke handler depends on them
- the app still passes all automated checks afterward

## 14. Exit Condition

The refactor is complete only when:

- the product ships one primary workspace architecture
- the legacy MAVLink-global shell is gone
- the old overlay-driven workflow is gone
- the codebase no longer depends on accidental compatibility layers for core operation

If any of those statements is not yet true, Phase 9 is not complete.
