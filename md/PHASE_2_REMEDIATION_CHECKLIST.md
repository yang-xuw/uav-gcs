# Phase 2 Remediation Checklist

Status: required follow-up after the current Phase 2 implementation  
Audience: engineer or AI agent responsible for fixing the current Phase 2 implementation  
Priority: must be completed before starting Phase 3  
Primary references:

- [PHASE_2_FRONTEND_SESSION_SHELL_EXECUTION_PLAN.md](./PHASE_2_FRONTEND_SESSION_SHELL_EXECUTION_PLAN.md)
- [DATA_WORKSPACE_REFACTOR_SPEC.md](./DATA_WORKSPACE_REFACTOR_SPEC.md)

## 1. Purpose

This document defines the exact corrections required for the current Phase 2 implementation.

The current Phase 2 implementation is close, but not yet correct enough to serve as the stable base for Phase 3.

The main problem is that the UI currently creates and removes session definitions only in the frontend store, while the backend session registry is the authoritative runtime source required by `connect_session`.

This checklist is authoritative. The next implementing agent must satisfy every mandatory item before Phase 3 is considered allowed to start.

## 2. Summary of Current Problems

The current implementation has the following confirmed issues:

1. Creating a session only updates the frontend store and does not call backend `create_session`.
2. Removing a session only updates the frontend store and does not call backend `remove_session`.
3. The UI exposes connect/disconnect, but because creation is not persisted to the backend, connect can fail with "session not found".
4. The Phase 2 plan required create/update/remove support, but the current UI only implements create and remove.
5. The app-level session-event subscription code has cleanup race risk because listener promises resolve asynchronously.
6. Parser-specific options were not structurally implemented in the creation flow.
7. One dynamic import is ineffective and should be cleaned up for clarity.

## 3. Hard Rule

Do not start Phase 3 until every item in section 4 marked `MUST` is complete and verified.

## 4. Required Fixes

## 4.1 MUST — Session creation must persist to backend and frontend

### Current problem

The current create dialog only calls the frontend store action:

- `addSession(config)`

It does not call:

- `createSession(config)`

This violates the Phase 2 plan and can break subsequent connect attempts.

### Required behavior

When the user creates a session from the new workspace:

1. Build `SessionConfig`.
2. Call backend `createSession(config)`.
3. Only if backend creation succeeds:
   - update frontend store with the same config
   - optionally set the new session as active
   - close the dialog
4. If backend creation fails:
   - do not add the session to the frontend store
   - show a user-visible error

### Required implementation change

Modify:

- `src/components/session/SessionCreateDialog.tsx`

Use:

- `createSession` from `src/services/SessionBridge.ts`

### Acceptance criteria

- a newly created session exists in both backend and frontend
- `connectSession(sessionId)` can operate on the new session without backend "not found" errors
- backend failure does not leave an orphan frontend-only session

## 4.2 MUST — Session removal must remove both backend and frontend definitions

### Current problem

The current sidebar removal path disconnects if needed, but only removes the frontend store definition. It does not call backend `removeSession`.

### Required behavior

When removing a session:

1. If the session is connected or connecting, disconnect it first.
2. Call backend `removeSession(sessionId)`.
3. Only if backend removal succeeds:
   - remove session definition from frontend store
   - clear active selection if needed
4. If backend removal fails:
   - do not silently desynchronize frontend and backend
   - show a user-visible error

### Required implementation change

Modify:

- `src/components/session/SessionSidebar.tsx`

Use:

- `removeSession`
- `disconnectSession`

### Additional rule

Do not use frontend-only deletion as the primary behavior anymore.

### Acceptance criteria

- removing a session clears it from both frontend and backend
- after removal, reconnecting the removed session is impossible
- backend failure does not leave frontend/backend out of sync silently

## 4.3 MUST — Add session update/edit flow

### Current problem

The Phase 2 plan explicitly required create / update / remove session definition support. The current implementation does not expose update.

### Required behavior

The workspace must provide one edit/update path for an existing session definition.

Minimum acceptable UX:

- select a session
- click an "Edit" action
- reopen a dialog prefilled with current config
- submit changes
- call backend `updateSession(config)`
- on success, replace the frontend store entry

### Constraints

1. Updating a connected session may be handled in either of these ways:
   - disallow edit while connected, or
   - require disconnect first, then update
2. Pick one behavior explicitly and implement it consistently.
3. Do not silently mutate a connected backend session without a defined reconnect policy.

### Required implementation changes

Modify or add:

- `src/components/session/SessionCreateDialog.tsx`
- `src/components/session/SessionSidebar.tsx`
- optionally `src/components/session/SessionToolbar.tsx`

Use:

- `updateSession`
- `replaceSession`

### Acceptance criteria

- an existing session config can be edited
- backend and frontend both reflect the new config
- the behavior for connected sessions is explicit and consistent

## 4.4 MUST — Make app-level generic event subscription cleanup race-safe

### Current problem

The current `useSessionEvents()` registers listeners asynchronously via promises, but cleanup can run before all unsubscribe functions have been collected. This can leave leaked listeners.

### Required behavior

The app-level event subscription path must be safe under:

- React remount
- React StrictMode double-invocation behavior
- fast mount/unmount
- delayed listener promise resolution

### Required implementation strategy

Any correct strategy is acceptable, but it must guarantee:

1. If cleanup happens before a listener promise resolves, that listener is still unsubscribed once it resolves.
2. The hook does not register duplicated long-lived listeners.
3. Re-entry after cleanup is safe.

### Recommended implementation pattern

Use a local cancellation flag:

- `let disposed = false`
- when each listener promise resolves:
  - if `disposed` is already true, call the unsubscribe immediately
  - otherwise store it
- in cleanup:
  - mark `disposed = true`
  - call already stored unsubs

### Required implementation change

Modify:

- `src/services/useSessionEvents.ts`

### Acceptance criteria

- listener lifecycle is safe even if promise resolution is late
- no duplicate event handling occurs after remount

## 4.5 MUST — Preserve a clean backend/frontend authority contract

### Current problem

Right now the store can add/remove session definitions independently of the backend. That violates the Phase 1 architecture where the backend is the runtime authority for session existence.

### Required rule going forward

For session definitions in the new workspace path:

- backend command succeeds first
- frontend store mirrors the backend result second

The frontend store must not invent session definitions as the primary source of truth.

### Required implementation changes

Review and correct all code paths that currently:

- create sessions locally only
- remove sessions locally only
- update sessions locally only

### Acceptance criteria

- no session CRUD path in the new workspace relies on frontend-only state mutation as the primary truth

## 4.6 SHOULD — Add structural parser-options support in the dialog

### Current problem

The current create dialog allows selecting parser id, but does not structurally support parser options.

### Required minimum outcome

Phase 2 does not need full parser-option UI for every parser, but the form must support the concept explicitly.

Minimum acceptable implementation:

- keep parser-specific option state as structured objects
- build `ParserConfig` through a function that handles parser ids explicitly
- reserve rendering branches for:
  - `raw`
  - `mavlink`
  - future `hlog`

### Required behavior

It is acceptable if the visible options for now are minimal, for example:

- `mavlink`: no visible options yet, but explicit config-building branch exists
- `raw`: no visible options yet, but explicit config-building branch exists

### Acceptance criteria

- parser config creation is no longer just `{ id: parserId } as ParserConfig`
- later phases can add visible parser options without rewriting dialog structure

## 4.7 SHOULD — Clean up ineffective dynamic import

### Current problem

`SessionBridge.ts` is dynamically imported in one place and statically imported elsewhere, which yields an ineffective dynamic import warning.

### Required implementation change

Prefer a normal static import in:

- `src/components/session/SessionSidebar.tsx`

unless there is a strong demonstrated reason to keep lazy loading.

### Acceptance criteria

- build warning about ineffective dynamic import is gone
- code is simpler and easier to read

## 4.8 SHOULD — Add visible user-facing error handling for workspace CRUD actions

### Current problem

Current connect/disconnect and likely future create/remove/update flows mostly log errors to console.

### Required behavior

The new workspace path should have a basic visible error mechanism for:

- create failure
- update failure
- remove failure
- connect failure
- disconnect failure

This can be simple:

- inline error text
- top-level toast
- workspace-local alert

### Acceptance criteria

- a failed workspace action is visible to the user, not only to the console

## 5. Clarifications About Scope

## 5.1 Do not move legacy flight UI into the workspace as part of this remediation

This remediation is still Phase 2.

Do not use this follow-up to prematurely implement:

- Raw panel content
- Decoded panel content
- Plot panel content
- MAVLink protocol panel content
- HLOG support

Only fix the session-shell correctness issues and missing Phase 2 requirements.

## 5.2 Legacy top status bar and map remain for now

During this remediation:

- the legacy UI path stays intact
- the old top UAV status presentation stays intact
- the old map area stays intact

They are not removed in this step.

The long-term plan is still:

- generic app shell at top level
- MAVLink-specific map and flight status move into the future MAVLink protocol panel

But that is Phase 6 and Phase 9 work, not this remediation.

## 6. Recommended File-Level Change List

The executing agent should expect to modify at least:

- `src/components/session/SessionCreateDialog.tsx`
- `src/components/session/SessionSidebar.tsx`
- `src/components/session/SessionToolbar.tsx`
- `src/services/useSessionEvents.ts`
- `src/store/useSessionStore.ts`

Optional additional files:

- `src/App.tsx` if workspace error display is shared there
- `src/components/session/SessionWorkspace.tsx` if edit-action wiring is hosted there

## 7. Required Verification

Run all of the following after fixes:

- `npm run build`
- `npm run typecheck`

Manual verification checklist:

1. Open workspace mode.
2. Create a session.
3. Confirm it appears in the sidebar.
4. Connect that session successfully.
5. Disconnect that session successfully.
6. Edit that session successfully.
7. Remove that session successfully.
8. Confirm the removed session is gone and not reconnectable.
9. Switch back to legacy UI and confirm legacy path still works.
10. Remount or refresh the app and confirm generic event handlers do not duplicate visibly.

## 8. Exit Condition

Phase 2 is considered truly complete only when:

- all `MUST` items in this document are complete
- at least the `SHOULD` item for ineffective dynamic import cleanup is complete
- verification in section 7 passes

Do not begin Phase 3 implementation before this checklist is satisfied.
