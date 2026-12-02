# Session Runtime Isolation Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace the shared multi-session WorkerRuntime with one isolated Electron utility process per active Session/affinity lane, while keeping Task creation unbounded, execution dynamically admitted, and dangerous tools in separate sandboxed runtimes.

**Architecture:** `TaskKeeper` remains the single admission and affinity authority. A new `SessionRuntimeManager` owns one utility process per active Session and rehydrates idle/crashed Sessions from durable `SessionStore` events. A new `ToolCoordinator` routes shell/browser/connector work to bounded tool runtimes and sandboxes; Session ownership never changes during a live turn.

**Tech Stack:** Electron `utilityProcess`, TypeScript, Node event loop, SQLite `SessionStore`, Pi Agent runtime, Vitest, Playwright.

## Implementation status

Core isolation, routing, diagnostics, prewarming, bounded graceful shutdown, E2E coverage, removal of the shared runtime path, and removal of any fixed runtime-count cap were completed on 2026-12-02. Runtime diagnostics live in the existing Diagnostics settings surface rather than the conversation or Task Dock, so the normal Task UI remains visually unchanged.

---

## Non-goals

- Do not optimize for 10,000 simultaneously active Sessions.
- Do not implement hot Session migration between isolation levels.
- Do not put every queued Task in a process.
- Do not claim process isolation is a security sandbox.
- Do not move model/tool state ownership out of the Host.

## Invariants

- Tasks may be created at any time and remain durable while queued.
- A Task never starts without an admitted runtime slot.
- One active Session owns exactly one utility process.
- One utility process hosts exactly one Session.
- A Session keeps its runtime until idle, closed, or crashed.
- Related Tasks in one affinity lane reuse the same Session and runtime.
- Same-Session work is serial. Different Sessions may run concurrently.
- No live turn is migrated between processes.
- Shell/browser/connector tools are routed by the Host and may run outside the Session process.
- `SessionStore` is the authoritative recovery source.
- Unknown external effects never retry automatically.

## Target Structure

```text
TaskKeeper
  -> admission / provider lanes / workspace conflicts / resource pressure
  -> affinity lane -> sessionId

SessionRuntimeManager
  -> sessionId -> SessionRuntimeSupervisor
       -> utilityProcess
       -> one WorkerSupervisor
       -> one WorkerRuntime
       -> one Session

ToolCoordinator
  -> file tools
  -> browser runtime
  -> shell sandbox runtime
  -> connector/Action Outbox

SessionStore
  -> durable transcript, events, checkpoints, task-run recovery
```

## Runtime State Machine

```text
starting -> ready -> running -> idle
                    |          |
                    v          v
                  failed     closing -> closed

running -> crashed
crashed -> starting        (only after TaskKeeper admits recovery)
```

A runtime may only be killed when:

- its Session is idle; or
- the Task is cancelled; or
- TaskGuard or crash policy explicitly aborts the run.

---

## Task 1: Add runtime contracts and tests

**Files:**
- Modify: `src/shared/models.ts`
- Create: `tests/runtime/session-runtime-manager.test.ts`

**Step 1: Write the failing contract test**

Add a test that imports the future manager and asserts one Session maps to one runtime:

```ts
it('creates one runtime per Session', async () => {
  const h = await runtimeHarness()
  await h.manager.ensureStarted('session-a', h.seed('session-a'))
  await h.manager.ensureStarted('session-b', h.seed('session-b'))
  expect(h.transports).toHaveLength(2)
  expect(h.manager.snapshot()).toHaveLength(2)
})
```

**Step 2: Run it and verify it fails**

Run:

```bash
pnpm vitest run tests/runtime/session-runtime-manager.test.ts
```

Expected: FAIL because `SessionRuntimeManager` does not exist.

**Step 3: Add shared types**

In `src/shared/models.ts` add:

```ts
export type SessionRuntimeState =
  | 'starting'
  | 'ready'
  | 'running'
  | 'idle'
  | 'closing'
  | 'closed'
  | 'crashed'

export interface SessionRuntimeSnapshot {
  runtimeId: string
  sessionId: string
  state: SessionRuntimeState
  startedAt: string
  lastUsedAt: string
  restartCount: number
  lastError?: string
}

export type SessionRuntimeLiveEvent =
  | { type: 'runtime.updated'; runtime: SessionRuntimeSnapshot }
  | { type: 'runtime.exited'; runtimeId: string; sessionId: string; code: number | null }
```

**Step 4: Run typecheck**

Run:

```bash
pnpm typecheck
```

Expected: PASS.

**Step 5: Commit**

```bash
git add src/shared/models.ts tests/runtime/session-runtime-manager.test.ts
git commit -m "test: define isolated session runtime contracts"
```

---

## Task 2: Add runtime identity to the worker transport

**Files:**
- Modify: `src/main/worker/electron-worker-transport.ts`
- Modify: `src/main/worker/worker-supervisor.ts`
- Test: `tests/worker/worker-supervisor.test.ts`

**Step 1: Write the failing transport test**

Add a test asserting the transport receives a stable service name and can be killed independently.

```ts
it('labels a transport with its Session runtime', () => {
  const transport = createElectronWorkerTransport('/worker.js', {}, 'session-a')
  expect(transport.serviceName).toContain('session-a')
})
```

**Step 2: Run it and verify it fails**

```bash
pnpm vitest run tests/worker/worker-supervisor.test.ts
```

Expected: FAIL because the transport has no Session identity.

**Step 3: Extend `WorkerTransport`**

Add:

```ts
readonly serviceName?: string
readonly runtimeId?: string
```

Change:

```ts
createElectronWorkerTransport(
  modulePath: string,
  environment: NodeJS.ProcessEnv,
  runtimeId: string,
): WorkerTransport
```

Use:

```ts
serviceName: `Barn Agent Session ${runtimeId}`
```

Do not log Session transcripts in stderr prefixes. Only include runtime ID.

**Step 4: Run tests**

```bash
pnpm vitest run tests/worker/worker-supervisor.test.ts
pnpm typecheck
```

Expected: PASS.

**Step 5: Commit**

```bash
git add src/main/worker/electron-worker-transport.ts src/main/worker/worker-supervisor.ts tests/worker/worker-supervisor.test.ts
git commit -m "feat: identify isolated worker transports"
```

---

## Task 3: Implement `SessionRuntimeManager`

**Files:**
- Create: `src/main/worker/session-runtime-manager.ts`
- Test: `tests/runtime/session-runtime-manager.test.ts`

**Step 1: Write failing lifecycle tests**

Cover:

- one runtime per Session;
- duplicate `ensureStarted` reuses the existing runtime;
- `prompt` rejects unknown Sessions;
- `closeSession` removes only that runtime;
- events expose `runtimeId` and `sessionId`;
- runtime exit emits `runtime.exited`.

Use a fake `WorkerSupervisor` factory rather than Electron.

**Step 2: Run and verify failure**

```bash
pnpm vitest run tests/runtime/session-runtime-manager.test.ts
```

Expected: FAIL.

**Step 3: Implement the manager API**

Create:

```ts
export interface SessionRuntimeManagerOptions {
  createSupervisor(runtimeId: string): WorkerSupervisor
  now?: () => Date
}

export class SessionRuntimeManager {
  ensureStarted(sessionId: string, seed: WorkerSessionSeed): Promise<SessionRuntimeSnapshot>
  prompt(sessionId: string, text: string): Promise<void>
  cancel(sessionId: string): Promise<void>
  closeSession(sessionId: string): Promise<void>
  killSession(sessionId: string): Promise<void>
  snapshot(): SessionRuntimeSnapshot[]
  onEvent(listener: (event: SessionRuntimeLiveEvent) => void): () => void
}
```

Implementation requirements:

- key by `sessionId`;
- runtime ID is `runtime:${sessionId}`;
- call `supervisor.start()` and `supervisor.openSession(seed)`;
- aggregate `supervisor.onMessage()` into Session events;
- on transport exit, delete the runtime entry only after emitting `runtime.exited`;
- `killSession` calls transport kill directly;
- `closeSession` sends `session.close`, then kills the transport if it does not exit within 5 seconds;
- There is no fixed runtime-count cap; TaskKeeper decides admission dynamically.

**Step 4: Run tests and typecheck**

```bash
pnpm vitest run tests/runtime/session-runtime-manager.test.ts
pnpm typecheck
```

Expected: PASS.

**Step 5: Commit**

```bash
git add src/main/worker/session-runtime-manager.ts tests/runtime/session-runtime-manager.test.ts
git commit -m "feat: add one-process-per-session runtime manager"
```

---

## Task 4: Refactor `AgentService` to route through Session runtimes

**Files:**
- Modify: `src/main/worker/agent-service.ts`
- Test: `tests/integration/agent-service.test.ts`

**Step 1: Write failing routing tests**

Add tests that assert:

- Session A and Session B use different supervisors;
- prompting A twice reuses A's runtime;
- cancelling A does not cancel B;
- closing A leaves B running;
- live events from A and B retain their real `sessionId`.

**Step 2: Run and verify failure**

```bash
pnpm vitest run tests/integration/agent-service.test.ts
```

Expected: FAIL because all Sessions share one supervisor.

**Step 3: Inject `SessionRuntimeManager`**

Replace the single-supervisor assumption with:

```ts
async prompt(sessionId: string, ...): Promise<SessionSummary> {
  const seed = this.seedForSession(sessionId, model, reasoningEffort)
  await this.runtime.ensureStarted(sessionId, seed)
  return this.runtime.prompt(sessionId, text)
}
```

Keep `AgentService` responsible for:

- model selection;
- durable user/assistant projection;
- memory and skill context;
- run status mapping;
- public `SessionBridge` behavior.

Move transport ownership to `SessionRuntimeManager`.

**Step 4: Preserve cancellation semantics**

`cancel(sessionId)`:

1. mark starting run cancelled if not yet started;
2. cancel the Session turn;
3. if cancellation times out, kill only that Session runtime;
4. never call the global worker transport stop.

**Step 5: Run tests**

```bash
pnpm vitest run tests/integration/agent-service.test.ts tests/runtime/session-runtime-manager.test.ts
pnpm typecheck
```

Expected: PASS.

**Step 6: Commit**

```bash
git add src/main/worker/agent-service.ts tests/integration/agent-service.test.ts
git commit -m "refactor: route agent sessions through isolated runtimes"
```

---

## Task 5: Add Runtime reservation to TaskKeeper admission

**Files:**
- Modify: `src/main/tasks/task-keeper.ts`
- Modify: `src/main/tasks/task-run-store.ts`
- Test: `tests/tasks/task-runner.test.ts`
- Test: `tests/tasks/task-run-store.test.ts`

**Step 1: Write failing admission tests**

Cover:

- related Tasks share one Session and never run at the same time;
- unrelated Tasks may start in separate runtimes;
- a Task is marked `running` only after runtime reservation succeeds;
- reservation failure leaves the Task `queued` or `failed` with a truthful error;
- queued Tasks continue after a runtime closes.

**Step 2: Run and verify failure**

```bash
pnpm vitest run tests/tasks/task-runner.test.ts tests/tasks/task-run-store.test.ts
```

Expected: FAIL.

**Step 3: Add Runtime identity to runs**

Add `runtime_id` to `task_runs`:

```sql
ALTER TABLE task_runs ADD COLUMN runtime_id TEXT;
```

Expose it on `TaskRun`:

```ts
runtimeId?: string
```

Extend `TaskRunStore.start()` input with optional `runtimeId`.

**Step 4: Reserve before status transition**

In `TaskKeeper.launch()`:

```ts
const reservation = await this.agent.reserveSession(sessionId)
this.tasks.updateStatus(task.id, { status: 'running', detail: 'Task execution started.' })
await this.agent.prompt(...)
```

Add `reserveSession(sessionId)` to the `TaskAgent` interface. `AgentService` implements it by ensuring the runtime is started.

If reservation fails:

- do not set Task to `running`;
- record the failure in Task detail;
- mark the Task failed with the truthful runtime-reservation error.

**Step 5: Run tests**

```bash
pnpm vitest run tests/tasks/task-runner.test.ts tests/tasks/task-run-store.test.ts
pnpm typecheck
```

Expected: PASS.

**Step 6: Commit**

```bash
git add src/main/tasks/task-keeper.ts src/main/tasks/task-run-store.ts tests/tasks/task-runner.test.ts tests/tasks/task-run-store.test.ts
git commit -m "feat: reserve isolated runtimes before task execution"
```

---

## Task 6: Implement idle, crash and recovery lifecycle

**Files:**
- Modify: `src/main/worker/session-runtime-manager.ts`
- Modify: `src/main/worker/agent-service.ts`
- Modify: `src/main/tasks/task-keeper.ts`
- Test: `tests/runtime/session-runtime-manager.test.ts`
- Test: `tests/tasks/task-runner.test.ts`

**Step 1: Write failing tests**

Cover:

- idle runtime closes after TTL;
- next Task in the same affinity lane rehydrates from `SessionStore`;
- crashed Session runtime marks the active Task failed or waiting for recovery;
- no other Session runtime is stopped by that crash;
- a restarted runtime receives the durable transcript seed;
- no automatic retry when an external effect is `unknown_effect`.

**Step 2: Run and verify failure**

```bash
pnpm vitest run tests/runtime/session-runtime-manager.test.ts tests/tasks/task-runner.test.ts
```

Expected: FAIL.

**Step 3: Implement crash mapping**

On `runtime.exited`:

```ts
agent.handleRuntimeExit(sessionId, code)
```

Rules:

- if Task status is running, call `failActive` with `Session runtime exited unexpectedly`;
- if the run had pending or unknown external effects, set `needs_review`;
- keep other runtimes untouched;
- remove stale `activeSessions` and `active` entries for that Task only.

**Step 4: Implement rehydration**

When creating a Session runtime seed, always read from `SessionStore`:

```ts
const seed = {
  sessionId,
  messages: loadAgentMessages(sessionId),
  model,
  reasoningEffort,
  skillContext,
  skillRevision,
}
```

Do not keep an in-memory history as the only source for a reopened Session.

**Step 5: Run tests**

```bash
pnpm vitest run tests/runtime/session-runtime-manager.test.ts tests/tasks/task-runner.test.ts
pnpm typecheck
```

Expected: PASS.

**Step 6: Commit**

```bash
git add src/main/worker/session-runtime-manager.ts src/main/worker/agent-service.ts src/main/tasks/task-keeper.ts tests/runtime/session-runtime-manager.test.ts tests/tasks/task-runner.test.ts
git commit -m "feat: recover interrupted isolated session runtimes"
```

---

## Task 7: Introduce `ToolCoordinator`

**Files:**
- Create: `src/main/tools/tool-coordinator.ts`
- Modify: `src/main/tools/tool-service.ts`
- Modify: `src/main/index.ts`
- Test: `tests/tools/tool-coordinator.test.ts`

**Step 1: Write failing routing tests**

Cover:

- file reads stay in the Host tool service;
- shell execution routes to the shell sandbox backend;
- browser tools route to the browser runtime;
- connector writes use Action Outbox and approval;
- Session runtime identity never controls tool isolation.

**Step 2: Run and verify failure**

```bash
pnpm vitest run tests/tools/tool-coordinator.test.ts
```

Expected: FAIL.

**Step 3: Implement routing**

```ts
export interface ToolExecutionRequest {
  sessionId: string
  taskId?: string
  workingDirectory?: string
  toolName: string
  args: unknown
  signal?: AbortSignal
}

export interface ToolExecutionBackend {
  supports(toolName: string): boolean
  execute(request: ToolExecutionRequest): Promise<ToolExecutionResult>
}
```

ToolCoordinator order:

1. browser tools;
2. shell tools;
3. connector/action tools;
4. workspace file tools;
5. unknown-tool error.

**Step 4: Route shell through an isolated process**

Add `ShellSandboxBackend` using:

- existing `ShellService` for initial compatibility;
- future `utilityProcess` or container backend behind the same interface;
- command timeout;
- cancellation;
- stdout/stderr truncation;
- approval and permission checks in Host.

**Step 5: Run tests**

```bash
pnpm vitest run tests/tools/tool-coordinator.test.ts
pnpm typecheck
```

Expected: PASS.

**Step 6: Commit**

```bash
git add src/main/tools/tool-coordinator.ts src/main/tools/tool-service.ts src/main/index.ts tests/tools/tool-coordinator.test.ts
git commit -m "feat: route shell and browser tools outside session runtimes"
```

---

## Task 8: Add runtime observability to diagnostics and task progress

**Files:**
- Modify: `src/shared/models.ts`
- Modify: `src/main/tasks/task-runner.ts`
- Modify: `src/main/ipc.ts` or create `src/main/worker/runtime-ipc.ts`
- Modify: `src/preload/index.ts`
- Modify: `src/renderer/DiagnosticsSettings.tsx`
- Modify: `src/main/diagnostics/diagnostics-service.ts`
- Test: `tests/e2e/session-runtime-isolation.spec.ts`

**Step 1: Write failing tests**

Assert Task progress can include:

```ts
runtimeId?: string
runtimeState?: SessionRuntimeState
```

and diagnostics list includes active Session runtime count.

**Step 2: Run and verify failure**

```bash
pnpm vitest run tests/renderer/task-rail.test.ts
```

Expected: FAIL.

**Step 3: Add read-only runtime diagnostics**

Expose:

```ts
interface RuntimeBridge {
  list(): Promise<SessionRuntimeSnapshot[]>
}
```

Include:

- runtime ID;
- Session ID;
- state;
- restart count;
- started/last-used timestamps;
- last error.

Do not expose PIDs or process environment.

**Step 4: Surface runtime state**

Keep runtime identity in the existing Diagnostics settings surface. Do not add a process indicator to Task detail, Task Dock, or the main conversation; ordinary Task progress remains the user-facing representation. Do not expose internal process IDs.

**Step 5: Run tests and typecheck**

```bash
pnpm vitest run tests/renderer/task-rail.test.ts
pnpm typecheck
```

Expected: PASS.

**Step 6: Commit**

```bash
git add src/shared/models.ts src/main/diagnostics/diagnostics-service.ts src/renderer/DiagnosticsSettings.tsx tests/e2e/session-runtime-isolation.spec.ts
git commit -m "feat: expose isolated runtime diagnostics"
```

---

## Task 9: Add per-runtime prewarm and graceful drain

**Files:**
- Modify: `src/main/worker/session-runtime-manager.ts`
- Modify: `src/main/index.ts`
- Test: `tests/runtime/session-runtime-manager.test.ts`

**Step 1: Write failing tests**

Cover:

- prewarm creates an unassigned runtime without a Session;
- a prewarmed runtime can be claimed once;
- a closing runtime receives no new prompts;
- old runtimes drain after active turns finish;
- `manager.stop()` closes all runtimes and rejects pending prompts.

**Step 2: Run and verify failure**

```bash
pnpm vitest run tests/runtime/session-runtime-manager.test.ts
```

Expected: FAIL.

**Step 3: Implement warm pool**

Add:

```ts
prewarm(count: number): Promise<void>
drainRuntime(runtimeId: string): Promise<void>
```

Use only a small warm count at app startup. Prewarming is optional and must not create Session identities.

**Step 4: Implement graceful app shutdown**

On app quit:

1. stop TaskKeeper admission;
2. allow active turns a bounded grace period;
3. close idle runtimes;
4. kill remaining runtimes;
5. close SessionStore.

**Step 5: Run tests**

```bash
pnpm vitest run tests/runtime/session-runtime-manager.test.ts
pnpm typecheck
```

Expected: PASS.

**Step 6: Commit**

```bash
git add src/main/worker/session-runtime-manager.ts src/main/index.ts tests/runtime/session-runtime-manager.test.ts
git commit -m "feat: prewarm and gracefully drain session runtimes"
```

---

## Task 10: Add end-to-end isolation and recovery coverage

**Files:**
- Create: `tests/e2e/session-runtime-isolation.spec.ts`
- Modify: `tests/e2e/task-active-followup.spec.ts`
- Modify: `tests/e2e/task-reroute.spec.ts`

**Step 1: Write the failing E2E test**

Test flow:

1. create Task A and Task C with `contextTaskId` A;
2. assert both use one Session and one runtime;
3. create unrelated Task B and assert a different runtime;
4. queue Task D while A runs and assert D remains queued;
5. kill B's runtime through the test-only diagnostics hook;
6. assert A/C continue and B is marked failed or recoverable;
7. reopen B and verify transcript recovery;
8. execute a shell tool in A and verify A's runtime ID does not change.

**Step 2: Run and verify failure**

```bash
pnpm build
pnpm exec playwright test tests/e2e/session-runtime-isolation.spec.ts --workers=1
```

Expected: FAIL until the manager is wired in production.

**Step 3: Add test-only runtime diagnostics**

Expose a test hook only under `BARN_E2E=1`:

```ts
killRuntimeForTest(runtimeId: string): Promise<void>
```

It must not be reachable from renderer production IPC.

**Step 4: Run E2E**

```bash
pnpm build
pnpm exec playwright test tests/e2e/session-runtime-isolation.spec.ts tests/e2e/task-active-followup.spec.ts tests/e2e/task-reroute.spec.ts --workers=1
```

Expected: PASS.

**Step 5: Commit**

```bash
git add tests/e2e/session-runtime-isolation.spec.ts tests/e2e/task-active-followup.spec.ts tests/e2e/task-reroute.spec.ts
git commit -m "test: cover isolated runtime recovery and affinity"
```

---

## Task 11: Roll out behind a feature flag and remove the shared runtime path

**Files:**
- Modify: `src/main/index.ts`
- Modify: `src/main/worker/agent-service.ts`
- Modify: `src/main/worker/session-runtime-manager.ts`
- Modify: `docs/plans/2026-12-02-session-runtime-isolation.md`

**Step 1: Roll out and compare**

The per-session path passed isolation, recovery, UI, mock-provider E2E, and real-provider soak testing before the shared path was removed.

**Step 2: Remove the shared path**

Completed:

- `SharedSessionRuntimeController` and the runtime-mode switch are removed;
- `WorkerRuntime` now owns one Session directly instead of a multi-Session map;
- `WorkerSupervisor` remains a one-runtime transport supervisor;
- `TaskKeeper` and `SessionStore` remain unchanged.

**Step 4: Run full verification**

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm security:check
pnpm docs:check
pnpm exec playwright test tests/e2e/tasks.spec.ts tests/e2e/task-guard.spec.ts tests/e2e/session-runtime-isolation.spec.ts --workers=1
```

Expected: all pass.

**Step 5: Commit**

```bash
git add src/main/index.ts src/main/worker/agent-service.ts src/main/worker/session-runtime-manager.ts docs/plans/2026-12-02-session-runtime-isolation.md
git commit -m "refactor: make isolated session runtimes the default"
```

---

## Acceptance Criteria

- Creating many Tasks never creates many processes immediately.
- Queued Tasks are admitted dynamically by TaskKeeper.
- Each active Session has one utility process.
- Related Tasks reuse one Session and one runtime.
- Same-Session Tasks serialize; unrelated Sessions run concurrently.
- A Session never changes runtime during a live turn.
- Shell/browser execution does not migrate the Session runtime.
- Killing one runtime does not kill other Sessions.
- A reopened Session reconstructs history from `SessionStore`.
- No unknown external effect is retried automatically.
- Idle runtimes close without losing transcript data.
- TaskGuard remains a watchdog and never owns admission.

## Validation Commands

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm security:check
pnpm docs:check
pnpm exec playwright test tests/e2e/tasks.spec.ts tests/e2e/task-guard.spec.ts tests/e2e/delegation-routing.spec.ts tests/e2e/session-runtime-isolation.spec.ts --workers=1
```

## Configuration

- `BARN_TASK_PROVIDER_CONCURRENCY=openai:4,anthropic:3`
- `BARN_TASK_SESSION_IDLE_MS=600000`
- `BARN_TASK_RUNTIME_PREWARM=1` (default: `1`; set to `0` to disable)
- `pnpm soak:real` runs the real-profile Router/Task/affinity soak against a temporary user-data copy

## Rollback

- Roll back by installing the previous application build.
- Do not alter durable Session or Task schemas during the first rollout.
- If runtime exit tracking proves unreliable, use a previous build; do not reintroduce a shared multi-Session worker.
