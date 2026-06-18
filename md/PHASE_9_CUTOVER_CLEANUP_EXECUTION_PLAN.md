# Phase 9 Cutover and Cleanup Execution Plan

Status: executable implementation plan  
Scope: final migration to new workspace architecture  
Primary references:

- [DATA_WORKSPACE_REFACTOR_SPEC.md](./DATA_WORKSPACE_REFACTOR_SPEC.md)
- [PHASES_2_9_INDEX.md](./PHASES_2_9_INDEX.md)

## 1. Goal

Make the new session workspace the primary product path and remove the legacy overlay- and MAVLink-global architecture.

## 2. Definition of Done

Phase 9 is complete only when:

1. The new session workspace is the default app path.
2. Legacy MAVLink inspector overlay usage is removed.
3. Legacy Telemetry Plot overlay usage is removed.
4. Legacy MAVLink-global state is no longer required for the main flow.
5. Temporary compatibility wrappers are removed or reduced to intentionally retained shims only.
6. Regression checks pass across raw, MAVLink, HLOG, remote-log, and bootloader workflows.

## 3. Files Expected to Modify

Frontend likely:

- `src/App.tsx`
- `src/services/TauriBridge.ts`
- `src/store/useUavStore.ts`
- `src/components/MavlinkInspector.tsx`
- `src/components/TelemetryPlot.tsx`
- `src/services/TelemetryBuffer.ts`

Backend likely:

- `src-tauri/src/lib.rs`
- `src-tauri/src/mavlink_service.rs`
- `src-tauri/src/telemetry.rs`

## 4. Removal Policy

Do not delete legacy code until all of the following are true:

- generic decoded panel is verified
- generic plot panel is verified
- MAVLink protocol panel is verified
- HLOG file sessions are verified
- remote MAVLink log download is verified

Phase 9 is the first phase allowed to remove old product paths.

## 5. Task Breakdown

## Task 9.1 — Make new workspace the primary app route

### Required behavior

- default `App.tsx` render path becomes the new session workspace
- any temporary mode switch used in earlier phases is removed or hidden for debug use only

## Task 9.2 — Remove legacy overlay entry points

### Required removals

- no primary UI button should open `MavlinkInspector` overlay
- no primary UI button should open `TelemetryPlot` overlay

Temporary developer-only routes are acceptable briefly during cleanup, but must not remain in product UX.

## Task 9.3 — Remove legacy state dependencies

### Required cleanup

- remove `useUavStore` from the main product flow
- move any remaining selectors into session-based selectors
- remove old TelemetryBuffer dependency from product path

## Task 9.4 — Remove backend compatibility wrappers

### Required cleanup

If the new frontend no longer depends on:

- `connect(address)`
- `disconnect()`
- `send_command(command)`
- legacy MAVLink-specific event listeners

then remove or deprecate them clearly.

### Rule

Do not leave two first-class APIs for the same product path after cutover.

## Task 9.5 — Remove or archive obsolete components

### Candidate removals

- `src/components/MavlinkInspector.tsx`
- `src/components/TelemetryPlot.tsx`
- obsolete compatibility glue

### Acceptable alternative

If deletion is risky, move truly obsolete code behind an archive directory or remove its app imports first, then delete in a follow-up cleanup commit.

## Task 9.6 — Final product verification pass

### Required flows to verify

- raw live session
- MAVLink live session
- HLOG file session
- MAVLink remote-log download -> open HLOG session
- bootloader workflow

## 6. Verification

Required checks:

- `cargo check`
- `cargo test`
- `npm run build`
- `npm run typecheck`

Manual verification:

1. Launch app and confirm new workspace is the default.
2. Create and use a raw session.
3. Create and use a MAVLink session.
4. Plot generic channels in the new workspace.
5. Use MAVLink protocol panel commands.
6. Open a local HLOG file.
7. Download a remote HLOG and open it.
8. Open bootloader dialog and verify it still works.
9. Confirm legacy overlay buttons are gone.

## 7. Exit Condition

The refactor is complete only when the product no longer depends on legacy overlay architecture for its primary workflows.
