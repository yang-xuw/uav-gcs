# Phase 7 HLOG File Session Execution Plan

Status: executable implementation plan  
Scope: offline HLOG session support  
Primary references:

- [DATA_WORKSPACE_REFACTOR_SPEC.md](./DATA_WORKSPACE_REFACTOR_SPEC.md)
- [hlog解析方式.md](./hlog解析方式.md)
- [PHASE_4_DECODED_PANEL_EXECUTION_PLAN.md](./PHASE_4_DECODED_PANEL_EXECUTION_PLAN.md)
- [PHASE_5_GENERIC_PLOT_EXECUTION_PLAN.md](./PHASE_5_GENERIC_PLOT_EXECUTION_PLAN.md)

## 1. Goal

Add local `.hlog` file opening and viewing as a read-only session that integrates with the generic decoded and plot panels.

## 2. Definition of Done

Phase 7 is complete only when:

1. Users can open a local `.hlog` file as a session.
2. The backend can parse valid HLOG files and tolerate truncated tails.
3. The new workspace decoded panel can inspect HLOG records.
4. The new workspace plot panel can plot HLOG channels.
5. The UI clearly distinguishes file sessions from live transport sessions.

## 3. Backend Work Scope

Phase 1 already created the generic session foundation. Phase 7 finishes the offline log path.

### Expected backend additions or completion

- `src-tauri/src/transport/file.rs`
- `src-tauri/src/protocol/hlog.rs`
- registry updates for `hlog`
- session-manager handling for `file` transport lifecycle

## 4. Frontend Files to Add

- `src/components/session/FileSessionBadge.tsx`
- optionally `src/components/session/OpenFileSessionButton.tsx`

## 5. Frontend Files to Modify

- `src/components/session/SessionCreateDialog.tsx`
- `src/components/session/SessionSidebar.tsx`
- `src/components/session/SessionToolbar.tsx`
- `src/services/SessionBridge.ts`
- `src/store/useSessionStore.ts`

## 6. Task Breakdown

## Task 7.1 — Finish backend file transport semantics

### Required behavior

- file transport opens a local path
- file transport is read-only
- file session progresses through `loading -> ready`
- EOF must not be treated as a transport failure

## Task 7.2 — Implement HLOG parser

### Required parsing rules

Use the format rules from:

- `md/hlog解析方式.md`
- `md/DATA_WORKSPACE_REFACTOR_SPEC.md`

### Required outputs

- decoded records
- channel descriptors
- channel samples

### Required damage tolerance

- valid prefix of truncated file remains usable
- invalid file header is rejected cleanly

## Task 7.3 — Expose `hlog` in parser list / creation flow

### Required behavior

- parser descriptor available in frontend
- create-session dialog can configure `file + hlog`
- opening a file should auto-populate these choices when appropriate

## Task 7.4 — Add file-open entry path

### Required behavior

At minimum one user flow must exist for:

- choose local `.hlog` file
- create a new file session
- activate that session in the workspace

Acceptable entry locations:

- Session sidebar
- Session toolbar
- Create-session dialog

## Task 7.5 — Adjust workspace behavior for read-only file sessions

### Required behavior

- raw console may be empty or limited for file sessions
- send panel must be disabled or clearly read-only
- decoded panel and plot panel must work
- session status display must not imply an active transport link

## 7. Verification

Required checks:

- `cargo check`
- `cargo test`
- `npm run build`
- `npm run typecheck`

Manual verification:

1. Open a valid `.hlog` file.
2. Confirm a file session is created.
3. Confirm status becomes `ready`.
4. Inspect schema and flight-sample records in Decoded tab.
5. Plot at least one HLOG channel.
6. Open a truncated HLOG file and confirm valid prefix still renders.
7. Open an invalid HLOG file and confirm a clean error path.

## 8. Phase 7 Exit Constraint

Do not start Phase 8 until downloaded HLOG files can already be opened locally and visualized end-to-end.
