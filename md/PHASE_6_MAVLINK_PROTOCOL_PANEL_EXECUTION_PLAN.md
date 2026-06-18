# Phase 6 MAVLink Protocol Panel Execution Plan

Status: executable implementation plan  
Scope: MAVLink-specific workspace panel  
Primary references:

- [DATA_WORKSPACE_REFACTOR_SPEC.md](./DATA_WORKSPACE_REFACTOR_SPEC.md)
- [PHASE_4_DECODED_PANEL_EXECUTION_PLAN.md](./PHASE_4_DECODED_PANEL_EXECUTION_PLAN.md)
- [PHASE_5_GENERIC_PLOT_EXECUTION_PLAN.md](./PHASE_5_GENERIC_PLOT_EXECUTION_PLAN.md)

## 1. Goal

Move MAVLink-specific flight UI from the legacy shell into the new protocol panel host, while continuing to keep the legacy path available until final cutover.

## 2. Definition of Done

Phase 6 is complete only when:

1. The workspace protocol tab can render MAVLink-specific UI.
2. MAVLink flight values are derived from generic session decoded/channel state.
3. MAVLink commands are sent through the generic protocol-command path.
4. The new workspace can provide the same flight-control value as the legacy shell.

## 3. Files to Add

- `src/components/session/ProtocolPanelHost.tsx`
- `src/components/session/mavlink/MavlinkFlightPanel.tsx`
- optionally `src/components/session/mavlink/useMavlinkSelectors.ts`

## 4. Files to Modify

- `src/components/session/SessionWorkspace.tsx`
- `src/store/useSessionStore.ts`
- possibly `src/components/HudView.tsx` if selector inputs are abstracted

## 5. Task Breakdown

## Task 6.1 — Implement protocol panel host

### Required behavior

- choose protocol-specific renderer from parser capabilities
- render empty state when no protocol panel exists
- keep host generic; no MAVLink-only logic outside renderer selection

## Task 6.2 — Implement MAVLink selectors over generic store

### Required derived values

- roll
- pitch
- yaw
- altitude
- battery
- GPS satellite count
- armed state
- flight mode

### Rules

- selectors must read generic decoded/channel state
- do not depend on `useUavStore` for the new workspace path

## Task 6.3 — Implement `MavlinkFlightPanel`

### Required content

- HUD
- map
- battery / GPS / status summary
- arm/disarm
- RTL
- flight mode display

### Required behavior

- command buttons call `sendSessionProtocolCommand`
- panel reacts to active MAVLink session only

## Task 6.4 — Temporary coexistence with legacy shell

### Required rule

Do not remove:

- legacy HUD path
- legacy map path
- legacy MAVLink command path

until Phase 9.

The new panel must prove parity before cutover.

## 6. Verification

Required checks:

- `npm run build`
- `npm run typecheck`

Manual verification:

1. Open new workspace for a MAVLink session.
2. Confirm protocol tab renders MAVLink flight panel.
3. Confirm HUD values update live.
4. Confirm map still functions in the new panel path.
5. Trigger ARM / DISARM / RTL from the new panel.
6. Confirm legacy shell still works in parallel.

## 7. Phase 6 Exit Constraint

Do not start Phase 7 until the new protocol panel can carry MAVLink flight functionality without relying on the legacy main shell for core operations.
