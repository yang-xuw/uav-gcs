# Phase 3 Raw Console / Send / Log Panel Authoritative Execution Plan

Status: authoritative execution plan  
Document type: how-to / implementation specification  
Audience: engineer or coding agent implementing Phase 3  
Goal: make the new session workspace usable as a generic live data console before decoded/plot/protocol panels are built  
Scope: frontend implementation of Raw, Send, and Logs tabs, plus only the minimum supporting store/workspace changes required for those tabs

Primary references:

- [DATA_WORKSPACE_REFACTOR_SPEC.md](./DATA_WORKSPACE_REFACTOR_SPEC.md)
- [PHASE_2_FRONTEND_SESSION_SHELL_EXECUTION_PLAN.md](./PHASE_2_FRONTEND_SESSION_SHELL_EXECUTION_PLAN.md)
- [PHASE_2_REMEDIATION_CHECKLIST.md](./PHASE_2_REMEDIATION_CHECKLIST.md)

## 1. Purpose

Phase 2 created the new session shell, but it is still mostly structural.  
Phase 3 is the first phase that must make the new workspace genuinely useful on its own.

After Phase 3, a user must be able to:

- connect a generic session
- observe raw RX and TX traffic
- send text or hex payloads
- inspect session log output

This must work without relying on the legacy MAVLink inspector or legacy plot UI.

## 2. Preconditions

Do not start Phase 3 work until all of the following are true.

1. `npm run typecheck` passes.
2. `npm run build` passes.
3. The Phase 2 backend/frontend authority model remains intact:
   - backend session CRUD is authoritative
   - frontend store mirrors backend success
4. The new shell still coexists safely with the legacy path.
5. The remaining Phase 2 edit-lock edge case is closed:
   - editing a session must be disabled for every non-idle runtime state
   - minimum required disabled states:
     - `connecting`
     - `connected`
     - `loading`
     - `ready`
     - `disconnecting`

If item 5 is still not fixed at implementation time, fix it first before Phase 3 is considered complete.

## 3. Definition of Done

Phase 3 is complete only when every item below is true.

1. The `Raw` tab renders a working raw traffic console for the active session.
2. The `Send` tab renders a working send panel for the active session.
3. The `Logs` tab renders a working session log panel for the active session.
4. A `raw` parser session is practically usable through the new workspace alone.
5. Raw RX and TX frames are both visible in the new workspace.
6. Text send and hex send both work from the new workspace.
7. Session logs are visible in the new workspace.
8. Decoded / Plot / Protocol tabs remain placeholder-safe and are not broken by this phase.
9. The legacy UI path still works.

## 4. Hard Rules

The implementing agent must follow all of these rules.

1. Do not add any new overlay window.
2. Do not add any parser-specific logic to Raw, Send, or Logs panels.
3. Do not create direct Tauri event listeners inside panel components.
4. Do not duplicate raw frame or log event storage outside `useSessionStore` as a second long-lived source of truth.
5. Do not introduce unbounded in-memory or DOM growth.
6. Do not move session authority from backend to frontend.
7. Do not make Phase 3 depend on Phase 4, 5, 6, 7, 8, or 9 work.
8. Do not use frontend-side byte parsing to rebuild text or hex previews.
9. Display backend-provided `textPreview`, `hexPreview`, `sizeBytes`, `direction`, and `timestampMs` as the authoritative raw-frame representation.
10. Keep panel-only view state local to the panel or the workspace. Do not store pause/filter/draft state in the global session store.

## 5. Non-goals

The following are explicitly out of scope for Phase 3.

- decoded-message inspection
- plot implementation
- MAVLink protocol actions
- HLOG file open flow
- MAVLink remote SD log download
- send history
- persistent panel state across app restarts
- tab keep-alive infrastructure
- backend transport redesign

Do not expand scope into any of these items.

## 6. Files to Add

Required additions:

- `src/components/session/RawConsolePanel.tsx`
- `src/components/session/SendPanel.tsx`
- `src/components/session/SessionLogPanel.tsx`

Optional additions, only if they materially improve clarity:

- `src/components/session/RawFrameRow.tsx`
- `src/components/session/SessionLogRow.tsx`
- `src/components/session/sessionFormat.ts`

## 7. Files to Modify

Required modifications:

- `src/components/session/SessionWorkspace.tsx`

Likely modifications:

- `src/store/useSessionStore.ts`

Required only if precondition item 5 is still not fixed:

- `src/components/session/SessionToolbar.tsx`
- `src/components/session/SessionSidebar.tsx`

No backend file changes are expected for Phase 3.  
If the implementing agent discovers a backend gap, stop and document it instead of silently broadening scope.

## 8. Existing Backend Contract That Phase 3 May Assume

Phase 3 may assume the following backend APIs already exist and are functional.

Commands:

- `sendSessionText(sessionId, text)`
- `sendSessionHex(sessionId, hex)`

Events:

- `session-raw-frames`
- `session-logs`

Expected semantics already present in backend:

- RX raw frames are emitted on receive.
- TX raw frames are emitted after successful send.
- session logs are emitted for runtime errors and parser logs.

The frontend must consume these existing APIs rather than introducing alternate transport logic.

## 9. Store Contract for Phase 3

Phase 3 must use `useSessionStore` as the canonical data source.

### 9.1 Required existing store slices

- `rawFramesBySession`
- `logsBySession`
- `sessionStatusById`
- `sessionsById`
- `activeSessionId`

### 9.2 Required existing store actions

- `clearRawFrames(sessionId)`
- `clearLogs(sessionId)`

### 9.3 Store rules

1. Raw frames stay in arrival order.
2. Logs stay in arrival order.
3. Existing bounded retention stays in effect.
4. `clearRawFrames` and `clearLogs` only clear frontend buffers. They do not send backend commands.
5. Panel-specific derived state such as filters, pause snapshots, send drafts, and auto-scroll flags must not be stored globally.

### 9.4 Allowed store changes

The implementing agent may add small helper selectors if that reduces panel complexity, for example:

- session-scoped raw-frame selector
- session-scoped log selector
- session-scoped status selector

Do not add new long-lived duplicated buffers to the store.

## 10. Panel State Policy

Phase 3 must use this exact state policy.

### 10.1 On active session change

When the `sessionId` prop passed into a panel changes, reset panel-local UI state to defaults.

This includes:

- raw panel pause state
- raw panel direction filter
- raw panel auto-scroll state
- send panel drafts and validation error
- send panel mode and line-ending selection
- logs panel pause state
- logs panel auto-scroll state

### 10.2 On tab switch

Phase 3 does not need to preserve panel-local state across tab unmount/remount.

The current `SessionWorkspace` tab model may continue rendering only the active tab.  
Do not add tab keep-alive behavior in this phase unless it is required for a local implementation detail.

## 11. Required UI and Behavior Decisions

This section is authoritative. The implementing agent must not improvise different behavior unless this document is amended.

### 11.1 Timestamp formatting

Display timestamps as local wall-clock time with milliseconds.

Required format intent:

- `HH:MM:SS.mmm`

Exact implementation may use any correct formatting approach that consistently includes milliseconds.

### 11.2 Ordering

For both raw frames and logs:

- display oldest entries at the top
- display newest entries at the bottom
- auto-scroll moves the viewport to the bottom

Do not reverse the list order in Phase 3.

### 11.3 Empty-state behavior

Use explicit empty states rather than blank panels.

Required intent:

- if the session is not connected: explain that traffic or logs will appear after connection
- if the session is connected but no items exist yet: explain that no traffic or logs have been observed yet

### 11.4 Error display policy

Phase 3 does not need a new global workspace-error system.

Required behavior:

- send validation errors are shown inline in `SendPanel`
- send command failures are shown inline in `SendPanel`
- Raw and Logs panels do not need global error banners for clear/pause/autoscroll actions

Do not broaden scope into a new shared error infrastructure unless required to complete the phase.

## 12. Task Breakdown

## Task 3.0 — Preflight audit

Before writing Phase 3 UI, verify the assumptions that Phase 3 depends on.

Required checks:

1. `npm run typecheck`
2. `npm run build`
3. `SessionWorkspace` still contains placeholders for `raw`, `send`, and `logs`
4. `SessionBridge` still exposes:
   - `sendSessionText`
   - `sendSessionHex`
   - raw-frame event listener
   - session-log event listener
5. `useSessionStore` still exposes:
   - raw-frame slice
   - log slice
   - clear actions
6. Phase 2 edit disabling is correct for all non-idle runtime states

If any of these checks fail, fix the relevant prerequisite first and only then continue.

## Task 3.1 — Finalize frontend buffering assumptions

This task is small but mandatory.

Required outcome:

- confirm that raw frames and logs are already bounded in store
- confirm that panel rendering will consume those bounded buffers directly
- confirm that no panel creates an unbounded append-only local copy

If a small selector helps readability, add it here.  
Do not redesign the store for this phase.

## Task 3.2 — Implement `RawConsolePanel`

### Component contract

Required prop shape:

```ts
interface Props {
  sessionId: string;
}
```

The panel must read its own data from `useSessionStore`.

### Required local state

- `paused: boolean`
- `autoScroll: boolean`
- `directionFilter: 'all' | 'rx' | 'tx'`
- paused snapshot of raw frames

### Required pause semantics

Pause must freeze the rendered list, not the store.

Required behavior:

1. While not paused, the panel renders directly from the current store slice.
2. When pause is enabled, capture the current visible source list into a local snapshot.
3. While paused, continue receiving store updates globally, but keep rendering the frozen snapshot.
4. When resume is pressed, discard the snapshot and render the latest current store slice.

This distinction is required.  
Do not implement pause by disabling event ingestion.

### Required visible controls

- item count
- direction filter:
  - `All`
  - `RX`
  - `TX`
- pause/resume toggle
- auto-scroll toggle
- clear button

### Required row content

Every raw row must show:

- timestamp
- direction badge
- size in bytes
- text preview
- hex preview
- truncated indicator when `truncated === true`

### Required row behavior

1. Use a monospace presentation for payload preview content.
2. Do not recompute hex or text preview in the frontend.
3. If `textPreview` is empty or null, show a muted placeholder such as `—`.
4. Display `hexPreview` exactly as provided by backend.

### Required auto-scroll behavior

1. Auto-scroll only applies while the panel is not paused.
2. When enabled, scroll to bottom after the rendered frame list changes.
3. When disabled, never force scroll position.
4. Phase 3 does not need automatic detection of manual user scroll intent.

### Required clear behavior

- clear only the active session’s raw frames
- use the store clear action
- do not ask for confirmation in Phase 3

### Required empty-state behavior

When there are no visible raw frames:

- if session status is not `connected` or `ready`, show a “connect to observe traffic” style message
- otherwise show a “no traffic observed yet” style message

### Performance constraints

1. The panel must tolerate the existing bounded raw-frame buffer.
2. Virtualization is optional, not required.
3. Do not create per-row store subscriptions.
4. Prefer a single selector read plus memoized filter logic.

## Task 3.3 — Implement `SendPanel`

### Component contract

Required prop shape:

```ts
interface Props {
  sessionId: string;
}
```

### Required data dependencies

The panel must read:

- session config
- session status

from `useSessionStore`.

The panel must send through:

- `sendSessionText`
- `sendSessionHex`

### Required local state

- `mode: 'text' | 'hex'`
- `textDraft: string`
- `hexDraft: string`
- `lineEnding: 'none' | 'lf' | 'crlf'`
- `sending: boolean`
- `error: string | null`

### Required send-availability rules

Disable send actions when any of the following is true:

- the session transport is read-only file transport
- the session status is not `connected` and not `ready`
- the current input is invalid
- a send operation is already in progress

### Required text-mode behavior

Text mode rules:

1. UTF-8 only.
2. Expose line ending selector:
   - `None`
   - `LF`
   - `CRLF`
3. Build the payload by appending the selected line ending to the draft.
4. Call `sendSessionText(sessionId, payload)`.

### Required text-mode validation

Text mode must reject only truly empty payloads.

Required validity rule:

- valid if `textDraft.length > 0`
- also valid if `textDraft.length === 0` but selected line ending is not `none`

This allows sending only a line ending when needed.

### Required hex-mode behavior

Hex mode rules:

1. Accept upper-case or lower-case hex.
2. Ignore ASCII whitespace during validation and send.
3. Normalize by removing spaces, tabs, `\r`, and `\n`.
4. Call `sendSessionHex(sessionId, normalizedHex)`.

### Required hex-mode validation

Reject the send attempt locally if any of the following is true:

- normalized payload is empty
- normalized payload has odd length
- normalized payload contains any non-hex character

Do not rely on backend rejection as the first line of validation.

### Required success/failure behavior

On success:

- keep the current draft content unchanged
- clear any previous inline error

On failure:

- keep the current draft content unchanged
- show inline error text

Phase 3 does not require send history or toast notifications.

### Required layout content

The panel must visibly include:

- mode switch for `Text` / `Hex`
- input area
- line-ending control in text mode
- validation/help text in hex mode
- send button
- connection/read-only status hint when send is disabled

### Required file-session behavior

If the active session uses `transport.kind === 'file'`:

- show a read-only message
- keep send controls unavailable
- do not attempt to send

This is required for forward compatibility with later phases even if Phase 3 testing uses only live transports.

## Task 3.4 — Implement `SessionLogPanel`

### Component contract

Required prop shape:

```ts
interface Props {
  sessionId: string;
}
```

### Required local state

- `paused: boolean`
- `autoScroll: boolean`
- paused snapshot of log entries

### Required controls

- item count
- pause/resume toggle
- auto-scroll toggle
- clear button

### Required pause semantics

Use the same semantics as `RawConsolePanel`:

- pause freezes the rendered snapshot
- store ingestion continues
- resume jumps back to the latest store slice

### Required row content

Each log row must show:

- timestamp
- level badge
- message text

### Required level styling

The levels must be visually distinguishable:

- `debug`
- `info`
- `warn`
- `error`

Exact colors are not prescribed, but the distinction must be obvious.

### Required clear behavior

- clear only the active session’s log buffer
- use the store clear action
- no confirmation dialog in Phase 3

### Required empty-state behavior

When there are no logs:

- if disconnected, show a “connect to observe logs” style message
- if connected but empty, show a “no logs emitted yet” style message

### Performance constraints

1. Consume the bounded log buffer from store directly.
2. Do not add duplicate log retention structures.
3. Do not collapse or aggregate duplicate log lines in Phase 3.

## Task 3.5 — Wire panels into `SessionWorkspace`

### Required behavior

Replace placeholders only for these tabs:

- `raw` → `RawConsolePanel`
- `send` → `SendPanel`
- `logs` → `SessionLogPanel`

Keep these tabs as placeholders:

- `decoded`
- `plot`
- `protocol`

### Required integration rules

1. Pass `activeSessionId` down explicitly as a prop.
2. Keep `SessionToolbar` intact apart from any precondition fix still pending.
3. Do not restructure the entire workspace layout in this phase.
4. Keep the no-active-session empty state intact.

## Task 3.6 — Verification and polish pass

Before declaring Phase 3 complete, perform one focused pass for the following.

Required checks:

1. No unused imports or dead placeholder code remain from replaced tabs.
2. No panel opens Tauri listeners directly.
3. No send path bypasses `SessionBridge`.
4. Raw and log lists render in stable chronological order.
5. Text and hex validation behavior matches this document exactly.
6. Build and typecheck still pass.

## 13. Rejection Criteria

Phase 3 must be considered incorrect if any of the following is true.

- Raw tab still shows a placeholder.
- Send tab still shows a placeholder.
- Logs tab still shows a placeholder.
- Send is possible while disconnected.
- Hex validation accepts odd-length payloads.
- Pause stops store ingestion instead of only freezing rendered output.
- Raw or log panel opens its own Tauri listeners.
- The implementation adds parser-specific branches inside Raw, Send, or Logs panels.
- The implementation depends on the legacy MAVLink overlay to inspect raw traffic or send bytes.

## 14. Verification Procedure

Run all required checks.

### 14.1 Automated checks

- `npm run typecheck`
- `npm run build`

### 14.2 Manual verification

Use any available live transport that can produce traffic.

Required manual sequence:

1. Open the new workspace path.
2. Create a session using parser `raw`.
3. Connect the session.
4. Confirm the `Raw` tab shows a connection-appropriate empty state before traffic arrives.
5. Generate incoming traffic and confirm RX frames appear.
6. Confirm each row shows:
   - timestamp
   - RX/TX
   - byte size
   - text preview
   - hex preview
7. Use the direction filter and confirm `All`, `RX`, and `TX` each behave correctly.
8. Pause the raw console.
9. Generate more traffic.
10. Confirm the rendered raw list stays frozen while paused.
11. Resume and confirm the list catches up to current buffered frames.
12. Clear the raw console and confirm the list empties immediately.
13. Open `Send` tab in text mode.
14. Send normal text and confirm a TX raw frame appears.
15. Send text with `LF` and `CRLF` selected and confirm TX frames still appear.
16. Switch to hex mode.
17. Send valid hex and confirm a TX raw frame appears.
18. Try invalid hex:
   - empty
   - odd length
   - non-hex character
19. Confirm each invalid case is rejected locally with inline error.
20. Disconnect the session and confirm send controls become unavailable.
21. Open `Logs` tab.
22. Confirm log entries are visible when the backend emits them.
23. Pause logs, generate more log output, and confirm rendered output stays frozen.
24. Resume logs and confirm the latest buffered entries appear.
25. Clear logs and confirm the log list empties immediately.
26. Confirm the legacy UI path still opens and works.

### 14.3 Forward-compatibility check

If file transport is already reachable from the UI, verify:

1. open a file-backed session
2. open `Send`
3. confirm the panel clearly reports read-only state
4. confirm no send action can be triggered

If file transport is not yet user-reachable, this check may be skipped for Phase 3.

## 15. Exit Constraint

Do not start Phase 4 until the new session shell is already good enough to act as:

- a generic raw transport monitor
- a generic raw sender
- a generic session log viewer

without relying on the legacy MAVLink overlay path.
