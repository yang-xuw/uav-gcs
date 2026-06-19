# Phase 5 Generic Plot Panel Authoritative Execution Plan

Status: authoritative execution plan  
Document type: how-to / implementation specification  
Audience: engineer or coding agent implementing Phase 5  
Goal: make the new workspace capable of generic numeric-channel plotting so plotting no longer depends on MAVLink message-type field frames  
Scope: frontend generic plot panel, only the minimum supporting store/workspace changes required for channel-driven plotting

Primary references:

- [DATA_WORKSPACE_REFACTOR_SPEC.md](./DATA_WORKSPACE_REFACTOR_SPEC.md)
- [PHASE_4_DECODED_PANEL_EXECUTION_PLAN.md](./PHASE_4_DECODED_PANEL_EXECUTION_PLAN.md)
- [uplot_doc.md](./uplot_doc.md)
- current implementation reference: `src/components/TelemetryPlot.tsx`

## 1. Purpose

Phase 4 made the new workspace usable as a decoded inspector.  
Phase 5 makes it usable as a generic numeric plotting workspace.

After Phase 5, a user must be able to:

- open the `Plot` tab for the active session
- see available numeric channels for that session
- create one or more charts
- add one or more channels to each chart
- view charts driven by generic `channelKey` data
- pause/resume a chart
- zoom and pan
- switch Y scaling between auto and fixed
- clear plot samples for the active session

For MAVLink sessions, this phase must cover the practical job currently handled by the legacy `TelemetryPlot` overlay, but through generic channel descriptors and channel samples.

## 2. Preconditions

Do not start Phase 5 work until all of the following are true.

1. Phase 4 is complete and accepted.
2. `npm run typecheck` passes.
3. `npm run build` passes.
4. The new shell still coexists safely with the legacy path.
5. The generic session event pipeline is still the only source of plot data:
   - backend emits `session-channel-descriptors`
   - backend emits `session-channel-samples`
   - `useSessionEvents` routes those events into `useSessionStore`
   - plot components do not subscribe to Tauri events directly
6. The current plot tab is still a placeholder in the new workspace.

## 3. Definition of Done

Phase 5 is complete only when every item below is true.

1. The `Plot` tab renders a working generic plot panel for the active session.
2. Parsers without numeric-channel capability show a clear unavailable-state message instead of a placeholder.
3. Available channels are listed by generic channel descriptor data, not by MAVLink message type.
4. Users can create multiple charts.
5. Each chart can plot one or more selected `channelKey` series.
6. X-axis uses session-relative time, not overlay-open time.
7. Charts support pause/resume, drag pan/zoom, wheel zoom, reset zoom, Y auto/fixed mode, and resize.
8. Plot sample clearing works for the active session and does not remove channel descriptors.
9. MAVLink numeric channels are plottable from the new workspace without relying on the legacy plot overlay.
10. The legacy `TelemetryPlot` overlay may still remain in the app temporarily, but it is no longer the only useful plotting path.

## 4. Hard Rules

The implementing agent must follow all of these rules.

1. Do not add any new overlay window.
2. Do not use `TelemetryBuffer` in the new plot path.
3. Do not use `TauriBridge` plot-specific helpers in the new plot path.
4. Do not group plot data by MAVLink message type.
5. Do not parse decoded strings or raw frames in the frontend to produce plot data.
6. Do not add protocol-specific branches inside the generic plot panel for MAVLink channel selection.
7. Do not introduce a second long-lived global plot buffer outside `useSessionStore`.
8. Do not use overlay-open time as the X-axis origin.
9. Continue using `uPlot` in Phase 5. Do not introduce a new charting library in this phase.
10. If chart retention or view state is local, keep it local to `PlotPanel` / `PlotChartPanel`. Do not move chart UI state into `useSessionStore`.

## 5. Non-goals

The following are explicitly out of scope for Phase 5.

- protocol-specific command panels
- HLOG file-session UI
- MAVLink remote SD-log UI
- multi-Y-axis unit-aware plotting
- plot export
- annotations
- smoothing / filtering
- persistent chart layout across app restarts
- custom series color editor
- synchronized cursors between charts

Do not expand scope into any of these items.

## 6. Files to Add

Required additions:

- `src/components/session/PlotPanel.tsx`
- `src/components/session/PlotChartPanel.tsx`

Optional additions, only if they materially improve clarity:

- `src/components/session/ChannelPicker.tsx`
- `src/components/session/plotModel.ts`
- `src/components/session/plotTransform.ts`

## 7. Files to Modify

Required modifications:

- `src/store/useSessionStore.ts`
- `src/components/session/SessionWorkspace.tsx`

Optional modifications, only if needed for clarity:

- `src/components/session/DecodedMessagesPanel.tsx`
- `src/index.css`

No backend changes are expected for Phase 5.  
If the implementing agent discovers a real backend contract gap, stop and document it instead of silently broadening scope.

## 8. Existing Backend Contract That Phase 5 May Assume

Phase 5 may assume the following data contract already exists.

Events:

- `session-channel-descriptors`
- `session-channel-samples`

Payloads:

```ts
interface ChannelDescriptor {
  sessionId: string;
  channelKey: string;
  displayName: string;
  unit?: string;
  sourceMessageName?: string;
  sourceFieldKey?: string;
  tags?: string[];
}

interface ChannelSample {
  sessionId: string;
  timestampMs: number;
  channelKey: string;
  value: number;
}
```

The frontend plot path must consume these generic events only.  
It must not depend on:

- `TelemetryBuffer`
- MAVLink message frame names
- MAVLink field-name extraction in the plot layer

## 9. Store and Timebase Contract for Phase 5

Phase 5 must use `useSessionStore` as the canonical numeric-channel data source.

### 9.1 Required existing store slices

- `channelDescriptorsBySession`
- `channelSamplesBySession`
- `sessionStartedAtMsById`

### 9.2 Required existing store actions

- `clearChannelSamples(sessionId)`

### 9.3 Required channel sample model

Buffering remains:

```ts
sessionId -> channelKey -> ChannelSample[]
```

The store remains the only long-lived numeric sample buffer.

### 9.4 Required X-axis conversion contract

For live sessions, the X-axis must use:

```ts
sessionRelativeSeconds = (sample.timestampMs - sessionStartedAtMs) / 1000
```

This is mandatory.

### 9.5 Required `sessionStartedAtMs` semantics

`sessionStartedAtMsById[sessionId]` must represent the start time of the current runtime connection period, not the first historical connection ever made by that session definition.

Therefore Phase 5 must ensure one correct implementation strategy exists:

1. on a fresh `connected` transition, record the new start time
2. when the session returns to `idle`, clear the previous start time

Equivalent logic is acceptable if and only if reconnecting the same session causes X-axis time to start near zero again.

This correction is mandatory for Phase 5 because otherwise live plot X values drift across reconnects.

### 9.6 File-session forward-compatibility rule

Phase 5 must structure X-axis conversion so that later file/HLOG sessions work without changing chart internals.

Required rule:

- if `sessionStartedAtMs === 0`, treat `sample.timestampMs` as already session-relative milliseconds from the source

This is for Phase 7 compatibility.  
Phase 5 does not need to implement file-session UI yet.

### 9.7 Channel availability rule

The visible channel list for a session must be built from the union of:

- known `ChannelDescriptor[]`
- keys present in `channelSamplesBySession[sessionId]`

If a channel has samples but no descriptor, the UI must still make it plottable using a fallback descriptor:

- `displayName = channelKey`
- no unit
- no source metadata

This avoids silent invisibility if descriptors are delayed or missing.

### 9.8 Allowed store changes

The implementing agent may add helper selectors if they materially reduce panel complexity.

Useful examples:

- session-scoped descriptor selector
- session-scoped sample-map selector
- session-scoped numeric-capability selector

Do not add a new global plot-buffer layer.

## 10. Plot State Model

All chart layout and interaction state in Phase 5 is frontend-local.

### 10.1 Required chart config model

Minimum acceptable chart config:

```ts
type DragMode = 'pan' | 'zoom';
type YMode = 'auto' | 'fixed';

interface PlotChartConfig {
  id: string;
  selectedChannelKeys: string[];
  height: number;
  paused: boolean;
  dragMode: DragMode;
  yMode: YMode;
  fixedYRange: { min: number; max: number } | null;
}
```

Equivalent naming is acceptable if responsibilities remain the same.

### 10.2 Required default chart config

New charts must start with:

- empty `selectedChannelKeys`
- `height = 240`
- `paused = false`
- `dragMode = 'pan'`
- `yMode = 'auto'`
- `fixedYRange = null`

### 10.3 Required local runtime state

Each chart may also keep local runtime refs/state for:

- current uPlot instance
- current zoomed X range
- current visible Y range
- whether the chart is following live tail
- paused data snapshot

This runtime state must stay local to the chart component.

## 11. Required UI and Behavior Decisions

This section is authoritative. The implementing agent must not improvise different behavior unless this document is amended.

### 11.1 Panel layout

`PlotPanel` must use this high-level structure:

1. panel toolbar
2. chart stack area

Each chart is self-contained and includes its own channel-picker controls.  
Do not introduce a global “active chart target” side panel in Phase 5.

### 11.2 Capability handling

Inside `PlotPanel`, render one of these states:

1. unsupported parser state
2. empty/no-channel state
3. no-chart-created state
4. normal chart stack

Required unsupported state condition:

- parser capabilities are absent or `numericChannels !== true`

Required unsupported state message intent:

- this parser/session does not expose numeric channels

### 11.3 Channel search semantics

Channel search must be case-insensitive.

The query must match against:

- `displayName`
- `channelKey`
- `sourceMessageName`
- `sourceFieldKey`
- `tags`

### 11.4 Channel list presentation

Each selectable channel entry must show:

- `displayName` as primary text
- `channelKey` as secondary text
- unit when present

If the descriptor is synthesized from samples only, showing just `channelKey` is acceptable.

### 11.5 Chart creation and removal

Required behavior:

1. `Add Chart` creates a new empty chart using the default config.
2. Users can remove a chart.
3. Multiple charts are supported.
4. Removing a chart does not affect session sample buffers or other charts.

### 11.6 Channel selection semantics

Each chart manages its own selected channels.

Required behavior:

1. A chart may contain one or more channels.
2. Toggling a channel adds or removes that `channelKey` from the chart.
3. The chart must never store MAVLink concepts like `messageType` or `selectedFields`.
4. If a chart has zero selected channels, show a clear empty-selection message in that chart.

### 11.7 Required sample-to-series transformation

This part is critical and must not be improvised loosely.

For each chart:

1. read selected channel sample arrays from the session store
2. convert each sample timestamp to session-relative seconds
3. build a sorted unique shared X array from the union of timestamps across selected channels
4. for each selected channel:
   - map its own samples onto the shared X array
   - if multiple samples for the same channel share the same timestamp, keep the latest sample for that timestamp
   - where the channel has no sample for a given shared X, represent that point as a gap value appropriate for the plotting library

### 11.8 Sparse-series rendering rule

The rendered line for a channel must visually connect that channel’s successive real sample points even when other selected channels contribute interleaved timestamps.

This means the implementation must not render artificial breaks at every foreign timestamp.

If using `uPlot`, configure the series behavior accordingly so sparse aligned series still render as continuous lines across missing-value slots where appropriate.

### 11.9 X-axis live-follow behavior

Phase 5 must implement explicit live-follow behavior.

Required constants:

- `DEFAULT_LIVE_WINDOW_SECONDS = 5`

Required behavior:

1. When a chart first receives data, show:
   - full extent if the buffered extent is shorter than 5 seconds
   - otherwise the latest 5 seconds
2. While the chart is in follow-live mode and not paused:
   - new data advances the X max
   - current X window width is preserved
3. Any manual pan or manual zoom disables follow-live for that chart.
4. `Reset Zoom` re-enables follow-live.

### 11.10 Y-axis behavior

Required modes:

- `auto`
- `fixed`

Required `auto` behavior:

1. derive Y range from visible finite points in the current X window
2. add 10% padding
3. if visible range is degenerate, still provide a usable non-zero span

Required `fixed` behavior:

1. preserve a chart-local fixed Y range
2. toggling `auto -> fixed` captures the current visible Y range
3. toggling `fixed -> auto` clears the stored fixed range

### 11.11 Pause semantics

Pause must freeze the rendered chart view, not the store.

Required behavior:

1. While not paused, the chart renders from the current store slice.
2. When pause is enabled, capture the chart’s effective data snapshot and visible scale state.
3. While paused:
   - store ingestion continues globally
   - rendered series stay frozen
   - visible scales stay frozen
4. When resume is pressed, discard the snapshot and render current live data again.

### 11.12 Clear semantics

Phase 5 requires one session-level clear action in `PlotPanel`.

Required behavior:

1. `Clear Data` must call `clearChannelSamples(sessionId)`.
2. Clearing samples affects all charts for the active session.
3. Clearing samples must not remove channel descriptors.
4. Existing chart configs remain in place after clear.
5. If charts are paused, clear must also leave their paused view visually empty until resume.

Phase 5 does not require a per-chart local buffer clear action.  
Do not add one unless it is strictly necessary for implementation symmetry.

### 11.13 Reset Zoom behavior

Each chart must provide `Reset Zoom`.

Required behavior:

1. re-enable follow-live
2. recompute X view according to the live-follow rules
3. recompute Y according to current Y mode

### 11.14 Drag and wheel behavior

Required interactions:

- wheel zoom
- drag pan
- drag zoom

Required rule:

- drag behavior is controlled by chart-local `dragMode`

### 11.15 Chart resizing

Each chart must be vertically resizable.

Required rules:

- resize via a bottom drag handle
- minimum chart height: `120px`
- resizing one chart must not affect other charts

### 11.16 Empty-state behavior

Use explicit empty states.

Required cases:

1. unsupported parser:
   - show numeric-channel-unavailable message
2. supported parser but no known numeric channels yet:
   - if disconnected, show “connect to observe numeric channels” style message
   - if connected, show “no numeric channels observed yet” style message
3. supported parser with known channels but no charts:
   - show “create a chart and select channels” style message
4. chart with zero selected channels:
   - show “select channels to plot” style message

### 11.17 Styling and legend behavior

Use a stable deterministic color palette per chart.

Required behavior:

- a selected channel’s series color is stable while that chart exists
- the chart must show a small legend or series label area identifying plotted channels

Tooltip behavior is optional in Phase 5.

## 12. Task Breakdown

## Task 5.0 — Preflight audit

Before implementing the generic plot panel, verify the assumptions that Phase 5 depends on.

Required checks:

1. `npm run typecheck`
2. `npm run build`
3. `SessionWorkspace` still has the `Plot` placeholder
4. `SessionBridge` still exposes:
   - `ChannelDescriptor`
   - `ChannelSample`
5. `useSessionEvents` still routes:
   - `session-channel-descriptors`
   - `session-channel-samples`
6. `useSessionStore` still exposes:
   - `channelDescriptorsBySession`
   - `channelSamplesBySession`
   - `clearChannelSamples`
   - `sessionStartedAtMsById`
7. `selectActiveCapabilities` still reflects `numericChannels`

If any of these checks fail, repair the prerequisite first and only then continue.

## Task 5.1 — Correct and finalize session-relative timebase behavior

This task is mandatory before chart implementation.

Required outcomes:

1. `sessionStartedAtMsById` correctly resets across reconnect cycles.
2. a helper or local utility exists for converting `timestampMs` to session-relative seconds
3. plot code no longer has any dependency on legacy global `getGlobalT0()`

Important note:

If reconnecting the same session definition does not restart X near zero, Phase 5 is not correct.

## Task 5.2 — Finalize session-scoped channel access model

Required outcomes:

1. plot channel availability is derived from descriptors plus fallback sample keys
2. helper selectors may be added if they materially simplify chart code
3. no new global plot buffer is introduced

## Task 5.3 — Implement `PlotPanel`

### Component contract

Required prop shape:

```ts
interface Props {
  sessionId: string;
}
```

### Required data reads

The panel must read:

- parser capabilities for `sessionId`
- session status for `sessionId`
- channel descriptors for `sessionId`
- channel sample map for `sessionId`

### Required toolbar actions

- `Add Chart`
- `Clear Data`

### Required toolbar summary

Show at least:

- known channel count
- chart count

### Required state ownership

`PlotPanel` owns:

- chart list
- chart add/remove
- session-level clear
- unsupported / empty / no-chart state routing

## Task 5.4 — Implement `PlotChartPanel`

### Component contract

Minimum acceptable prop shape:

```ts
interface Props {
  sessionId: string;
  config: PlotChartConfig;
  availableChannels: ChannelDescriptor[];
  sampleMap: Record<string, ChannelSample[]>;
  sessionStartedAtMs: number;
  onConfigChange: (next: PlotChartConfig) => void;
  onRemove: () => void;
  clearEpoch: number;
}
```

Equivalent shapes are acceptable if responsibilities remain the same.

`clearEpoch` is one acceptable mechanism for forcing paused charts to empty themselves on session clear.  
Equivalent explicit mechanisms are acceptable.

### Required per-chart controls

- channel search input or picker
- channel toggles
- reset zoom
- drag mode toggle
- auto/fixed Y toggle
- pause/resume
- remove chart

### Required chart rendering path

Use `uPlot` and adapt the old chart-interaction logic only after removing all message-type assumptions.

Do not carry forward these old concepts:

- `messageType`
- `selectedFields`
- `getAvailableTypes()`
- `getFieldNames()`
- `getBuffer()`
- `clearGlobalBuffer()`

## Task 5.5 — Reuse the useful parts of legacy `TelemetryPlot`

Phase 5 must preserve the useful interaction quality of the old overlay, but through the generic channel model.

Required carry-over interactions:

- multiple charts
- pause/resume
- wheel zoom
- drag pan
- drag zoom
- auto/fixed Y
- reset zoom
- chart resizing
- stable per-series colors

Explicitly not required in Phase 5:

- plot debug log panel
- max buffer size manual input
- overlay close button inside the panel
- MAVLink message-type dropdown

## Task 5.6 — Wire into `SessionWorkspace`

Replace only the `Plot` placeholder:

- `plot` → `PlotPanel`

Keep these tabs unchanged in Phase 5:

- `raw`
- `send`
- `decoded`
- `logs`
- `protocol`

Do not restructure the whole workspace layout in this phase.

## Task 5.7 — Verification and polish pass

Before declaring Phase 5 complete, perform one focused pass for the following.

Required checks:

1. no plot code imports or calls `TelemetryBuffer`
2. no plot code imports or calls legacy plot-specific `TauriBridge` helpers
3. no chart config contains `messageType` or `selectedFields`
4. reconnecting a session resets plot X near zero
5. session-level clear empties all charts but preserves descriptors and chart configs
6. charts with mixed sample cadences still render continuous series rather than artificial broken segments
7. build and typecheck still pass

## 13. Rejection Criteria

Phase 5 must be considered incorrect if any of the following is true.

- `Plot` tab still shows a placeholder.
- parser `raw` opens the plot tab and shows a blank or broken panel instead of a numeric-channel unavailable state.
- the new plot path imports `TelemetryBuffer`.
- the new plot path depends on MAVLink message-type grouping.
- chart config still contains `messageType` or field-selection-by-message concepts.
- X-axis is still based on overlay-open time or legacy global T0.
- reconnecting the same session does not restart relative X near zero.
- clear removes chart configs instead of only clearing session sample buffers.
- clear deletes channel descriptors.
- the implementation introduces a new charting library instead of reusing `uPlot`.
- sparse multi-channel charts render with artificial line breaks at every foreign timestamp.

## 14. Verification Procedure

Run all required checks.

### 14.1 Automated checks

- `npm run typecheck`
- `npm run build`

### 14.2 Manual verification

Required sequence:

1. Open the new workspace path.
2. Create a `raw` parser session.
3. Open the `Plot` tab.
4. Confirm the panel reports numeric channels unavailable for that parser.
5. Create or select a MAVLink session.
6. Connect it.
7. Open `Plot`.
8. Confirm numeric channels begin to appear.
9. Confirm channel entries show display name and channel key.
10. Create one chart.
11. Add `mavlink.ATTITUDE.roll`.
12. Confirm the chart starts updating.
13. Add `mavlink.ATTITUDE.pitch` to the same chart.
14. Confirm both series render.
15. Create a second chart.
16. Add a different channel such as `mavlink.GLOBAL_POSITION_INT.relative_alt`.
17. Confirm the second chart updates independently.
18. Pause the first chart and confirm it freezes while the second chart can continue updating.
19. Resume the first chart and confirm it catches up to current store data.
20. Pan a chart and confirm follow-live stops.
21. Use wheel zoom and drag zoom.
22. Press `Reset Zoom` and confirm follow-live resumes.
23. Toggle Y mode between auto and fixed.
24. Resize a chart vertically.
25. Press session-level `Clear Data`.
26. Confirm all charts become empty immediately.
27. Confirm channel list remains available after clear.
28. Disconnect and reconnect the same session.
29. Confirm plotted X restarts near zero for new incoming samples.
30. Confirm the legacy path still works.

## 15. Exit Constraint

Do not start Phase 6 until the new plot panel is already good enough to replace the legacy plot overlay for everyday MAVLink numeric plotting work, even if the old overlay still remains in the codebase temporarily.
