# Phase 2 Frontend Session Shell Execution Plan

Status: executable implementation plan  
Scope: frontend session foundation  
Primary references:

- [DATA_WORKSPACE_REFACTOR_SPEC.md](./DATA_WORKSPACE_REFACTOR_SPEC.md)
- [PHASES_2_9_INDEX.md](./PHASES_2_9_INDEX.md)
- [PHASE_2_REMEDIATION_CHECKLIST.md](./PHASE_2_REMEDIATION_CHECKLIST.md)

## 1. Goal

Build the generic frontend session shell and state model on top of the Phase 1 backend, without removing the legacy UI path yet.

Phase 2 must create the new frontend foundation that later phases will fill in.

## 2. Definition of Done

Phase 2 is complete only when:

1. A generic `SessionBridge` exists and wraps the Phase 1 backend commands/events.
2. A generic `useSessionStore` exists and becomes the source of truth for session-centric state.
3. The frontend has a new session sidebar and workspace container.
4. Users can create, update, connect, disconnect, and remove sessions from the new shell.
5. The new shell is integrated into `App.tsx` behind a safe migration path.
6. The legacy UI still works.

## 3. Migration Strategy for Phase 2

Phase 2 must not replace the legacy App flow immediately.

Required strategy:

1. Add the new workspace path in parallel.
2. Keep the current legacy MAVLink layout accessible.
3. Gate the new workspace behind a temporary app-level switch, route, or render condition.
4. Do not remove any legacy buttons or overlays yet.

The output of Phase 2 is a working shell, not the final cutover.

## 4. Files to Add

Recommended additions:

- `src/services/SessionBridge.ts`
- `src/store/useSessionStore.ts`
- `src/components/session/SessionSidebar.tsx`
- `src/components/session/SessionWorkspace.tsx`
- `src/components/session/SessionToolbar.tsx`
- `src/components/session/SessionCreateDialog.tsx`
- `src/components/session/SessionEmptyState.tsx`

Optional:

- `src/components/session/SessionDebugSwitch.tsx`

## 5. Files to Modify

- `src/App.tsx`
- optionally `src/services/TauriBridge.ts` if compatibility helpers are reused temporarily

## 6. Task Breakdown

## Task 2.1 — Create `SessionBridge`

### Requirements

Implement typed wrappers for:

- `listSerialPorts`
- `listParsers`
- `createSession`
- `updateSession`
- `removeSession`
- `connectSession`
- `disconnectSession`
- `sendSessionText`
- `sendSessionHex`
- `sendSessionBytes`
- `sendSessionProtocolCommand`

Implement listeners for:

- `session-status`
- `session-raw-frames`
- `session-decoded-messages`
- `session-channel-descriptors`
- `session-channel-samples`
- `session-logs`

### Rules

- `SessionBridge` is the new preferred frontend API.
- `TauriBridge.ts` remains only for temporary legacy path support.

## Task 2.2 — Create `useSessionStore`

### Required state

- `sessionsById`
- `sessionOrder`
- `activeSessionId`
- `parserDescriptors`
- `sessionStatusById`
- `rawFramesBySession`
- `decodedGroupsBySession`
- `channelDescriptorsBySession`
- `channelSamplesBySession`
- `logsBySession`

### Required actions

- create / update / remove session definition
- set active session
- merge parser descriptors
- apply session status events
- apply raw frame events
- apply decoded message events
- apply channel descriptor events
- apply channel sample events
- apply log events

### Required selectors

- active session definition
- active session status
- active session capabilities
- active session raw frames
- active session decoded groups
- active session channel list
- active session logs

## Task 2.3 — Wire session event subscriptions

### Requirements

1. Subscribe once at app level for generic session events.
2. Route all event payloads into `useSessionStore`.
3. Ensure unsubscribe cleanup is correct.
4. Avoid duplicate subscriptions across renders.

## Task 2.4 — Implement `SessionSidebar`

### Required content

- session list
- active session highlight
- transport kind label
- parser id / display name
- connection status
- create session button
- remove session button
- bootloader entry

### Required behavior

- selecting a session updates `activeSessionId`
- removing a connected session must disconnect first
- create session opens the create dialog

## Task 2.5 — Implement `SessionCreateDialog`

### Required fields

- session name
- transport kind
- transport parameters
- parser selector
- parser-specific options

### Required initial support

- `serial`
- `tcp-client`
- `udp`
- `file` may remain hidden or disabled until Phase 7, but the form structure must not block it

### Required parser options support

- `raw`
- `mavlink`
- `hlog` may remain hidden or disabled until Phase 7, but the form structure must not block it

## Task 2.6 — Implement `SessionWorkspace`

### Required behavior

When no active session exists:

- show empty state

When a session exists:

- render `SessionToolbar`
- render placeholder tabs or panels for:
  - Raw
  - Send
  - Decoded
  - Plot
  - Protocol
  - Logs

These panels may be placeholders in Phase 2, but the container structure must be final enough that later phases only fill content.

## Task 2.7 — Integrate into `App.tsx`

### Required integration behavior

1. Keep legacy UI path intact.
2. Add a temporary path to render the new session shell.
3. Keep bootloader access available from both paths or from a shared location.
4. Do not delete legacy store usage yet.

Recommended approaches:

- temporary boolean switch
- dedicated dev route
- temporary top-level mode toggle

Any of these are acceptable if simple and explicit.

## 7. Verification

Required checks:

- `npm run build`
- `npm run typecheck`

Manual verification:

1. New shell renders.
2. Parser list loads from backend.
3. A session definition can be created.
4. A session definition can be edited or replaced.
5. A session can be connected from the new shell.
6. A session can be disconnected from the new shell.
7. The legacy UI path still launches and works.

## 8. Phase 2 Exit Constraint

Do not start Phase 3 until:

- `SessionBridge` is stable
- `useSessionStore` is the canonical store for all generic session events
- `SessionWorkspace` placeholders are in place
