# Agent Note: One isolated runtime per active Session

Status: implemented

## Problem

Barn previously routed every Session through one Electron utility process that held a multi-Session registry. A Worker crash could interrupt unrelated work, and process-level failures were reported against every open Session. The scheduler already admitted Tasks dynamically, but it had no runtime reservation step, so a Task could be marked running before a usable execution process existed.

## Decision

`TaskKeeper` remains the only admission and affinity authority. It creates Tasks without a fixed active count, applies provider, workspace, resource, and Session-affinity constraints, and calls `AgentService.reserveSession()` before changing a Task to `running`. Related Tasks reuse the Session selected by `affinityKey` or `continuedFromTaskId`.

`SessionRuntimeManager` owns one Electron utility process per active Session. Each process hosts exactly one Worker Session. Same-Session work is serial; different Sessions may run in parallel. A runtime is reused while its Session remains active, closes after idle, and is recreated from `SessionStore` after a crash. A Task run records its `runtimeId` in `task_runs`.

Tool execution remains Host-owned. `ToolCoordinator` classifies browser, shell, connector, and workspace work independently of Session runtime identity, so a shell or browser operation cannot force a live Session to migrate between processes. The existing shell sandbox and approval services remain authoritative.

Runtime diagnostics contain runtime ID, Session ID, state, restart count, timestamps, and the last error in the Diagnostics snapshot. The main conversation deliberately shows the existing Task cards and progress only; process identity is not a user-facing concept.

There is no fixed maximum runtime count. Whether a Task starts is decided dynamically by provider lanes, workspace conflicts, Session affinity, and system resource pressure. The previous shared multi-Session process path has been removed; production uses only one Session per utility process. One runtime is prewarmed by default (`BARN_TASK_RUNTIME_PREWARM=1`) and can be claimed once; setting the value to `0` disables prewarming.

Application shutdown stops new admission, gives active turns a bounded grace window, closes idle runtimes, and then kills any runtime still active.

## Alternatives considered

- Keep one shared multi-Session Worker and add only scheduler admission. Rejected because a process crash still crosses Session boundaries.
- Start one utility process for every queued Task. Rejected because queued work is durable state, not an execution resource, and would waste memory.
- Move scheduling or crash admission into `TaskGuard`. Rejected because the guard is a watchdog; mixed ownership would create competing schedulers and ambiguous recovery.
- Run shell commands inside the Session process and migrate long-running Sessions when risk changes. Rejected because live-turn migration loses runtime state and couples tool isolation to Session identity.
- Expose PID and runtime details in the main conversation. Rejected because ordinary users need Task outcomes, not process internals.

## Consequences

- A crash, cancellation timeout, or idle close affects only one Session runtime.
- Related Tasks retain context and run serially in one Session; unrelated Tasks can use separate runtimes concurrently.
- Reopening an idle or crashed Session reloads the durable transcript before Work resumes.
- `task_runs` gains an optional `runtime_id`; existing databases are migrated in place.
- A single runtime is prewarmed by default. Runtime startup otherwise remains lazy, so queued Tasks never imply queued processes.
- Rollback requires a previous application build; the shared multi-Session runtime is no longer available at runtime.
