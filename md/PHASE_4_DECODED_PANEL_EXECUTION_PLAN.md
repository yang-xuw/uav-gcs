# Phase 4 Decoded Panel Authoritative Execution Plan

Status: authoritative execution plan  
Document type: how-to / implementation specification  
Audience: engineer or coding agent implementing Phase 4  
Goal: make the new workspace capable of generic decoded-message inspection so it can replace the legacy MAVLink inspector functionally  
Scope: frontend decoded-message panel, only the minimum supporting store/workspace changes required for decoded inspection

Primary references:

- [DATA_WORKSPACE_REFACTOR_SPEC.md](./DATA_WORKSPACE_REFACTOR_SPEC.md)
- [PHASE_2_FRONTEND_SESSION_SHELL_EXECUTION_PLAN.md](./PHASE_2_FRONTEND_SESSION_SHELL_EXECUTION_PLAN.md)
- [PHASE_3_RAW_CONSOLE_SEND_PANEL_EXECUTION_PLAN.md](./PHASE_3_RAW_CONSOLE_SEND_PANEL_EXECUTION_PLAN.md)

## 1. Purpose

Phase 3 made the new workspace usable as a raw console.  
Phase 4 makes it usable as a structured protocol inspector.

After Phase 4, a user must be able to:

- open the `Decoded` tab for the active session
- see grouped decoded messages from any parser that exposes decoded output
- inspect count, rolling rate, and last-seen time per group
- search and select decoded groups
- inspect the latest ordered fields and metadata for a selected group

For MAVLink sessions, this phase must cover the practical job currently handled by the legacy `MavlinkInspector`.

## 2. Preconditions

Do not start Phase 4 work until all of the following are true.

1. Phase 3 is complete and accepted.
2. `npm run typecheck` passes.
3. `npm run build` passes.
4. The new shell still coexists safely with the legacy path.
5. The generic session event pipeline is still the only source of decoded data:
   - backend emits `session-decoded-messages`
   - `useSessionEvents` routes those events into `useSessionStore`
   - panel components do not subscribe to Tauri events directly

## 3. Definition of Done

Phase 4 is complete only when every item below is true.

1. The `Decoded` tab renders a working decoded-message inspector for the active session.
2. Parsers without decoded capability show a clear unavailable-state message instead of a placeholder.
3. Decoded groups are visible and grouped by backend-provided `messageKey`.
4. The panel shows count, rolling rate, and last-seen time correctly.
5. The panel supports search, selection, pause/resume, and clear.
6. The detail pane shows the latest ordered fields for the selected group.
7. The detail pane shows generic metadata when present.
8. MAVLink messages are inspectable from the new workspace without relying on the legacy overlay.
9. The legacy `MavlinkInspector` may still remain in the app temporarily, but it is no longer the only decoded inspection path.

## 4. Hard Rules

The implementing agent must follow all of these rules.

1. Do not add any new overlay window.
2. Do not register Tauri listeners inside decoded panel components.
3. Do not parse debug strings in the frontend to reconstruct fields.
4. Do not derive decoded groups from raw traffic or channel samples.
5. Do not introduce parser-specific branches for MAVLink layout inside the generic decoded panel.
6. Do not make the decoded panel depend on Phase 5 plot work or Phase 6 protocol-panel work.
7. Preserve backend field order exactly as received in `DecodedMessage.fields`.
8. Use backend-provided `messageKey` as the group identity. Do not invent a new grouping key in the frontend.
9. If group retention is capped, evict by oldest `lastSeenMs`, not by highest or lowest `count`.
10. Keep panel-only state local to the panel. Do not store query, selection, pause state, or rate refresh clock in the global store.

## 5. Non-goals

The following are explicitly out of scope for Phase 4.

- generic plot implementation
- protocol-specific command panels
- parser-template send UI
- HLOG file-session UI
- remote MAVLink SD-log UI
- draggable pane resizing
- message export
- pinned favorites
- per-column sort controls
- persistent decoded-panel state across app restarts

Do not expand scope into any of these items.

## 6. Files to Add

Required additions:

- `src/components/session/DecodedMessagesPanel.tsx`
- `src/components/session/DecodedMessageDetail.tsx`

Optional additions, only if they materially improve clarity:

- `src/components/session/DecodedGroupTable.tsx`
- `src/components/session/decodedFormat.ts`

## 7. Files to Modify

Required modifications:

- `src/store/useSessionStore.ts`
- `src/components/session/SessionWorkspace.tsx`

Optional modifications, only if needed for clarity:

- `src/services/SessionBridge.ts`

No backend changes are expected for Phase 4.  
If the implementing agent discovers a real backend contract gap, stop and document it instead of silently broadening scope.

## 8. Existing Backend Contract That Phase 4 May Assume

Phase 4 may assume the following data contract already exists.

Event:

- `session-decoded-messages`

Payload:

```ts
interface DecodedMessage {
  sessionId: string;
  messageKey: string;
  messageName: string;
  timestampMs: number;
  fields: DecodedField[];
  meta?: Record<string, number | string | boolean | null>;
}
```

Field variants:

- `number`
- `string`
- `boolean`
- `array`

Current MAVLink backend behavior that the frontend may rely on:

- `messageKey` already includes message name and source identity
- `messageName` is present
- `meta` currently includes MAVLink identifiers such as:
  - `messageId`
  - `systemId`
  - `componentId`
  - `packetSequence`

The generic decoded panel must display metadata generically.  
It must not special-case those MAVLink keys as required layout structure.

## 9. Store Contract for Phase 4

Phase 4 must use `useSessionStore` as the canonical decoded-data source.

### 9.1 Required decoded group model

Per session, decoded messages must be indexed by `messageKey`.

Each `DecodedMessageGroup` must track:

- `messageKey`
- `messageName`
- `count`
- `lastMessage`
- `lastSeenMs`
- `recentTimestamps`

### 9.2 Required store behavior

1. On every decoded event, merge into the group keyed by `messageKey`.
2. Increment `count`.
3. Replace `lastMessage` with the newest message.
4. Update `lastSeenMs` to `message.timestampMs`.
5. Keep `recentTimestamps` pruned to the rolling rate window.
6. Support `clearDecodedGroups(sessionId)`.

### 9.3 Required constants

Phase 4 must use these explicit decoded-rate constants.

- `RATE_WINDOW_MS = 5000`
- `RATE_DECAY_REFRESH_MS = 250`
- `MAX_RATE_TIMESTAMPS_PER_GROUP = 5000`
- `MAX_DECODED_GROUPS = 500`

These values are deliberate.

Reasons:

- a 5-second rate window matches the old inspector’s useful behavior
- 250 ms refresh keeps visible rate decay smooth enough
- 5000 timestamps avoids undercounting high-frequency telemetry inside the rate window
- 500 groups is a safe, explicit session-level cap

### 9.4 Required retention behavior

If the number of groups for one session exceeds `MAX_DECODED_GROUPS`:

1. sort groups by `lastSeenMs` descending
2. keep the newest `MAX_DECODED_GROUPS`
3. evict the older groups

Do not evict by `count`.  
Do not call the group-count cap a “per-group” cap.

### 9.5 Required selectors

The implementing agent may add helper selectors if they materially reduce panel complexity.

Useful examples:

- session-scoped decoded-group map selector
- session-scoped capability selector

Do not add a second long-lived derived decoded store.

## 10. Panel State Policy

Phase 4 must use this exact panel-local state policy.

### 10.1 Required local state

`DecodedMessagesPanel` must manage these locally:

- `query: string`
- `selectedMessageKey: string | null`
- `paused: boolean`
- decoded snapshot while paused
- snapshot capture time while paused
- local refresh tick for rolling-rate decay

### 10.2 On session change

When the `sessionId` prop changes, reset all panel-local state to defaults.

This includes:

- query
- selected group
- pause state
- paused snapshot
- paused capture time

### 10.3 On tab switch

Phase 4 does not need to preserve decoded-panel local state across tab unmount/remount.

The current `SessionWorkspace` tab model may continue rendering only the active tab.  
Do not add tab keep-alive behavior in this phase.

## 11. Required UI and Behavior Decisions

This section is authoritative. The implementing agent must not improvise different behavior unless this document is amended.

### 11.1 Layout

The decoded panel must use a two-pane layout inside the existing workspace tab:

- left pane: searchable decoded group list
- right pane: selected-group detail

Resizable split behavior is not required in Phase 4.

### 11.2 Capability handling

The `Decoded` tab must always mount the decoded panel component.

Inside the panel, render one of these states:

1. unsupported parser state
2. empty/no-traffic state
3. normal two-pane decoded inspector

Required unsupported state condition:

- parser capabilities are absent or `decodedView !== true`

Required unsupported state message intent:

- this parser/session does not expose decoded messages

### 11.3 Group identity and sorting

Group identity is exactly `messageKey`.

Required list ordering:

1. `messageName` case-insensitive ascending
2. `messageKey` ascending as tie-break

This ordering is intentional.  
Do not reorder the list by count, rate, or last-seen time in Phase 4, because constant row churn makes manual inspection worse.

### 11.4 Search semantics

Search must be case-insensitive.

The query must match against:

- `messageName`
- `messageKey`
- metadata keys
- metadata values converted to string

Search does not need to match field values in Phase 4.

### 11.5 Selection model

The panel must keep one explicit `selectedMessageKey`.

Required behavior:

1. If no selection exists and visible rows are available, select the first visible row.
2. Clicking a row sets `selectedMessageKey`.
3. Filtering does not have to mutate the stored selection.
4. The effective detail target is:
   - the selected row if it is still visible under the current filter
   - otherwise the first visible row
   - otherwise `null`
5. If clear removes all groups, selection becomes `null`.
6. If the selected group is evicted or disappears, fall back to the first visible row or `null`.

### 11.6 Rate calculation

Displayed rate must be computed from the rolling 5-second window.

Required calculation:

- `rateHz = timestampsWithinWindow / (RATE_WINDOW_MS / 1000)`

Required decay behavior:

1. Rate must decay toward zero even when no new messages arrive.
2. This requires a local refresh tick while the panel is live and not paused.
3. The refresh tick period must be `RATE_DECAY_REFRESH_MS`.

Do not wait for a new decoded message to recompute displayed rates.

### 11.7 Pause semantics

Pause must freeze the rendered decoded view, not the store.

Required behavior:

1. While not paused, the panel renders from the current store slice.
2. When pause is enabled, capture:
   - the current decoded group map
   - the current time used for displayed rates
3. While paused:
   - store ingestion continues globally
   - rendered rows stay frozen
   - displayed rates stay frozen
   - detail content stays frozen unless the user changes selection or query within the frozen snapshot
4. When resume is pressed, discard the snapshot and render current live data again.

### 11.8 Clear semantics

Clear uses `clearDecodedGroups(sessionId)`.

Required behavior:

1. Clear only the active session’s decoded groups.
2. If paused, the panel must remain visually empty until resume.
3. Clear must reset selection to `null`.
4. Clear must not send a backend command.

### 11.9 Empty-state behavior

Use explicit empty states.

Required cases:

1. unsupported parser:
   - show decoded-unavailable message
2. supported parser but disconnected or not ready:
   - show “connect to observe decoded messages” style message
3. supported parser and connected, but no groups exist:
   - show “no decoded messages observed yet” style message
4. supported parser with active query but zero matches:
   - show “no matching decoded groups” style message

### 11.10 Timestamp formatting

Display last-seen timestamps as local wall-clock time with milliseconds.

Required format intent:

- `HH:MM:SS.mmm`

### 11.11 Required list columns

The decoded group list must show:

- message name
- message key
- count
- rate in Hz
- last-seen time

Recommended layout:

- `messageName` as primary text
- `messageKey` as secondary muted text in the same cell
- numeric columns right-aligned

### 11.12 Detail pane content

The detail pane must show, for the effective selected group:

- `messageName`
- `messageKey`
- count
- rate
- last seen
- ordered field list from `lastMessage.fields`
- metadata section if metadata exists

### 11.13 Field rendering rules

Render field rows in backend order.

Required per-kind rendering:

- `number`: show numeric value and unit if present
- `string`: show raw string value
- `boolean`: show `true` or `false`
- `array`: show `JSON.stringify(value)`

Allow wrapping for long values.  
Do not truncate field values in the detail pane.

### 11.14 Metadata rendering rules

If `lastMessage.meta` exists and has at least one key:

- render a metadata section below the fields
- preserve key order as given by `Object.entries`
- render values as:
  - `null` → `null`
  - number/string/boolean → `String(value)`

If metadata is absent or empty, omit the section entirely.

## 12. Task Breakdown

## Task 4.0 — Preflight audit

Before implementing the decoded panel, verify the assumptions that Phase 4 depends on.

Required checks:

1. `npm run typecheck`
2. `npm run build`
3. `SessionWorkspace` still has the `Decoded` placeholder
4. `SessionBridge` still exposes `DecodedMessage`
5. `useSessionEvents` still routes `session-decoded-messages` into `useSessionStore`
6. `useSessionStore` still exposes:
   - `decodedGroupsBySession`
   - `applyDecodedMessages`
   - `clearDecodedGroups`
7. `selectActiveCapabilities` still reflects parser capability flags

If any of these checks fail, repair the prerequisite first and only then continue.

## Task 4.1 — Correct and finalize decoded group storage

This task is mandatory even if the current store already contains a partial decoded-group structure.

Required outcomes:

1. `DecodedMessageGroup` includes `lastSeenMs`.
2. `recentTimestamps` are pruned to the rolling rate window and bounded by `MAX_RATE_TIMESTAMPS_PER_GROUP`.
3. group retention uses explicit `MAX_DECODED_GROUPS`.
4. group eviction uses oldest `lastSeenMs`, not `count`.

Important note:

If the current implementation still caps `recentTimestamps` too aggressively, Phase 4 must fix it before the UI is considered correct.  
Otherwise high-frequency telemetry rates will be under-reported.

## Task 4.2 — Implement `DecodedMessagesPanel`

### Component contract

Required prop shape:

```ts
interface Props {
  sessionId: string;
}
```

The panel must read its own session-scoped data from `useSessionStore`.  
Do not rely on active-session selectors when a session-scoped selector is clearer.

### Required data reads

The panel must read:

- decoded groups for `sessionId`
- session status for `sessionId`
- parser capabilities for `sessionId`

### Required controls

- search input
- pause/resume toggle
- clear button

### Required visible summary

The toolbar must show at least:

- total decoded group count
- total decoded message count

When a query is active, showing visible filtered group count is recommended but not required.

### Required local derivation

The panel must derive:

- sorted group list
- filtered group list
- total message count
- effective selected group
- displayed rate values from the local refresh clock

Do not push these derivations into global store unless they are truly shared state.

## Task 4.3 — Implement `DecodedMessageDetail`

### Component contract

Minimum acceptable prop shape:

```ts
interface Props {
  group: DecodedMessageGroup | null;
  displayedRateHz: number;
}
```

Equivalent shapes are acceptable if they preserve the same responsibilities.

### Required detail behavior

1. If `group` is `null`, show a clear empty-detail message.
2. If `group` exists, show:
   - summary header
   - ordered field list
   - metadata section when present
3. The detail pane must reflect the effective selected row, not stale hidden selection.

## Task 4.4 — Port the useful interaction quality from legacy `MavlinkInspector`

Phase 4 must preserve the actually useful properties of the old inspector, without copying its overlay structure.

Required carry-over qualities:

- stable grouping
- rolling rate display
- fast live updates
- clearable state
- searchable group list
- readable latest-payload detail

Explicitly not required in Phase 4:

- full-screen overlay
- close button inside the panel
- draggable detail-pane resize handle
- MAVLink-specific ID columns as mandatory fixed layout

## Task 4.5 — Wire into `SessionWorkspace`

Replace only the `Decoded` placeholder:

- `decoded` → `DecodedMessagesPanel`

Keep these tabs unchanged in Phase 4:

- `raw`
- `send`
- `logs`
- `plot`
- `protocol`

Do not restructure the whole workspace layout in this phase.

## Task 4.6 — Verification and polish pass

Before declaring Phase 4 complete, perform one focused pass for the following.

Required checks:

1. No panel opens Tauri listeners directly.
2. No parser-specific MAVLink layout branch exists inside the generic decoded panel.
3. Rates decay without requiring new incoming messages.
4. High-frequency groups are not artificially rate-capped by a tiny timestamp buffer.
5. Clear and pause semantics match this document exactly.
6. Build and typecheck still pass.

## 13. Rejection Criteria

Phase 4 must be considered incorrect if any of the following is true.

- `Decoded` tab still shows a placeholder.
- parser `raw` opens the decoded tab and shows a blank or broken panel instead of an unavailable state.
- decoded groups are not keyed by `messageKey`.
- the panel re-parses raw strings to generate field detail.
- rates only update when new messages arrive and do not decay during quiet periods.
- high-frequency message rates are undercounted because timestamp retention is too small.
- clear removes data from the store but the paused panel refills unexpectedly.
- the implementation evicts decoded groups by `count` instead of by oldest `lastSeenMs`.
- the generic decoded panel depends on legacy `TauriBridge` MAVLink-only events.

## 14. Verification Procedure

Run all required checks.

### 14.1 Automated checks

- `npm run typecheck`
- `npm run build`

### 14.2 Manual verification

Required sequence:

1. Open the new workspace path.
2. Create a `raw` parser session.
3. Open the `Decoded` tab.
4. Confirm the panel reports decoded view unavailable for that parser.
5. Create or select a MAVLink session.
6. Connect it.
7. Open `Decoded`.
8. Confirm decoded groups begin to appear.
9. Confirm the list shows:
   - message name
   - message key
   - count
   - Hz
   - last seen
10. Confirm one group is selected automatically when data first appears.
11. Click another row and confirm detail switches.
12. Confirm detail shows the latest ordered field list.
13. Confirm metadata appears for MAVLink groups.
14. Search by:
   - message name
   - part of message key
   - MAVLink metadata value such as system/component/message id
15. Confirm filtering behaves correctly.
16. Observe a frequently repeating message and confirm rate changes over time.
17. Stop or reduce message flow and confirm rate decays toward zero without new messages.
18. Pause the panel.
19. Confirm new decoded traffic does not change the visible rows or visible rates.
20. While paused, change the search query and confirm filtering applies to the frozen snapshot.
21. While paused, click a different visible row and confirm detail updates within the frozen snapshot.
22. Clear while paused and confirm the panel remains empty visually.
23. Resume and confirm live data returns from the current store slice.
24. Clear while live and confirm decoded groups reset immediately.
25. Confirm the legacy path still works.

## 15. Exit Constraint

Do not start Phase 5 until the new decoded panel is already good enough to replace the legacy inspector functionally for everyday inspection work, even if the old overlay still remains in the codebase temporarily.
