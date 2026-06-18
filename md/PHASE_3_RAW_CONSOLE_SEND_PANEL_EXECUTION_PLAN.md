# Phase 3 Raw Console and Send Panel Execution Plan

Status: executable implementation plan  
Scope: generic raw RX/TX workflow  
Primary references:

- [DATA_WORKSPACE_REFACTOR_SPEC.md](./DATA_WORKSPACE_REFACTOR_SPEC.md)
- [PHASE_2_FRONTEND_SESSION_SHELL_EXECUTION_PLAN.md](./PHASE_2_FRONTEND_SESSION_SHELL_EXECUTION_PLAN.md)

## 1. Goal

Implement the first fully functional generic workspace panels:

- raw traffic console
- raw send panel
- session log panel

After Phase 3, the new session shell must already be useful for raw sessions even before decoded and plot views are complete.

## 2. Definition of Done

Phase 3 is complete only when:

1. Raw RX/TX events are visible in the new workspace.
2. Users can send text and hex from the new workspace.
3. Session logs are visible in the new workspace.
4. A `raw` session is operational without relying on the legacy UI.
5. The legacy UI still works.

## 3. Files to Add

- `src/components/session/RawConsolePanel.tsx`
- `src/components/session/SendPanel.tsx`
- `src/components/session/SessionLogPanel.tsx`

Optional:

- `src/components/session/RawFrameRow.tsx`

## 4. Files to Modify

- `src/components/session/SessionWorkspace.tsx`
- `src/components/session/SessionToolbar.tsx`
- `src/store/useSessionStore.ts`
- `src/services/SessionBridge.ts`

## 5. Task Breakdown

## Task 3.1 — Finalize raw frame buffering policy in store

### Requirements

Implement bounded raw-frame storage per session.

Required store behavior:

- append frames in arrival order
- preserve RX/TX direction
- preserve timestamp
- preserve preview text and hex
- enforce configured or default max length
- support clear action per session

## Task 3.2 — Implement `RawConsolePanel`

### Required features

- list of raw frame entries
- RX/TX styling
- timestamp display
- size display
- text preview
- hex preview
- live auto-scroll
- pause/resume
- clear
- direction filter

### Rules

- panel must handle large traffic volume without unbounded DOM growth
- use session store only; no direct Tauri listeners inside the panel

## Task 3.3 — Implement `SendPanel`

### Required features

- text input
- hex input
- send button
- validation errors
- target session awareness

### Required behavior

- text mode uses `sendSessionText`
- hex mode uses `sendSessionHex`
- future protocol-template area can be reserved but not implemented yet

### Validation rules

- hex send must reject invalid characters
- hex send must reject odd-length payloads
- empty send must be rejected

## Task 3.4 — Implement `SessionLogPanel`

### Required features

- list session log entries
- level styling
- timestamp display
- clear
- auto-scroll while live
- pause optional but recommended

## Task 3.5 — Wire panels into workspace

### Required workspace behavior

- Raw tab renders `RawConsolePanel`
- Send tab renders `SendPanel`
- Logs tab renders `SessionLogPanel`
- Tabs must reflect active session availability

## 6. Verification

Required checks:

- `npm run build`
- `npm run typecheck`

Manual verification:

1. Create a `raw` session.
2. Connect it.
3. Observe incoming raw frames.
4. Pause raw console and confirm list stops updating visually.
5. Resume and confirm updates continue.
6. Send UTF-8 text successfully.
7. Send valid hex successfully.
8. Invalid hex is rejected locally.
9. Session logs appear in Logs panel.

## 7. Phase 3 Exit Constraint

Do not start Phase 4 until the new shell can already act as a usable raw transport console and sender.
