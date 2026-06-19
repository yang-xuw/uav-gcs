# Phase 5 Remediation Checklist

Status: required follow-up after the current Phase 5 implementation  
Audience: engineer or AI agent responsible for fixing the current Phase 5 implementation  
Priority: must be completed before starting Phase 6  
Primary references:

- [PHASE_5_GENERIC_PLOT_EXECUTION_PLAN.md](./PHASE_5_GENERIC_PLOT_EXECUTION_PLAN.md)
- [DATA_WORKSPACE_REFACTOR_SPEC.md](./DATA_WORKSPACE_REFACTOR_SPEC.md)

## 1. Purpose

This document defines the exact corrections required for the current Phase 5 implementation.

The current Phase 5 implementation is close, but it is not yet correct enough to serve as the stable base for Phase 6.

The main problems are concentrated in generic plot behavior:

- sparse aligned series still render with artificial breaks
- initial X view and `Reset Zoom` do not follow the Phase 5 live-window contract
- auto Y scaling is not derived from the visible X window
- live transport samples can be reinterpreted as file-relative timestamps after disconnect

This checklist is authoritative. The next implementing agent must satisfy every mandatory item before Phase 6 is considered allowed to start.

## 2. Summary of Current Problems

The current implementation has the following confirmed issues:

1. `PlotChartPanel` builds sparse aligned series correctly, but configures line rendering in a way that still breaks lines at foreign timestamps.
2. The first rendered X window always expands to at least 5 seconds, even when the buffered extent is shorter than 5 seconds.
3. `Reset Zoom` always restores the latest 5 seconds instead of applying the same full-extent-vs-5-second rule used by the Phase 5 plan.
4. Auto Y scaling scans the full dataset instead of only the currently visible X window.
5. Auto Y scaling is not guaranteed to recompute when the visible X range changes by pan/zoom.
6. `Reset Zoom` currently auto-scales Y even when the chart is in fixed-Y mode.
7. The live/file timeline distinction is inferred from `sessionStartedAtMs === 0`, which becomes incorrect after a live session disconnects while buffered live samples still remain in the store.
8. Reconnect behavior is still underspecified at the runtime-buffer boundary, which risks mixing two live connection periods into one chart buffer with incompatible X-axis origins.

## 3. Hard Rule

Do not start Phase 6 until every item in section 4 marked `MUST` is complete and verified.

## 4. Required Fixes

## 4.1 MUST — Sparse aligned series must not render artificial breaks

### Current problem

The current chart transformation correctly builds a shared X array from the union of timestamps across selected channels, but the rendered line still breaks wherever a channel has `null` slots caused only by timestamps belonging to other channels.

This violates section 11.8 of the Phase 5 plan.

### Required behavior

For any selected channel:

1. its real successive sample points must remain visually connected
2. foreign timestamps contributed by other selected channels must not create visible breaks
3. missing samples must not be forward-filled or interpolated into invented numeric values

### Required implementation change

Modify:

- `src/components/session/PlotChartPanel.tsx`

Required rules:

1. Keep the aligned sparse-data model from section 11.7 of the Phase 5 plan.
2. Configure `uPlot` series rendering so sparse aligned series visually span missing-value slots where appropriate.
3. Do not replace missing points with duplicated numeric values just to force continuity.

### Not acceptable

The following are not acceptable fixes:

- keeping `spanGaps: false`
- forward-filling a channel’s previous value into foreign timestamps
- introducing interpolated points that never existed in the source data

### Acceptance criteria

- with two selected channels sampled at different cadences, each channel still renders as one continuous line across foreign timestamps
- adding or removing a second sparse channel does not fragment the first channel’s line
- the plotted Y values remain source-true at real sample timestamps

## 4.2 MUST — Initial X view and `Reset Zoom` must obey the same live-window contract

### Current problem

The current implementation forces the initial X range to at least 5 seconds and forces `Reset Zoom` to the latest 5 seconds unconditionally.

This violates section 11.9 and section 11.13 of the Phase 5 plan.

### Required behavior

The chart must use one shared rule for:

- first data render
- `Reset Zoom`

That rule is:

1. if buffered X extent is shorter than 5 seconds, show the full extent
2. otherwise show the latest 5 seconds

After the first view is established:

1. while follow-live is active and the chart is not paused, new data must advance the X max
2. the current visible X window width must be preserved exactly
3. manual pan or manual zoom must disable follow-live
4. `Reset Zoom` must re-enable follow-live and re-apply the same rule above

### Required implementation change

Modify:

- `src/components/session/PlotChartPanel.tsx`

Required structure:

1. Extract one shared helper for computing the follow-live X window from the current buffered extent.
2. Use that helper both on first render and on `Reset Zoom`.
3. In follow-live update logic, preserve the current visible window width instead of forcing a minimum 5-second width on every update.

### Not acceptable

The following are not acceptable fixes:

- using one rule for initial render and a different rule for `Reset Zoom`
- forcing a 5-second window when only 1–4 seconds of data exist
- expanding a short initial window to 5 seconds automatically during later live-follow updates

### Acceptance criteria

- if total buffered extent is 2.4 seconds, the first render shows 2.4 seconds, not 5 seconds
- if total buffered extent is 12 seconds, the first render shows the latest 5 seconds
- after manual pan/zoom, live follow stops
- after `Reset Zoom`, live follow resumes
- `Reset Zoom` on a short buffer restores full extent, not a forced 5-second window

## 4.3 MUST — Auto Y scaling must be derived from the visible X window only

### Current problem

The current `autoScaleY()` scans all buffered points across the full dataset. It does not derive the range from the currently visible X window, and it is not guaranteed to rerun after X-range changes caused by drag or wheel interactions.

In addition, `Reset Zoom` currently auto-scales Y even when the chart is in fixed-Y mode.

This violates section 11.10 and section 11.13 of the Phase 5 plan.

### Required behavior

When `yMode === 'auto'`:

1. Y range must be computed only from finite points whose X value falls inside the current visible X window
2. the computed range must include 10% padding
3. degenerate visible ranges must still produce a usable non-zero span
4. whenever the visible X range changes, auto Y must be recomputed

The following interactions must trigger an auto-Y recomputation when the chart is in auto mode:

- first render
- live-follow updates
- drag pan
- drag zoom
- wheel X zoom
- `Reset Zoom`

When `yMode === 'fixed'`:

1. `Reset Zoom` must leave Y in fixed mode
2. `Reset Zoom` must reapply the stored fixed Y range
3. no auto-scaling logic may overwrite the stored fixed Y range

### Required implementation change

Modify:

- `src/components/session/PlotChartPanel.tsx`

Required structure:

1. Replace the current full-dataset `autoScaleY()` helper with a helper that accepts the current visible X range.
2. Recompute auto Y immediately after any interaction that changes X scale while `yMode === 'auto'`.
3. Branch `Reset Zoom` behavior by current Y mode:
   - auto mode: recompute visible-window auto Y
   - fixed mode: restore the stored fixed Y range

### Not acceptable

The following are not acceptable fixes:

- scanning the full dataset for auto Y
- recomputing auto Y only on new samples, but not after manual pan/zoom
- calling auto-scale inside `Reset Zoom` when the chart is in fixed mode
- clearing a valid fixed Y range during `Reset Zoom`

### Acceptance criteria

- zooming into a narrow X interval with small Y variation visibly tightens the Y range
- panning to a different X interval updates Y range in auto mode
- switching to fixed mode preserves the current visible Y range
- `Reset Zoom` in fixed mode restores the correct X view while keeping the stored fixed Y range intact

## 4.4 MUST — Live transport timelines and file-relative timelines must be explicitly separated

### Current problem

The current chart logic uses this inference:

- `sessionStartedAtMs === 0` means file-relative timestamps

That inference is not safe for transport/live sessions, because the store currently removes `sessionStartedAtMsById[sessionId]` on `idle` / `error` even when buffered live samples still remain in `channelSamplesBySession[sessionId]`.

This causes old live epoch timestamps to be reinterpreted as already-relative timestamps after disconnect, which corrupts the X axis immediately.

### Required behavior

The implementation must explicitly distinguish:

1. transport/live runtime-relative timelines
2. source-relative file timelines

This distinction must not be inferred only from `sessionStartedAtMs === 0`.

For the current transport-based Phase 5 plot path:

1. buffered live samples must continue to use the live runtime start required to interpret them correctly after disconnect
2. disconnecting a live session must not corrupt the X axis of already-buffered live data
3. reconnecting the same live session must restart X near zero for the new runtime period
4. one channel buffer must never silently mix samples from two live runtime periods that require different X-axis origins

### Required implementation policy

For this remediation, the implementation must adopt the following explicit policy:

1. introduce an explicit timeline-mode contract at the panel/chart boundary
   - example naming: `timelineMode: 'runtime-relative' | 'source-relative'`
2. current transport/live sessions in Phase 5 must use `runtime-relative`
3. future file/HLOG sessions may use `source-relative`
4. do not let transport/live charts fall back to `source-relative` merely because `sessionStartedAtMs` is absent
5. on a fresh reconnect of the same transport session, old buffered live samples must not be mixed into the new runtime period
6. the required reconnect policy for this remediation is:
   - clear that session’s channel samples before or at the start of the new connected runtime period
   - then record the new `sessionStartedAtMs`

This reconnect policy is required because it is the smallest correct policy that prevents one buffer from containing samples requiring two different runtime origins.

### Required implementation change

Modify:

- `src/components/session/PlotPanel.tsx`
- `src/components/session/PlotChartPanel.tsx`
- `src/store/useSessionStore.ts`

Required rules:

1. `toRelSec()` must use the explicit timeline mode, not `startedAtMs === 0`, to decide how to interpret timestamps.
2. The store/runtime flow must preserve a valid live start time for buffered live samples until those samples are cleared.
3. A reconnect path must explicitly clear old live numeric samples before the new runtime period begins accumulating into the same session buffer.

### Not acceptable

The following are not acceptable fixes:

- continuing to use `startedAtMs === 0` as the only live-vs-file discriminator
- clearing live start time while keeping old live samples buffered and visible
- appending a new live connection period into the same buffer without clearing or otherwise separating the old samples

### Acceptance criteria

- after disconnect, already-buffered live plot data still shows a correct session-relative X axis
- after reconnect, new live data starts near zero again
- reconnect does not visually stitch a previous runtime period and a new runtime period into one continuous X axis
- the Phase 7 / Phase 8 file-session path remains able to opt into source-relative timestamps explicitly

## 5. Verification Requirements

Before declaring this remediation complete, all of the following must pass.

## 5.1 Static checks

- `npm run typecheck`
- `npm run build`

## 5.2 Manual behavior checks

Perform these checks against the new workspace plot tab.

1. Select two numeric channels with visibly different sample cadences and confirm neither line breaks artificially because of the other channel’s timestamps.
2. Start with less than 5 seconds of buffered data and confirm first render shows full extent.
3. Continue buffering until more than 5 seconds exist and confirm a newly created chart first opens on the latest 5 seconds.
4. Pan or zoom manually and confirm follow-live stops.
5. Press `Reset Zoom` on a short buffer and confirm full extent is restored.
6. Press `Reset Zoom` on a long buffer and confirm the latest 5 seconds are restored.
7. In auto-Y mode, zoom into a narrow X region and confirm Y rescales to the visible data only.
8. In auto-Y mode, pan to another X region and confirm Y updates to that visible region.
9. Toggle to fixed-Y mode and confirm the visible Y range is captured and preserved.
10. In fixed-Y mode, press `Reset Zoom` and confirm X resets correctly while Y remains fixed.
11. Disconnect a live session without manually clearing data and confirm the existing plotted data keeps a correct relative X axis.
12. Reconnect the same session and confirm the new plotted run starts near zero instead of continuing the previous run’s X origin.

## 6. Exit Rule

Phase 5 is still considered incorrect if any mandatory item above is missing, partially implemented, or implemented with a behavior that only works for MAVLink live transport sessions but breaks the later file/HLOG timeline model.

Do not start Phase 6 until this checklist is fully satisfied.
