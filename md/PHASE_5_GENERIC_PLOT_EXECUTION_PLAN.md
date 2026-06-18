# Phase 5 Generic Plot Execution Plan

Status: executable implementation plan  
Scope: generic channel-driven plotting  
Primary references:

- [DATA_WORKSPACE_REFACTOR_SPEC.md](./DATA_WORKSPACE_REFACTOR_SPEC.md)
- [md/uplot_doc.md](./uplot_doc.md)

## 1. Goal

Replace MAVLink-field-coupled plotting with a generic plot panel that works from channel descriptors and channel samples.

## 2. Definition of Done

Phase 5 is complete only when:

1. The new workspace plot panel can list available channels for the active session.
2. Charts are driven by channel keys, not by MAVLink message types.
3. Existing useful interactions from the current plot are preserved where practical.
4. MAVLink plotting works in the new workspace without relying on the legacy plot overlay.

## 3. Files to Add

- `src/components/session/PlotPanel.tsx`
- `src/components/session/PlotChartPanel.tsx`
- optionally `src/components/session/ChannelPicker.tsx`

## 4. Files to Modify

- `src/store/useSessionStore.ts`
- `src/components/session/SessionWorkspace.tsx`

Current implementation reference:

- `src/components/TelemetryPlot.tsx`

## 5. Task Breakdown

## Task 5.1 — Finalize channel sample buffering in store

### Required model

Buffer by:

```ts
sessionId -> channelKey -> samples[]
```

### Required behavior

- bounded sample retention
- append-only while live
- clear per session
- efficient selector path for chart reads

## Task 5.2 — Implement channel list / picker

### Required features

- list available channels for active session
- search/filter channels
- add selected channels to a chart
- create multiple charts

### Required empty-state behavior

- if no numeric channels exist, show clear explanatory empty state

## Task 5.3 — Build generic chart model

### Required chart config

- chart id
- selected channel keys
- height
- paused
- y auto/fixed
- drag mode

### Rules

- chart config must not include MAVLink-specific concepts like `messageType`

## Task 5.4 — Reuse and adapt current plotting behavior

Required preserved interactions where feasible:

- multiple charts
- pause/resume
- auto/fixed Y
- drag pan
- drag zoom
- wheel zoom
- chart resizing
- clear buffer

### Required refactor

Port logic from current `TelemetryPlot.tsx` only after removing assumptions that input is:

- grouped by message type
- delivered as MAVLink field frames

## Task 5.5 — X-axis behavior

### Requirements

- live sessions use session-relative time
- file/HLOG sessions will later use source `time_ms`
- do not use overlay-open time anymore

Phase 5 must already structure the code so Phase 7 HLOG integration only swaps the sample source, not the chart internals.

## Task 5.6 — Wire into workspace

### Required behavior

- Plot tab renders `PlotPanel`
- channels come from active session only
- empty-state UI appears when parser capabilities do not include numeric channels

## 6. Verification

Required checks:

- `npm run build`
- `npm run typecheck`

Manual verification:

1. Create a MAVLink session.
2. Connect it.
3. Observe channel list populate.
4. Add `mavlink.ATTITUDE.roll` to a chart.
5. Add multiple channels to one chart.
6. Create multiple charts.
7. Pause/resume a chart.
8. Zoom and pan.
9. Clear plot data.

## 7. Phase 5 Exit Constraint

Do not start Phase 6 until generic plotting is functionally complete and no longer depends on the legacy `TelemetryPlot` data model.
