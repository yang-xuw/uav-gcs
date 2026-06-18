# Phases 2-9 Execution Plan Index

Status: active planning documents  
Prerequisite: Phase 1 backend foundation is already implemented

This index links the detailed execution plans for the remaining phases of the refactor.

## Planning rule

Until Phase 9 cutover is complete:

- the legacy UI path remains available
- the new session workspace is built in parallel
- each phase must add capability without forcing a temporary regression

## Detailed plans

- [PHASE_2_FRONTEND_SESSION_SHELL_EXECUTION_PLAN.md](./PHASE_2_FRONTEND_SESSION_SHELL_EXECUTION_PLAN.md)
- [PHASE_3_RAW_CONSOLE_SEND_PANEL_EXECUTION_PLAN.md](./PHASE_3_RAW_CONSOLE_SEND_PANEL_EXECUTION_PLAN.md)
- [PHASE_4_DECODED_PANEL_EXECUTION_PLAN.md](./PHASE_4_DECODED_PANEL_EXECUTION_PLAN.md)
- [PHASE_5_GENERIC_PLOT_EXECUTION_PLAN.md](./PHASE_5_GENERIC_PLOT_EXECUTION_PLAN.md)
- [PHASE_6_MAVLINK_PROTOCOL_PANEL_EXECUTION_PLAN.md](./PHASE_6_MAVLINK_PROTOCOL_PANEL_EXECUTION_PLAN.md)
- [PHASE_7_HLOG_FILE_SESSION_EXECUTION_PLAN.md](./PHASE_7_HLOG_FILE_SESSION_EXECUTION_PLAN.md)
- [PHASE_8_MAVLINK_SD_LOG_EXECUTION_PLAN.md](./PHASE_8_MAVLINK_SD_LOG_EXECUTION_PLAN.md)
- [PHASE_9_CUTOVER_CLEANUP_EXECUTION_PLAN.md](./PHASE_9_CUTOVER_CLEANUP_EXECUTION_PLAN.md)

## Recommended execution order

1. Phase 2
2. Phase 3
3. Phase 4
4. Phase 5
5. Phase 6
6. Phase 7
7. Phase 8
8. Phase 9

## Cross-phase dependencies

- Phase 2 establishes the frontend session shell and state model used by every later phase.
- Phase 3, 4, and 5 build the generic panels that Phase 6, 7, and 8 consume.
- Phase 6 depends on generic decoded and channel selectors from earlier phases.
- Phase 7 depends on generic plot + decoded panels and Phase 1 backend file/hlog extension points.
- Phase 8 depends on Phase 6 MAVLink protocol panel host and Phase 7 HLOG file-session support.
- Phase 9 must not start until all previous phases have verified parity.
