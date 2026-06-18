# Phase 4 Decoded Panel Execution Plan

Status: executable implementation plan  
Scope: generic decoded-message inspection  
Primary references:

- [DATA_WORKSPACE_REFACTOR_SPEC.md](./DATA_WORKSPACE_REFACTOR_SPEC.md)
- [PHASE_2_FRONTEND_SESSION_SHELL_EXECUTION_PLAN.md](./PHASE_2_FRONTEND_SESSION_SHELL_EXECUTION_PLAN.md)

## 1. Goal

Build the generic decoded-message panel that generalizes the current MAVLink inspector, but keep the legacy overlay alive until final cutover.

## 2. Definition of Done

Phase 4 is complete only when:

1. Generic decoded messages are grouped and visible in the new workspace.
2. Count, rate, last-seen, and detail inspection all work.
3. MAVLink messages are inspectable from the new workspace.
4. The legacy MAVLink inspector can remain available temporarily, but is no longer the only path.

## 3. Files to Add

- `src/components/session/DecodedMessagesPanel.tsx`
- `src/components/session/DecodedMessageDetail.tsx`

Optional:

- `src/components/session/DecodedGroupTable.tsx`

## 4. Files to Modify

- `src/store/useSessionStore.ts`
- `src/components/session/SessionWorkspace.tsx`

## 5. Task Breakdown

## Task 4.1 — Implement decoded group indexing in store

### Required group model per session

Each group must track:

- `messageKey`
- `messageName`
- latest message
- count
- recent timestamps
- computed rate
- last seen timestamp

### Required rules

- preserve backend field order
- compute rolling rate using a bounded time window
- support clear per session

## Task 4.2 — Implement `DecodedMessagesPanel`

### Required features

- searchable list of message groups
- count column
- rate column
- last seen column
- parser metadata display if available
- selection model

### Required behavior

- list is driven by active session only
- selecting a row updates detail pane
- search filters by message name, key, and metadata text where practical

## Task 4.3 — Implement detail pane

### Required features

- ordered fields
- key/value display
- field kind handling:
  - number
  - string
  - boolean
  - array
- metadata display section

## Task 4.4 — Port MAVLink-inspector interaction quality

The new decoded panel must retain the useful parts of the legacy inspector:

- fast updates under message load
- stable grouping
- rolling rate display
- clearable state
- readable payload detail

## Task 4.5 — Wire into workspace

### Required behavior

- Decoded tab renders `DecodedMessagesPanel`
- empty-state UI appears when parser capabilities do not include decoded view

## 6. Verification

Required checks:

- `npm run build`
- `npm run typecheck`

Manual verification:

1. Create a MAVLink session.
2. Connect it.
3. Observe decoded message groups in the new workspace.
4. Confirm count increments.
5. Confirm rates update.
6. Select a message and inspect ordered fields.
7. Search by message name and confirm filtering.
8. Clear decoded state and confirm it resets.

## 7. Phase 4 Exit Constraint

Do not start Phase 5 until the generic decoded panel can already replace the legacy inspector functionally, even if the old overlay still exists for temporary safety.
