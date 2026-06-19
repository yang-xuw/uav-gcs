# Phase 6 MAVLink Protocol Panel Authoritative Execution Plan

Status: authoritative execution plan  
Document type: how-to / implementation specification  
Audience: engineer or coding agent implementing Phase 6  
Goal: move MAVLink-specific flight UI into the new workspace `Protocol` tab without depending on the legacy global telemetry path  
Scope: frontend protocol-panel host, MAVLink flight panel, and only the minimum supporting selector/store changes required for that panel

Primary references:

- [DATA_WORKSPACE_REFACTOR_SPEC.md](./DATA_WORKSPACE_REFACTOR_SPEC.md)
- [PHASE_2_FRONTEND_SESSION_SHELL_EXECUTION_PLAN.md](./PHASE_2_FRONTEND_SESSION_SHELL_EXECUTION_PLAN.md)
- [PHASE_4_DECODED_PANEL_EXECUTION_PLAN.md](./PHASE_4_DECODED_PANEL_EXECUTION_PLAN.md)
- [PHASE_5_GENERIC_PLOT_EXECUTION_PLAN.md](./PHASE_5_GENERIC_PLOT_EXECUTION_PLAN.md)

## 1. Purpose

Phase 5 made the new workspace usable for raw traffic, decoded inspection, and generic plotting.  
Phase 6 makes the workspace usable for MAVLink flight operation itself.

After Phase 6, a user must be able to:

- open the `Protocol` tab for an active MAVLink session
- see a MAVLink-specific flight panel there
- see live attitude, altitude, battery, GPS, armed state, and flight mode derived from generic session data
- use ARM / DISARM / RTL from the new panel through the generic protocol-command path
- use a map inside the new panel without relying on the legacy main shell

For MAVLink sessions, this phase must cover the practical job currently handled by the legacy shell’s:

- HUD
- command card
- flight mode display
- battery / GPS summary
- map area

The legacy shell remains in place until Phase 9.  
Phase 6 adds parity. It does not perform cutover.

## 2. Preconditions

Do not start Phase 6 work until all of the following are true.

1. Phase 5 is complete and accepted.
2. The workspace no longer has the session-selection blank-screen failure.
3. Serial and TCP session connect paths are working again in the new session flow.
4. `npm run typecheck` passes before Phase 6 changes begin.
5. `npm run build` passes before Phase 6 changes begin.
6. The generic session event/store path remains the only data source for the new workspace:
   - backend emits generic session events
   - `useSessionEvents` routes those events into `useSessionStore`
   - new protocol-panel components do not subscribe to Tauri events directly
7. The generic protocol-command invoke path already exists and remains functional:
   - frontend: `sendSessionProtocolCommand`
   - backend command: `send_session_protocol_command`
   - MAVLink adapter command ids: `mavlink.arm`, `mavlink.disarm`, `mavlink.rtl`

## 3. Definition of Done

Phase 6 is complete only when every item below is true.

1. The `Protocol` tab renders a generic protocol-panel host instead of a placeholder.
2. A MAVLink session opens a working MAVLink flight panel inside that host.
3. A non-MAVLink session shows a clear unavailable-state message instead of a blank area.
4. The new MAVLink flight panel derives its values from `useSessionStore`, not from `useUavStore`.
5. The new MAVLink flight panel does not call legacy `sendCommand`.
6. ARM / DISARM / RTL in the new panel call `sendSessionProtocolCommand` with the correct command ids.
7. HUD values update live from generic session data.
8. The map renders correctly inside the protocol tab and remains usable after tab activation.
9. The legacy shell still works in parallel and is not removed.
10. The new panel is good enough that a MAVLink user can do routine flight monitoring from the workspace path rather than needing the old shell for core operation.

## 4. Hard Rules

The implementing agent must follow all of these rules.

1. Do not add any new overlay window.
2. Do not read `useUavStore` anywhere in the new workspace protocol path.
3. Do not call legacy `sendCommand` anywhere in the new workspace protocol path.
4. Do not register Tauri listeners inside `ProtocolPanelHost`, `MavlinkFlightPanel`, or any new MAVLink panel helper.
5. Do not add a second global flight-telemetry store for the workspace path.
6. Do not bypass generic session state by reading legacy telemetry events directly.
7. Keep `SessionWorkspace` generic. It may route to a protocol host, but it must not embed MAVLink-specific UI logic inline.
8. Keep `ProtocolPanelHost` generic. Renderer selection may switch on a protocol-panel capability id, but it must not contain MAVLink presentation itself.
9. Do not remove the legacy HUD path, legacy map path, or legacy MAVLink command path in Phase 6.
10. Do not broaden scope into Phase 7, Phase 8, or Phase 9 work.
11. Do not redesign the backend channel schema in this phase.
12. Do not invent a new human-readable MAVLink mode decoder in this phase. Match current product semantics first.
13. Do not add mission planning, path history, home marker, or track replay behavior in this phase.
14. If a selector value is unavailable, render a stable fallback state. Do not render a broken or blank panel.

## 5. Non-goals

The following are explicitly out of scope for Phase 6.

- MAVLink SD log listing or download UI
- HLOG local file opening
- command ACK / progress UX
- PX4 / ArduPilot mode-name decoding beyond current legacy semantics
- moving-map track history
- home-point management
- parameter editing
- mission upload/download
- multi-vehicle disambiguation
- protocol template send UI
- removal of old `App.tsx` legacy controls

Do not expand scope into any of these items.

## 6. Files to Add

Required additions:

- `src/components/session/ProtocolPanelHost.tsx`
- `src/components/session/mavlink/MavlinkFlightPanel.tsx`

Recommended addition:

- `src/components/session/mavlink/useMavlinkSelectors.ts`

Optional additions, only if they materially reduce duplication:

- a prop-driven HUD presentation component extracted from `HudView`
- a reusable map helper extracted from `App.tsx`

## 7. Files to Modify

Required modifications:

- `src/components/session/SessionWorkspace.tsx`
- `src/store/useSessionStore.ts`

Possible modifications, only if needed for clarity or reuse:

- `src/App.tsx`
- `src/components/HudView.tsx`
- `src/services/SessionBridge.ts`

No backend changes are expected for the nominal Phase 6 path.  
If the implementing agent discovers a real backend contract gap, document it explicitly instead of silently expanding scope.

## 8. Existing Contracts That Phase 6 May Assume

Phase 6 may assume the following contracts already exist.

### 8.1 Parser-capability contract

For MAVLink:

- parser id: `mavlink`
- parser capability `decodedView = true`
- parser capability `numericChannels = true`
- parser capability `protocolPanel = "mavlink-flight"`

For `raw`:

- `protocolPanel = null`

### 8.2 Generic session-state contract

The new panel may read only from the generic workspace store.

Relevant store data already exists per session:

- decoded groups
- channel descriptors
- channel samples
- session status
- active session config
- parser capabilities
- workspace error

### 8.3 Command contract

The new panel may assume the following protocol command ids are already supported by the MAVLink adapter:

- `mavlink.arm`
- `mavlink.disarm`
- `mavlink.rtl`

Phase 6 must send those command ids exactly.  
Do not send custom payloads for them in this phase.

### 8.4 Legacy semantic baseline

The current legacy MAVLink path computes its display values as follows:

- `ATTITUDE.roll/pitch/yaw` → radians converted to degrees
- `GLOBAL_POSITION_INT.relative_alt` → millimeters converted to meters
- `SYS_STATUS.battery_remaining` → integer percent, ignoring negative “unknown” values
- `GPS_RAW_INT.satellites_visible` → satellite count
- `HEARTBEAT.base_mode` → armed bit
- `HEARTBEAT.custom_mode` → displayed as a stringified raw numeric mode value

Phase 6 must match these semantics first.  
It does not need to improve them yet.

## 9. Required Architecture for Phase 6

## 9.1 Protocol panel host

`SessionWorkspace` must stop rendering a placeholder for the `protocol` tab and instead render a generic host component.

Required behavior:

1. Read the active session’s parser capabilities from `useSessionStore`.
2. Inspect `capabilities.protocolPanel`.
3. Render the correct protocol-specific panel for known ids.
4. Render a stable unavailable-state message when:
   - the parser exposes no protocol panel
   - the parser exposes an unknown `protocolPanel` id

Required renderer mapping in Phase 6:

- `"mavlink-flight"` → `MavlinkFlightPanel`

The host must be written so later phases can extend this switch cleanly.

## 9.2 MAVLink selectors must sit on top of generic session data

Phase 6 must not bolt new telemetry state into the store.  
Instead, it must derive MAVLink flight state from existing generic decoded/channel data.

An explicit selector/helper layer is required so the panel stays readable.

Acceptable shapes:

- standalone helper functions in `useMavlinkSelectors.ts`
- exported selectors added to `useSessionStore.ts`
- a mix of both

But the responsibilities must remain the same:

- isolate MAVLink-specific field mapping
- isolate unit conversion
- isolate fallback handling
- keep `MavlinkFlightPanel` mostly presentation + intent sending

## 9.3 Single-vehicle assumption for Phase 6

The current generic numeric channel model does not include MAVLink `system_id` / `component_id` in channel keys.

Therefore Phase 6 may assume:

- one primary vehicle data source per MAVLink session
- latest relevant message wins

Do not redesign channel identity in this phase.

## 10. Required MAVLink Derived-State Contract

Phase 6 must derive the following values exactly as defined here.

## 10.1 Attitude

Source channels:

- `mavlink.ATTITUDE.roll`
- `mavlink.ATTITUDE.pitch`
- `mavlink.ATTITUDE.yaw`

Required conversion:

- convert radians to degrees in the frontend selector layer

Required rules:

1. Use the latest finite sample in each channel.
2. If no sample exists yet, fall back to `0`.
3. Do not normalize or wrap yaw differently from the old product. A direct rad→deg conversion is sufficient for Phase 6.

## 10.2 Altitude

Primary source channel:

- `mavlink.GLOBAL_POSITION_INT.relative_alt`

Required conversion:

- divide by `1000` to convert millimeters to meters

Recommended fallback source, only if primary is absent:

- `mavlink.VFR_HUD.alt`

Required rules:

1. Prefer `GLOBAL_POSITION_INT.relative_alt`.
2. If absent and `VFR_HUD.alt` is available, use it directly as meters.
3. If neither exists, fall back to `0`.

## 10.3 Battery

Primary source channel:

- `mavlink.SYS_STATUS.battery_remaining`

Required rules:

1. Use the newest finite sample whose value is `>= 0`.
2. Ignore negative values as “unknown”, matching current legacy behavior.
3. Display an integer percent.
4. If no non-negative sample exists yet, fall back to `0`.

Because invalid battery values may still exist in the sample buffer, it is acceptable and recommended to scan backward through that channel’s sample array until the newest valid value is found.

## 10.4 GPS satellite count

Primary source channel:

- `mavlink.GPS_RAW_INT.satellites_visible`

Required rules:

1. Use the latest finite sample.
2. Round to an integer for display.
3. Clamp negative display values to `0`.
4. If no sample exists yet, fall back to `0`.

## 10.5 Armed state

Primary source:

- latest decoded `HEARTBEAT` group

Required field:

- `base_mode`

Required rules:

1. Search decoded groups for entries whose `messageName === "HEARTBEAT"`.
2. Choose the newest group by `lastSeenMs`.
3. Read the latest message field `base_mode`.
4. Treat the vehicle as armed if the string representation contains `MAV_MODE_FLAG_SAFETY_ARMED`.
5. If no heartbeat exists yet, fall back to `false`.

Do not infer armed state from unrelated numeric channels in Phase 6.

## 10.6 Flight mode

Primary source:

- latest decoded `HEARTBEAT` group

Required field:

- `custom_mode`

Required rules:

1. Search decoded groups for entries whose `messageName === "HEARTBEAT"`.
2. Choose the newest group by `lastSeenMs`.
3. Read the latest message field `custom_mode`.
4. Render it as a string exactly matching current legacy semantics.
5. If no heartbeat exists yet, fall back to `"UNKNOWN"`.

Do not add PX4/ArduPilot mode-name lookup logic in Phase 6.

## 10.7 Map position

Primary source channels:

- `mavlink.GLOBAL_POSITION_INT.lat`
- `mavlink.GLOBAL_POSITION_INT.lon`

Required conversion:

- divide each by `1e7` to convert MAVLink integer degrees to decimal degrees

Required rules:

1. If both values exist and are finite, center the marker/map there.
2. If position data is not yet available, render a stable fallback map state instead of failing.
3. Using the current legacy default center `[30.6586, 104.0648]` as the fallback is acceptable.

Phase 6 only requires a current-position marker.  
Track history, path lines, and heading arrows are out of scope.

## 11. UI Contract for `MavlinkFlightPanel`

The panel does not need to match any exact pixel layout, but it must contain all of the following visible functions.

1. HUD
2. map
3. battery / GPS / status summary
4. flight mode display
5. arm/disarm control
6. RTL control

## 11.1 Required state behavior

The MAVLink flight panel must render in all runtime states.

Required behavior by state:

- `idle` / `error`:
  - panel still renders
  - status is visible
  - command buttons are disabled
  - values may show last buffered state or fallbacks
- `connecting` / `loading`:
  - panel still renders
  - command buttons remain disabled
- `connected` / `ready`:
  - command buttons become enabled
  - live values update

Do not replace the whole panel with a blank “connect first” screen for MAVLink sessions.

## 11.2 Required command behavior

Button semantics must match current product behavior.

- if `armed === true`, primary button label must be `DISARM` and send `mavlink.disarm`
- if `armed === false`, primary button label must be `ARM` and send `mavlink.arm`
- RTL button must send `mavlink.rtl`

Required rules:

1. Use `sendSessionProtocolCommand`.
2. Pass the active `sessionId`.
3. Do not send additional payload fields in Phase 6.
4. Disable buttons while not live.
5. Surface command-send failures through the existing workspace error path rather than silently swallowing them.

No confirmation dialog is required in Phase 6.

## 11.3 Required map behavior

The map inside the protocol tab must actually render correctly in a tabbed/flex layout.

Required rules:

1. Ensure `Leaflet` size invalidation runs after mount.
2. Ensure the map also invalidates on window resize.
3. If a shared `FixMapCenter`/invalidate helper already exists in `App.tsx`, it may be reused or extracted.
4. Do not allow the protocol tab to appear blank because the map failed to measure itself.

## 11.4 Reuse policy for legacy visuals

Phase 6 should preserve the useful look of the current legacy HUD and map area, but it does not need to preserve the exact old component boundaries.

Acceptable implementation strategies:

1. Extract prop-driven presentational components and reuse them in both paths.
2. Keep legacy wrappers and create new workspace-specific presentation using equivalent markup.

Mandatory rule:

- the new workspace path must not import state from the legacy global store even if it reuses presentational pieces

## 12. Task Breakdown

## Task 6.1 — Verify and freeze the Phase 6 data/command contract

Before writing UI code, confirm the current repo still matches these assumptions.

Required checks:

1. parser capability for MAVLink is still `protocolPanel: "mavlink-flight"`
2. frontend `sendSessionProtocolCommand` still exists
3. backend still supports:
   - `mavlink.arm`
   - `mavlink.disarm`
   - `mavlink.rtl`
4. generic decoded groups and channel samples are still routed only through `useSessionEvents` → `useSessionStore`

If any of these assumptions are false, stop and repair the contract first.  
Do not continue with a mismatched plan.

## Task 6.2 — Implement MAVLink selector helpers over `useSessionStore`

Create the selector/helper layer first.

Minimum required responsibilities:

- read the active or passed-in session’s decoded groups
- read the active or passed-in session’s channel samples
- derive:
  - roll
  - pitch
  - yaw
  - altitude
  - battery
  - GPS sats
  - armed
  - flight mode
  - map latitude
  - map longitude

Required implementation rules:

1. Keep raw-to-display conversion in this layer, not scattered across JSX.
2. Keep heartbeat parsing in this layer, not scattered across button code.
3. Keep fallback logic in this layer, not scattered across JSX.
4. It is acceptable for helpers to accept `sessionId` explicitly instead of relying only on the active session.

Useful helper examples:

- `latestChannelValue(sampleMap, key)`
- `latestValidBattery(sampleMap)`
- `latestHeartbeatGroup(decodedGroups)`
- `selectMavlinkFlightState(sessionId)`

Equivalent helper shapes are acceptable if responsibilities remain explicit.

## Task 6.3 — Implement `ProtocolPanelHost`

Create a generic host component for the `Protocol` tab.

Required behavior:

1. Read active session id/config/capabilities.
2. If there is no active session, render the same shell-empty behavior expected by `SessionWorkspace`.
3. If `capabilities.protocolPanel` is null, show a clear unavailable-state message such as:
   - “This parser does not expose a protocol-specific panel.”
4. If `capabilities.protocolPanel === "mavlink-flight"`, render `MavlinkFlightPanel`.
5. If the id is unknown, show a stable unsupported renderer message that includes the unknown id.

Do not put MAVLink flight layout directly into this host.

## Task 6.4 — Implement `MavlinkFlightPanel`

Build the full MAVLink panel after selector helpers exist.

Required content:

- HUD card
- map card
- summary/status card
- command controls
- flight mode display

Required behavior:

1. Read values only from the Phase 6 selector/helper layer.
2. Read session runtime status from `useSessionStore`.
3. Disable command controls when not live.
4. Keep the panel rendered even before first telemetry arrives.
5. Show stable fallback numbers/text rather than blank gaps.

Acceptable layout examples:

- HUD left + map right + command/status row
- HUD top + summary middle + map bottom

The exact grid is flexible. Functional completeness is not.

## Task 6.5 — Wire protocol commands through the generic session path

Inside `MavlinkFlightPanel`, implement command sending.

Required behavior:

1. On ARM click:
   - if currently disarmed, send `mavlink.arm`
   - if currently armed, send `mavlink.disarm`
2. On RTL click:
   - send `mavlink.rtl`
3. Use `sendSessionProtocolCommand({ sessionId, commandId })`
4. Surface failures into the workspace error mechanism

Not acceptable:

- using legacy `sendCommand`
- hardcoding a global singleton session
- adding new command ids not already recognized by the backend

## Task 6.6 — Reuse or extract legacy visual pieces carefully

The new panel must preserve useful current visuals without inheriting legacy data coupling.

Required approach:

1. Decide whether HUD/map visuals will be:
   - extracted into prop-driven presentational components, or
   - reproduced inside `MavlinkFlightPanel`
2. If extracting from legacy code:
   - remove direct `useUavStore` dependency from the presentational layer
   - keep a legacy wrapper if needed
3. If leaving the legacy path untouched:
   - it is acceptable to duplicate a small amount of presentational markup
   - but the new panel must still match core behavior

Recommended extraction targets:

- HUD visual block from `HudView`
- map invalidate helper from `App.tsx`

## Task 6.7 — Wire `ProtocolPanelHost` into `SessionWorkspace`

Replace only the `protocol` placeholder.

Required change:

- `protocol` tab must render `ProtocolPanelHost`

Keep these tabs unchanged in Phase 6:

- `raw`
- `send`
- `decoded`
- `plot`
- `logs`

Do not restructure the entire workspace shell in this phase.

## Task 6.8 — Verification and polish pass

Before declaring Phase 6 complete, perform one focused pass for the following.

Required checks:

1. no new workspace protocol code imports `useUavStore`
2. no new workspace protocol code imports legacy `sendCommand`
3. the `Protocol` tab no longer shows a placeholder for MAVLink
4. raw parser sessions show an unavailable-state message instead of a blank panel
5. map renders correctly after switching to the `Protocol` tab
6. command buttons disable correctly while disconnected
7. ARM / DISARM label follows current armed state
8. build and typecheck still pass

## 13. Rejection Criteria

Phase 6 must be considered incorrect if any of the following is true.

- `Protocol` tab still shows a placeholder.
- a MAVLink session opens `Protocol` and the panel is blank.
- the new protocol panel reads `useUavStore`.
- the new protocol panel calls legacy `sendCommand`.
- the new protocol panel subscribes directly to Tauri events.
- roll / pitch / yaw are displayed in raw radians instead of degrees.
- altitude is displayed in raw millimeters instead of meters.
- battery uses negative “unknown” values as display percentages.
- map fails to render after the protocol tab becomes visible.
- `raw` parser sessions show a broken panel rather than a clear unavailable-state message.
- Phase 6 removes the legacy shell instead of coexisting with it.

## 14. Verification Procedure

Run all required checks.

### 14.1 Automated checks

- `npm run typecheck`
- `npm run build`

If any Rust file was touched while repairing a real contract gap:

- `cargo check`

### 14.2 Manual verification

Required sequence:

1. Open the new workspace path.
2. Create or select a `raw` parser session.
3. Open `Protocol`.
4. Confirm the panel explains that this parser has no protocol-specific UI.
5. Create or select a MAVLink session.
6. Connect it.
7. Open `Protocol`.
8. Confirm the MAVLink flight panel renders.
9. Confirm HUD values update live.
10. Confirm battery, GPS, armed state, and flight mode populate.
11. Confirm the map renders inside the tab.
12. If `GLOBAL_POSITION_INT.lat/lon` data is present, confirm the marker/map can use live coordinates.
13. Click ARM or DISARM and confirm the correct command path triggers without UI breakage.
14. Click RTL and confirm the command sends.
15. Disconnect the session and confirm the panel remains rendered but controls disable.
16. Return to the legacy shell and confirm its HUD / map / command path still work.

## 15. Phase 6 Exit Constraint

Do not start Phase 7 until the new protocol panel can carry MAVLink flight functionality without relying on the legacy main shell for core operations.
