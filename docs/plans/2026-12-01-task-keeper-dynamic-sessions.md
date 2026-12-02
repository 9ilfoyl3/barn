# TaskKeeper: dynamic Sessions and admission

## Decision

`TaskKeeper` owns Task admission and runtime lifecycle. `TaskGuard` remains a
watchdog for runs that are already active: missing ownership, silence and
stalled progress. The Guard does not decide when a Task starts, which Session it
uses, or how many Tasks may run.

## Invariants

- Tasks are durable and may be created at any time.
- A Task stays `queued` until TaskKeeper admits it.
- No fixed Task-count ceiling is configured by default.
- One Session runs at most one Task turn at a time.
- Different Sessions may run concurrently.
- An idle Session runtime may be closed; its durable transcript remains in
  `SessionStore` and is loaded again on the next prompt.
- Related Tasks share an affinity lane and therefore reuse one Session.
- A related Task waits while that shared Session is busy.
- Writable Tasks using the same working directory serialize.
- Provider lanes apply only when configured.
- Memory/CPU pressure blocks new admission but always lets the system start one
  Task so it can make progress from a transient pressure snapshot.

## Session affinity

`Task.affinityKey` names a durable context lane.
`Task.continuedFromTaskId` records which Task supplied the context.

Router `task.create` and `task.plan` accept optional `contextTaskId`. The Host
maps it to the context Task's existing affinity key, or the context Task id when
the context Task is the first in its lane. The first admitted Task assigns a
Session; later Tasks in the lane reuse it.

## Admission order

TaskKeeper considers queued work in the existing fair order, then applies:

1. Shared Session occupancy.
2. Provider concurrency lane, when configured.
3. Workspace write conflict.
4. Process/system memory and CPU pressure.
5. Optional emergency hard cap.

A blocked Task does not block unrelated work; the scheduler continues looking
for a runnable Task.

## Configuration

- `BARN_TASK_PROVIDER_CONCURRENCY`: comma-separated `provider:limit` entries,
  for example `openai:4,anthropic:3`.
- `BARN_TASK_SESSION_IDLE_MS`: idle runtime retention, default 10 minutes.
- `maxConcurrent`: optional emergency hard cap in code/tests; omitted in
  production.
