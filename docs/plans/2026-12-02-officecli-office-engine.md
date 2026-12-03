# OfficeCLI Office Engine Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add a first-class Office engine to Barn Desktop that can create, inspect, edit, and visually verify DOCX/PPTX/XLSX files while following Codex-like filesystem semantics: explicit paths are authoritative, attached originals are edited in place, and Barn never introduces a default "Save As" step.

**Architecture:** A pinned OfficeCLI binary runs behind a Host-owned `OfficeCliService`. The service exposes a small typed tool surface through `ToolService` and the Worker runtime, performs atomic staged mutations, records artifact events in the Session transcript, and projects completed files into result cards with Open and Open file location actions. Attachments keep the original source path for agent work and use a separate managed preview copy for thumbnails.

**Tech Stack:** Electron 45, TypeScript, Pi Agent runtime, Zod, TypeBox, Vitest, Playwright, electron-builder, OfficeCLI v1.0.163.

---

## Product Semantics

These rules are non-negotiable:

| User request | Required behavior |
|---|---|
| "Generate this at `/path/file.pptx`" | Write directly to `/path/file.pptx`. Do not show Save As. |
| User attaches `report.docx` and asks to change it | Edit `report.docx` in place. Do not create a hidden or visible copy. |
| User gives a directory but no filename | Put the generated file in that directory with a sensible filename. |
| User gives no location | Create under the current working directory, or under Barn's managed output root when no working directory exists. Report the actual absolute path. |
| User says "copy", "export", or "save as" | Only then create a separate output file. |
| After completion | Show the actual path with Open and Open file location actions. Never show a default Save As button. |

The original file must be protected internally with staging and atomic replacement, but that protection is not exposed as a user save flow.

## Non-goals

- Do not build a full Word/PowerPoint/Excel editor.
- Do not expose OfficeCLI's raw command string, MCP shell, `watch` HTTP server, or arbitrary XML editing to the model.
- Do not support `.doc`, `.ppt`, `.xls`, macro-enabled Office files, or PDF generation in the first release.
- Do not claim HTML-rendered Office output is pixel-identical to Microsoft Office.
- Do not run OfficeCLI updates at runtime.

## Invariants

- All OfficeCLI commands use an argv array; no model string is passed through a shell.
- Only `docx`, `pptx`, and `xlsx` are accepted.
- An in-place edit targets exactly the attached `path`.
- If `targetPath` is omitted from `office_apply`, `targetPath = path`.
- A mutation is not committed unless OfficeCLI batch execution and OpenXML validation succeed.
- The original file is left untouched if staging, editing, validation, or external-change detection fails.
- Every completed Office write emits one durable artifact event containing the real path.
- No attachment may lose its original source path when copied for preview.
- `OFFICECLI_SKIP_UPDATE=1` and `OFFICECLI_NO_AUTO_RESIDENT=1` are set for the first implementation.
- OfficeCLI version is pinned and SHA256-verified during packaging.
- The result card follows the real path; it does not ask the user to save again.

## Target Structure

```text
scripts/
  fetch-officecli.ts
  officecli-assets.ts

resources/officecli/
  README.md
  LICENSE
  darwin-arm64/officecli
  darwin-x64/officecli
  win32-x64/officecli.exe

src/main/office/
  officecli-executor.ts
  officecli-service.ts
  office-file-service.ts
  office-renderer.ts
  office-artifacts.ts
  office-errors.ts

src/main/artifacts/
  artifact-ipc.ts

src/shared/models.ts
  AttachmentDescriptor.previewPath
  VisibleResultCard.filePath
  VisibleResultCard.fileAction
  ArtifactBridge

src/main/tools/tool-service.ts
  office_inspect
  office_create
  office_apply
  office_render

src/worker/worker-runtime.ts
  matching TypeBox tool schemas

src/main/session/session-ipc.ts
  original-path attachments + preview copies

src/main/tasks/task-keeper.ts
  durable Office artifact projection

src/renderer/AssistantResult.tsx
  Open + Open file location actions
```

## Tool Surface

### `office_inspect`

Read-only. Returns text, outline, stats, issues, or validation results.

```json
{
  "path": "/absolute/report.docx",
  "mode": "issues",
  "limit": 30
}
```

### `office_create`

Creates a blank Office file or a copy from an optional template.

```json
{
  "format": "pptx",
  "path": "/absolute/board-deck.pptx",
  "templatePath": "/absolute/template.pptx"
}
```

`path` is optional. If omitted, resolve to:

```text
<workingDirectory>/<safe-name>.<format>
```

or:

```text
<outputRoot>/<taskId>/<safe-name>.<format>
```

### `office_apply`

Applies structured batch edits. If `targetPath` is omitted, edit `path` in place.

```json
{
  "path": "/absolute/Q3-review.pptx",
  "operations": [
    { "command": "set", "path": "/slide[3]/shape[1]", "props": { "text": "Revenue" } },
    { "command": "add", "parent": "/slide[3]", "type": "shape", "props": { "text": "25%", "x": "2cm", "y": "5cm" } }
  ]
}
```

Explicit target:

```json
{
  "path": "/absolute/source.docx",
  "targetPath": "/Users/bobby/Documents/Final/report.docx",
  "operations": []
}
```

### `office_render`

Returns rendered PNG pages as image content for multimodal inspection.

```json
{
  "path": "/absolute/deck.pptx",
  "pages": [1, 2, 3],
  "maxPages": 8,
  "maxWidth": 1600
}
```

---

## Task 1: Record the proposed architecture decision

**Files:**
- Create: `.agents/notes/proposed/architecture/2026-12-02-officecli-office-engine.md`
- Test: `pnpm docs:check`

**Step 1: Write the proposed Agent Note**

```markdown
# Agent Note: OfficeCLI-backed Office engine

Status: proposed

## Problem

Barn can inspect Office files as text and render PDFs, but it cannot create or
edit DOCX, PPTX, or XLSX files. Users also expect Codex-like filesystem behavior:
an explicit path is authoritative and an attached original is edited in place.

## Proposal

Run a pinned OfficeCLI binary behind a Host-owned typed tool boundary. Office
writes are staged and validated before atomic commit. The tool layer edits the
input path when no target is specified. Durable artifact events produce result
cards with Open and Open file location actions, but no default Save As action.

## Alternatives considered

- Directly generate OOXML in the Worker: rejected because it is brittle, unsafe,
  and cannot provide a reliable render-inspect-fix loop.
- Expose OfficeCLI's free-form MCP command tool: rejected because it weakens type
  safety and bypasses Host path policy.
- Copy every edited file before writing: rejected because it violates the user's
  explicit in-place edit intent.
- Use only pptxgenjs/docx/exceljs: rejected because editing existing complex files
  and visual verification would require separate engines.

## Acceptance criteria

- DOCX/PPTX/XLSX create, inspect, apply, validate, and render flows work.
- Explicit paths are honored exactly.
- Attached originals are edited in place by default.
- Failed writes do not damage the original.
- Result cards expose Open and Open file location.
- OfficeCLI is pinned, checksum-verified, and packaged per target.

## Risks

- OfficeCLI is fast-moving; pin and regression-test each upgrade.
- Native document parsing is a security boundary.
- HTML rendering is not pixel-identical to Microsoft Office.
- Screenshot/HTML fidelity may depend on external font or equation assets.
```

**Step 2: Run the docs check**

Run:

```bash
pnpm docs:check
```

Expected: PASS.

**Step 3: Commit**

```bash
git add .agents/notes/proposed/architecture/2026-12-02-officecli-office-engine.md
git commit -m "docs: propose OfficeCLI office engine"
```

---

## Task 2: Add pinned OfficeCLI asset provisioning

**Files:**
- Create: `scripts/officecli-assets.ts`
- Create: `scripts/fetch-officecli.ts`
- Create: `resources/officecli/README.md`
- Modify: `package.json`
- Modify: `electron-builder.yml`
- Modify: `.gitignore`

**Step 1: Add the pinned asset map**

Create `scripts/officecli-assets.ts`:

```ts
export const OFFICECLI_VERSION = '1.0.163'

export interface OfficeCliAsset {
  asset: string
  sha256: string
  binary: string
}

export const OFFICECLI_ASSETS = {
  'darwin-arm64': {
    asset: 'officecli-mac-arm64',
    sha256: '12bbe7c322a4114533bcc115e8ff6255917a35de0432c85111be534c82a9cbe1',
    binary: 'officecli',
  },
  'darwin-x64': {
    asset: 'officecli-mac-x64',
    sha256: 'd9737acd91771bcdbc33850423a7edc4a805cc8dd4053a910cd88401baba630c',
    binary: 'officecli',
  },
  'win32-x64': {
    asset: 'officecli-win-x64.exe',
    sha256: '8c351bff88728b538f2754bbfd3a09ea2cf6199c78a9e4feeca717d0135a9f56',
    binary: 'officecli.exe',
  },
} as const satisfies Record<string, OfficeCliAsset>

export type OfficeCliTarget = keyof typeof OFFICECLI_ASSETS
```

**Step 2: Add the fetch script**

Create `scripts/fetch-officecli.ts` modeled on `scripts/fetch-ripgrep.ts`:

```ts
import { createHash } from 'node:crypto'
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { OFFICECLI_ASSETS, OFFICECLI_VERSION, type OfficeCliTarget } from './officecli-assets'

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const platform = valueAfter(args, '--platform') ?? process.platform
  const arch = valueAfter(args, '--arch') ?? process.arch
  const target = `${platform}-${arch}` as OfficeCliTarget
  const spec = OFFICECLI_ASSETS[target]
  if (spec === undefined) throw new Error(`No pinned OfficeCLI asset for ${target}`)

  const url = `https://github.com/iOfficeAI/OfficeCLI/releases/download/v${OFFICECLI_VERSION}/${spec.asset}`
  const response = await fetch(url, { redirect: 'follow' })
  if (!response.ok) throw new Error(`Download failed: ${response.status} ${response.statusText}`)
  const data = Buffer.from(await response.arrayBuffer())
  const digest = createHash('sha256').update(data).digest('hex')
  if (digest !== spec.sha256) throw new Error(`Checksum mismatch for ${spec.asset}`)

  const output = join(process.cwd(), 'resources', 'officecli', target)
  await mkdir(output, { recursive: true })
  const binary = join(output, spec.binary)
  await writeFile(binary, data)
  if (spec.binary === 'officecli') await chmod(binary, 0o755)
  console.log(`OfficeCLI ${OFFICECLI_VERSION} ready at ${binary}`)
}

function valueAfter(args: string[], name: string): string | undefined {
  const index = args.indexOf(name)
  return index < 0 ? undefined : args[index + 1]
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
```

**Step 3: Add package scripts**

In `package.json`:

```json
{
  "scripts": {
    "officecli:fetch": "tsx scripts/fetch-officecli.ts",
    "officecli:fetch:win": "tsx scripts/fetch-officecli.ts --platform win32 --arch x64",
    "package:mac": "pnpm ripgrep:fetch && pnpm officecli:fetch && electron-vite build && electron-builder --mac",
    "package:mac:dir": "pnpm ripgrep:fetch && pnpm officecli:fetch && electron-vite build && electron-builder --mac --dir",
    "package:win": "pnpm ripgrep:fetch:win && pnpm officecli:fetch:win && electron-vite build && electron-builder --win",
    "package:win:dir": "pnpm ripgrep:fetch:win && pnpm officecli:fetch:win && electron-vite build && electron-builder --win --dir"
  }
}
```

**Step 4: Package the binary outside asar**

Modify `electron-builder.yml`:

```yaml
files:
  - out/**/*
  - resources/**/*
  - package.json
  - "!resources/rg/**"
  - "!resources/officecli/**"
extraResources:
  - from: resources/rg
    to: rg
  - from: resources/officecli
    to: officecli
```

Add to `.gitignore`:

```text
resources/officecli/*/officecli
resources/officecli/*/officecli.exe
```

Keep `resources/officecli/README.md` and `LICENSE` tracked.

**Step 5: Fetch and verify**

Run:

```bash
pnpm officecli:fetch
test -x resources/officecli/darwin-arm64/officecli
resources/officecli/darwin-arm64/officecli --version
```

Expected:

```text
1.0.163
```

For Windows CI:

```powershell
pnpm officecli:fetch:win
```

**Step 6: Commit**

```bash
git add scripts/officecli-assets.ts scripts/fetch-officecli.ts resources/officecli/README.md package.json electron-builder.yml .gitignore
git commit -m "build: package pinned OfficeCLI binary"
```

---

## Task 3: Add the process executor boundary

**Files:**
- Create: `src/main/office/officecli-executor.ts`
- Create: `src/main/office/office-errors.ts`
- Test: `tests/office/officecli-executor.test.ts`

**Step 1: Write failing executor tests**

Cover:

```ts
it('passes every argument separately without a shell', async () => {
  const calls: unknown[] = []
  const executor = createOfficeCliExecutor({
    resolveBinary: () => '/bin/officecli',
    spawnImpl: (...args) => {
      calls.push(args)
      return fakeChild({ stdout: '{"success":true}', code: 0 })
    },
  })
  await executor.run(['view', 'a b.pptx', 'text', '--json'])
  expect(JSON.stringify(calls[0])).toContain('a b.pptx')
  expect(JSON.stringify(calls[0])).not.toContain('bash -c')
})
```

Add tests for timeout, max output, abort, and non-zero exit.

**Step 2: Run the failing tests**

```bash
pnpm vitest run tests/office/officecli-executor.test.ts
```

Expected: FAIL because the executor does not exist.

**Step 3: Implement the executor**

Create `src/main/office/officecli-executor.ts`:

```ts
import { spawn } from 'node:child_process'
import type { OfficeCliTarget } from '../../../scripts/officecli-assets'

export interface OfficeCliRunOptions {
  cwd: string
  timeoutMs?: number
  maxOutputBytes?: number
  signal?: AbortSignal
}

export interface OfficeCliRunResult {
  exitCode: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  aborted: boolean
}

export interface OfficeCliExecutor {
  run(args: string[], options: OfficeCliRunOptions): Promise<OfficeCliRunResult>
}

export interface OfficeCliExecutorOptions {
  binaryPath: string
  environment?: NodeJS.ProcessEnv
  spawnImpl?: typeof spawn
}

export function createOfficeCliExecutor(options: OfficeCliExecutorOptions): OfficeCliExecutor {
  const spawnImpl = options.spawnImpl ?? spawn
  return {
    run(args, runOptions) {
      return new Promise((resolve, reject) => {
        const child = spawnImpl(options.binaryPath, args, {
          cwd: runOptions.cwd,
          env: {
            ...options.environment,
            OFFICECLI_SKIP_UPDATE: '1',
            OFFICECLI_NO_AUTO_RESIDENT: '1',
          },
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        })
        let stdout = ''
        let stderr = ''
        let timedOut = false
        let aborted = false
        const max = runOptions.maxOutputBytes ?? 10_000_000
        const append = (current: string, chunk: Buffer): string =>
          Buffer.byteLength(current) >= max ? current : (current + chunk.toString('utf8')).slice(0, max)
        child.stdout?.on('data', (chunk: Buffer) => { stdout = append(stdout, chunk) })
        child.stderr?.on('data', (chunk: Buffer) => { stderr = append(stderr, chunk) })
        const kill = (): void => { try { child.kill('SIGKILL') } catch {} }
        const timer = setTimeout(() => { timedOut = true; kill() }, runOptions.timeoutMs ?? 120_000)
        const abort = (): void => { aborted = true; kill() }
        runOptions.signal?.addEventListener('abort', abort, { once: true })
        child.once('error', reject)
        child.once('close', (exitCode) => {
          clearTimeout(timer)
          runOptions.signal?.removeEventListener('abort', abort)
          resolve({ exitCode, stdout, stderr, timedOut, aborted })
        })
      })
    },
  }
}
```

**Step 4: Add binary path resolution**

Create `src/main/office/officecli-path.ts`:

```ts
import { app } from 'electron'
import { join } from 'node:path'
import type { OfficeCliTarget } from '../../../scripts/officecli-assets'

export function officeCliTarget(): OfficeCliTarget {
  return `${process.platform}-${process.arch}` as OfficeCliTarget
}

export function resolveOfficeCliBinary(): string {
  const target = officeCliTarget()
  const binary = process.platform === 'win32' ? 'officecli.exe' : 'officecli'
  return app.isPackaged
    ? join(process.resourcesPath, 'officecli', target, binary)
    : join(app.getAppPath(), 'resources', 'officecli', target, binary)
}
```

**Step 5: Run tests and typecheck**

```bash
pnpm vitest run tests/office/officecli-executor.test.ts
pnpm typecheck
```

Expected: PASS.

**Step 6: Commit**

```bash
git add src/main/office/officecli-executor.ts src/main/office/officecli-path.ts src/main/office/office-errors.ts tests/office/officecli-executor.test.ts
git commit -m "feat: add OfficeCLI process boundary"
```

---

## Task 4: Implement atomic file mutation semantics

**Files:**
- Create: `src/main/office/office-file-service.ts`
- Test: `tests/office/office-file-service.test.ts`

**Step 1: Write failing tests**

Cover these behaviors:

```ts
it('edits the source path in place when targetPath is omitted', async () => {
  const result = await service.mutateAtomic({
    sourcePath,
    targetPath: sourcePath,
    apply: async (workingPath) => writeFile(workingPath, 'updated'),
    validate: async () => undefined,
  })
  expect(result.action).toBe('updated')
  expect(await readFile(sourcePath, 'utf8')).toBe('updated')
})

it('leaves the original unchanged when validation fails', async () => {
  await expect(service.mutateAtomic({
    sourcePath,
    targetPath: sourcePath,
    apply: async (workingPath) => writeFile(workingPath, 'broken'),
    validate: async () => { throw new Error('invalid ooxml') },
  })).rejects.toThrow('invalid ooxml')
  expect(await readFile(sourcePath, 'utf8')).toBe('original')
})
```

Add a concurrent external-change test using `mtimeMs` or size change during `apply`.

**Step 2: Run the failing tests**

```bash
pnpm vitest run tests/office/office-file-service.test.ts
```

Expected: FAIL.

**Step 3: Implement staged replacement**

Create `src/main/office/office-file-service.ts`:

```ts
import { randomUUID } from 'node:crypto'
import { chmod, copyFile, mkdir, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'

export interface AtomicMutationInput {
  sourcePath: string
  targetPath: string
  apply(workingPath: string): Promise<void>
  validate(workingPath: string): Promise<void>
  signal?: AbortSignal
}

export interface AtomicMutationResult {
  path: string
  action: 'created' | 'updated'
}

export class OfficeFileService {
  async mutateAtomic(input: AtomicMutationInput): Promise<AtomicMutationResult> {
    const sourceInfo = await stat(input.sourcePath)
    if (!sourceInfo.isFile()) throw new Error(`Not a file: ${input.sourcePath}`)
    await mkdir(dirname(input.targetPath), { recursive: true, mode: 0o700 })

    const extension = extname(input.targetPath)
    const stem = basename(input.targetPath, extension)
    const workingPath = join(dirname(input.targetPath), `.${stem}.barn-office-${randomUUID()}${extension}`)

    try {
      await copyFile(input.sourcePath, workingPath)
      await chmod(workingPath, sourceInfo.mode & 0o777)
      input.signal?.throwIfAborted()
      await input.apply(workingPath)
      input.signal?.throwIfAborted()
      await input.validate(workingPath)

      const currentInfo = await stat(input.sourcePath)
      if (currentInfo.size !== sourceInfo.size || currentInfo.mtimeMs !== sourceInfo.mtimeMs) {
        throw new Error(`File changed while Barn was editing it: ${input.sourcePath}`)
      }

      await rename(workingPath, input.targetPath)
      return { path: input.targetPath, action: input.targetPath === input.sourcePath ? 'updated' : 'created' }
    } finally {
      await rm(workingPath, { force: true })
    }
  }
}
```

**Step 4: Add create semantics**

Add `createAtomic` for blank files:

```ts
async createAtomic(input: {
  targetPath: string
  create(workingPath: string): Promise<void>
  validate(workingPath: string): Promise<void>
  overwrite: boolean
  signal?: AbortSignal
}): Promise<'created' | 'updated'> {
  // Create in a sibling temp path, validate, then rename.
  // If !overwrite and target exists, throw before invoking OfficeCLI.
}
```

**Step 5: Run tests**

```bash
pnpm vitest run tests/office/office-file-service.test.ts
pnpm typecheck
```

Expected: PASS.

**Step 6: Commit**

```bash
git add src/main/office/office-file-service.ts tests/office/office-file-service.test.ts
git commit -m "feat: add atomic Office file mutations"
```

---

## Task 5: Implement the OfficeCLI service

**Files:**
- Create: `src/main/office/officecli-service.ts`
- Test: `tests/office/officecli-service.test.ts`

**Step 1: Define normalized response types**

```ts
export interface OfficeCliEnvelope<T = unknown> {
  success: boolean
  data: T
  message?: string
  warnings?: Array<{ code?: string; message: string }>
}
```

The service must parse stdout as JSON and reject:

- non-zero exit codes;
- `success: false`;
- malformed JSON;
- timeout or abort.

**Step 2: Write failing service tests**

Use a fake executor and assert exact argv:

```ts
it('runs validate with JSON output', async () => {
  const executor = fakeExecutor({ stdout: '{"success":true,"data":"ok"}' })
  await service.validate('/tmp/a.docx')
  expect(executor.args).toEqual(['validate', '/tmp/a.docx', '--json'])
})
```

Also assert:

- `apply` writes a private temp JSON file and uses `batch --input <file> --stop-on-error --json`;
- unsupported extensions fail before spawning;
- `renderHtml` uses `view <path> html -o <out> --json`.

**Step 3: Implement the service**

```ts
export class OfficeCliService {
  constructor(
    private readonly executor: OfficeCliExecutor,
    private readonly files: OfficeFileService,
    private readonly tempRoot: string,
  ) {}

  async inspect(path: string, mode: OfficeInspectMode, options: OfficeInspectOptions = {}) {
    const args = ['view', path, mode, '--json']
    if (options.start !== undefined) args.push('--start', String(options.start))
    if (options.end !== undefined) args.push('--end', String(options.end))
    if (options.limit !== undefined) args.push('--limit', String(options.limit))
    return this.json(args, path)
  }

  async validate(path: string) {
    return this.json(['validate', path, '--json'], path)
  }

  async apply(path: string, targetPath: string, operations: OfficeOperation[], signal?: AbortSignal) {
    const format = officeFormat(path)
    return this.files.mutateAtomic({
      sourcePath: path,
      targetPath,
      signal,
      apply: async (workingPath) => {
        const batchPath = join(this.tempRoot, `office-batch-${randomUUID()}.json`)
        try {
          await writeFile(batchPath, JSON.stringify(operations), 'utf8')
          await this.json([
            'batch', workingPath,
            '--input', batchPath,
            '--stop-on-error',
            '--json',
          ], workingPath, signal)
        } finally {
          await rm(batchPath, { force: true })
        }
      },
      validate: async (workingPath) => {
        await this.validate(workingPath)
      },
    })
  }
}
```

Add `create`, `merge`, `renderHtml`, and `renderScreenshot` methods. The public service must not expose a generic `run(command: string)`.

**Step 4: Run tests**

```bash
pnpm vitest run tests/office/officecli-service.test.ts
pnpm typecheck
```

Expected: PASS.

**Step 5: Commit**

```bash
git add src/main/office/officecli-service.ts tests/office/officecli-service.test.ts
git commit -m "feat: add typed OfficeCLI service"
```

---

## Task 6: Add typed Office tools and path semantics

**Files:**
- Modify: `src/main/tools/tool-service.ts`
- Modify: `src/main/tools/tool-coordinator.ts`
- Test: `tests/tools/office-tools.test.ts`

**Step 1: Add tool schemas**

In `src/main/tools/tool-service.ts`:

```ts
const officeFormatSchema = z.enum(['docx', 'pptx', 'xlsx'])

const officeInspectInput = z.object({
  path: z.string().min(1).max(4_000),
  mode: z.enum(['text', 'annotated', 'outline', 'stats', 'issues']).default('outline'),
  start: z.number().int().positive().optional(),
  end: z.number().int().positive().optional(),
  limit: z.number().int().min(1).max(100).optional(),
}).strict()

const officeCreateInput = z.object({
  format: officeFormatSchema,
  path: z.string().min(1).max(4_000).optional(),
  name: z.string().trim().min(1).max(180).optional(),
  templatePath: z.string().min(1).max(4_000).optional(),
}).strict()

const officeApplyInput = z.object({
  path: z.string().min(1).max(4_000),
  targetPath: z.string().min(1).max(4_000).optional(),
  operations: z.array(z.object({
    command: z.enum(['add', 'set', 'remove', 'move', 'swap']),
    path: z.string().min(1).optional(),
    parent: z.string().min(1).optional(),
    type: z.string().min(1).optional(),
    props: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
    to: z.string().min(1).optional(),
    from: z.string().min(1).optional(),
    index: z.number().int().optional(),
    after: z.string().min(1).optional(),
    before: z.string().min(1).optional(),
  }).strict()).min(1).max(500),
}).strict()

const officeRenderInput = z.object({
  path: z.string().min(1).max(4_000),
  pages: z.array(z.number().int().positive()).max(12).optional(),
  maxPages: z.number().int().min(1).max(8).optional(),
  maxWidth: z.number().int().min(256).max(4_096).optional(),
}).strict()
```

Add them to `TOOL_INPUTS` and document them in `ROUTER_TOOL_DESCRIPTIONS`. Add `office_inspect` and `office_render` to `ROUTER_DIRECT_TOOLS`; keep write tools available to Workers.

**Step 2: Add path resolution rules**

Add private methods:

```ts
private async officeSourcePath(input: string, roots: string[], workingRoot: string): Promise<string> {
  return this.safeExistingPath(input, roots, workingRoot)
}

private async officeTargetPath(
  input: string | undefined,
  sourcePath: string | undefined,
  format: OfficeFormat,
  roots: string[],
  workingRoot: string,
  taskId: string | undefined,
): Promise<string> {
  if (input !== undefined) return this.safeWritablePath(input, roots, workingRoot)
  if (sourcePath !== undefined) return sourcePath
  const directory = workingRoot === this.options.workspaceRoot && taskId !== undefined
    ? join(this.options.outputRoot, taskId)
    : workingRoot
  const defaultName = `barn-${new Date().toISOString().replaceAll(/[:.]/g, '-')}.${format}`
  return this.safeWritablePath(join(directory, defaultName), roots, workingRoot)
}
```

The exact default filename can be improved later; correctness is that it is deterministic and visible in the result.

**Step 3: Implement `office_apply`**

```ts
const sourcePath = await this.officeSourcePath(args.path, roots, workingRoot)
const targetPath = args.targetPath === undefined
  ? sourcePath
  : await this.safeWritablePath(args.targetPath, roots, workingRoot)
if (targetPath !== sourcePath) {
  await this.requireRecommendedApproval({
    kind: 'external-write',
    title: 'Approve Office output',
    summary: `Create ${targetPath} from ${sourcePath}?`,
    ...(context.taskId === undefined ? {} : { taskId: context.taskId }),
  }, context.signal)
}
const result = await this.office.apply(sourcePath, targetPath, args.operations, context.signal)
return {
  content: [{ type: 'text', text: `Updated ${result.path}` }],
  details: {
    artifact: {
      type: 'office',
      path: result.path,
      action: result.action,
      format: officeFormat(result.path),
      title: basename(result.path),
    },
  },
}
```

No Save As prompt is involved. The card is emitted later from artifact details.

**Step 4: Register the office routing lane**

In `src/main/index.ts`:

```ts
const toolCoordinator = new ToolCoordinator([
  toolServiceBackend('browser', (name) => name.startsWith('browser_'), tools),
  toolServiceBackend('office', (name) => name.startsWith('office_'), tools),
  toolServiceBackend('shell', (name) => name === 'shell', tools),
  toolServiceBackend('connector', (name) => name.startsWith('connector_') || name.startsWith('watch_'), tools),
  toolServiceBackend('workspace', () => true, tools),
])
```

**Step 5: Run tests**

```bash
pnpm vitest run tests/tools/office-tools.test.ts
pnpm typecheck
```

Expected: PASS.

**Step 6: Commit**

```bash
git add src/main/tools/tool-service.ts src/main/tools/tool-coordinator.ts src/main/index.ts tests/tools/office-tools.test.ts
git commit -m "feat: add typed Office tools"
```

---

## Task 7: Add Office tools to the Worker runtime

**Files:**
- Modify: `src/worker/worker-runtime.ts`
- Modify: `src/shared/agent-prompts.ts`
- Test: `tests/prompt/agent-prompts.test.ts`
- Test: `tests/worker/worker-runtime.test.ts`

**Step 1: Add TypeBox definitions**

Inside `createTools` in `src/worker/worker-runtime.ts`, add:

```ts
tools.push(tool(
  'office_inspect',
  'Inspect Office File',
  'Inspect a DOCX, PPTX, or XLSX file. Use before editing and after editing to check structure or issues.',
  Type.Object({
    path: Type.String({ minLength: 1, maxLength: 4_000 }),
    mode: Type.Optional(Type.Union([
      Type.Literal('text'),
      Type.Literal('annotated'),
      Type.Literal('outline'),
      Type.Literal('stats'),
      Type.Literal('issues'),
    ])),
    start: Type.Optional(Type.Integer({ minimum: 1 })),
    end: Type.Optional(Type.Integer({ minimum: 1 })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  }),
  executeTool,
))

tools.push(tool(
  'office_create',
  'Create Office File',
  'Create a blank DOCX, PPTX, or XLSX file. Honor an explicit user path exactly.',
  Type.Object({
    format: Type.Union([Type.Literal('docx'), Type.Literal('pptx'), Type.Literal('xlsx')]),
    path: Type.Optional(Type.String({ minLength: 1, maxLength: 4_000 })),
    name: Type.Optional(Type.String({ minLength: 1, maxLength: 180 })),
    templatePath: Type.Optional(Type.String({ minLength: 1, maxLength: 4_000 })),
  }),
  executeTool,
))

tools.push(tool(
  'office_apply',
  'Edit Office File',
  'Apply structured edits. If targetPath is omitted, edit the input file in place. Never create a copy unless explicitly requested.',
  Type.Object({
    path: Type.String({ minLength: 1, maxLength: 4_000 }),
    targetPath: Type.Optional(Type.String({ minLength: 1, maxLength: 4_000 })),
    operations: Type.Array(Type.Record(Type.String(), Type.Unknown()), { minItems: 1, maxItems: 500 }),
  }),
  executeTool,
))
```

Add `office_render` inside `if (supportsImages)` because it returns image blocks.

**Step 2: Add Worker prompt rules**

Extend `WORKER_TOOL_PROTOCOL` in `src/shared/agent-prompts.ts`:

```text
Use office_inspect before editing an existing Office file. Use office_apply to
change Office documents. If the user supplied an original file or an explicit
output path, use that exact path. Omit targetPath to edit the original in place.
Do not create copies or suggest Save As unless the user asked to copy, export,
or save as. After office_apply, inspect issues or render visual pages before
declaring the deliverable complete. Report the actual absolute path.
```

**Step 3: Add prompt tests**

Assert the Worker prompt contains:

- `office_apply`;
- in-place edit instruction;
- explicit path instruction;
- no default Save As.

**Step 4: Run tests**

```bash
pnpm vitest run tests/prompt/agent-prompts.test.ts tests/worker/worker-runtime.test.ts
pnpm typecheck
```

Expected: PASS.

**Step 5: Commit**

```bash
git add src/worker/worker-runtime.ts src/shared/agent-prompts.ts tests/prompt/agent-prompts.test.ts tests/worker/worker-runtime.test.ts
git commit -m "feat: expose Office tools to workers"
```

---

## Task 8: Preserve original attachment paths

**Problem:** `sessions:attach` currently copies every selected file to the managed attachment store and returns that copy as `path`. Editing that copy would not modify the user's original file.

**Files:**
- Modify: `src/shared/models.ts`
- Modify: `src/main/session/session-ipc.ts`
- Modify: `src/main/tasks/task-store.ts`
- Modify: `src/renderer/AttachmentStrip.tsx`
- Test: `tests/session/attachment-semantics.test.ts`
- Test: `tests/tasks/task-store.test.ts`

**Step 1: Extend `AttachmentDescriptor`**

In `src/shared/models.ts`:

```ts
export interface AttachmentDescriptor {
  name: string
  /** The real user path. Agent tools must use this path. */
  path: string
  /** Optional managed copy used only for thumbnails and previews. */
  previewPath?: string
  size: number
  kind?: 'file' | 'directory'
}
```

**Step 2: Change `sessions:attach`**

Return the source path as `path`, and the managed copy as `previewPath`:

```ts
return Promise.all(result.filePaths.map(async (sourcePath) => {
  const name = basename(sourcePath)
  const sourceInfo = await stat(sourcePath)
  const destination = join(sessionDirectory, storedAttachmentFileName(randomUUID(), name))
  if (sourceInfo.isDirectory()) {
    await cp(sourcePath, destination, { recursive: true, force: true, errorOnExist: false })
    return { name, path: sourcePath, previewPath: destination, size: 0, kind: 'directory' as const }
  }
  await copyFile(sourcePath, destination)
  const copiedInfo = await stat(destination)
  return {
    name,
    path: sourcePath,
    previewPath: destination,
    size: copiedInfo.size,
    kind: 'file' as const,
  }
}))
```

The managed copy remains preview-only. Agent prompts already use `file.path`, so after this change they target the original.

**Step 3: Preserve the field through persistence**

Update `normalizeAttachments` in `src/main/tasks/task-store.ts`:

```ts
previewPath: typeof attachment.previewPath === 'string' && attachment.previewPath.length > 0
  ? attachment.previewPath
  : undefined,
```

Keep all path length and type validation.

**Step 4: Use the preview path in the UI**

In `src/renderer/AttachmentStrip.tsx`:

```ts
const previewSource = file.previewPath ?? file.path
void window.barn.sessions.getAttachmentPreview(previewSource)
```

Use `file.path` as the card key and title. Do not show the managed preview path to the user.

**Step 5: Add regression tests**

Assert that a simulated attach result has:

```ts
expect(descriptor.path).toBe('/Users/bobby/Desktop/source.pptx')
expect(descriptor.previewPath).toContain('/workspace/attachments/')
```

Assert `office_apply` receives `descriptor.path`, not `previewPath`.

**Step 6: Run tests**

```bash
pnpm vitest run tests/session/attachment-semantics.test.ts tests/tasks/task-store.test.ts
pnpm typecheck
```

Expected: PASS.

**Step 7: Commit**

```bash
git add src/shared/models.ts src/main/session/session-ipc.ts src/main/tasks/task-store.ts src/renderer/AttachmentStrip.tsx tests/session/attachment-semantics.test.ts tests/tasks/task-store.test.ts
git commit -m "fix: preserve original attachment paths"
```

---

## Task 9: Record durable Office artifacts

**Files:**
- Modify: `src/shared/models.ts`
- Modify: `src/main/worker/agent-service.ts`
- Modify: `src/main/tasks/task-keeper.ts`
- Create: `src/main/office/office-artifacts.ts`
- Test: `tests/tasks/task-artifacts.test.ts`

**Step 1: Define the artifact contract**

In `src/main/office/office-artifacts.ts`:

```ts
export interface OfficeArtifact {
  type: 'office'
  path: string
  action: 'created' | 'updated'
  format: 'docx' | 'pptx' | 'xlsx'
  title: string
}

export function officeArtifactFromToolResult(
  toolName: string,
  result: { details: unknown; isError?: boolean },
): OfficeArtifact | undefined {
  if (result.isError === true) return undefined
  if (!toolName.startsWith('office_')) return undefined
  // Parse result.details.artifact with a strict Zod schema.
}
```

The schema must reject relative paths and unsupported extensions.

**Step 2: Persist an artifact event**

In `AgentService`, after a successful tool execution and before returning to the Worker, append:

```ts
if (artifact !== undefined) {
  this.sessions.append(sessionId, [{
    type: 'tool.artifact',
    data: {
      taskId: taskId ?? null,
      toolName: message.toolName,
      artifact,
    },
    actor: { kind: 'system', id: 'tool' },
  }])
}
```

This event is durable and does not enter model context.

**Step 3: Collect artifacts at Task completion**

In `TaskKeeper`, add:

```ts
function officeArtifactsForSession(
  sessions: Pick<SessionStore, 'read'>,
  sessionId: string,
): OfficeArtifact[] {
  const byPath = new Map<string, OfficeArtifact>()
  for (const event of sessions.read(sessionId)) {
    if (event.type !== 'tool.artifact') continue
    const artifact = parseOfficeArtifact(event.data)
    if (artifact !== undefined) byPath.set(artifact.path, artifact)
  }
  return [...byPath.values()]
}
```

Change `taskArtifacts(task)` to append:

```ts
...officeArtifacts.map((artifact) => `file:${artifact.path}`)
```

Keep the existing `workspace:` artifact for compatibility.

**Step 4: Project the primary artifact into the visible result**

In `projectTaskResult`, add metadata:

```ts
const primaryOfficeArtifact = officeArtifacts.at(-1)
const resultCard = primaryOfficeArtifact === undefined
  ? undefined
  : {
      version: 1,
      kind: 'file',
      title: primaryOfficeArtifact.title,
      description: primaryOfficeArtifact.action === 'updated'
        ? 'Updated the original file.'
        : 'Created the requested file.',
      meta: dirname(primaryOfficeArtifact.path),
      filePath: primaryOfficeArtifact.path,
      fileAction: primaryOfficeArtifact.action,
    }
```

Persist `resultCard` under `metadata.resultCard`.

**Step 5: Test**

Assert:

- generated file result becomes a file card;
- in-place edit card says `fileAction: 'updated'`;
- explicit target card says `fileAction: 'created'`;
- no card is emitted for failed tools;
- artifact events survive a Session reload.

Run:

```bash
pnpm vitest run tests/tasks/task-artifacts.test.ts
pnpm typecheck
```

Expected: PASS.

**Step 6: Commit**

```bash
git add src/shared/models.ts src/main/worker/agent-service.ts src/main/tasks/task-keeper.ts src/main/office/office-artifacts.ts tests/tasks/task-artifacts.test.ts
git commit -m "feat: persist and project Office artifacts"
```

---

## Task 10: Add Open and Open file location

**Files:**
- Modify: `src/shared/models.ts`
- Modify: `src/preload/index.ts`
- Create: `src/main/artifacts/artifact-ipc.ts`
- Modify: `src/main/index.ts`
- Modify: `src/renderer/AssistantResult.tsx`
- Modify: `src/renderer/App.tsx`
- Modify: `src/renderer/conversation.ts`
- Modify: `src/renderer/i18n/resources.ts`
- Test: `tests/artifacts/artifact-ipc.test.ts`
- Test: `tests/renderer/conversation.test.ts`

**Step 1: Extend the result card and bridge**

In `src/shared/models.ts`:

```ts
export interface VisibleResultCard {
  version: 1
  kind: VisibleResultCardKind
  title: string
  description?: string
  provider?: string
  meta?: string
  status?: string
  href?: string
  filePath?: string
  fileAction?: 'created' | 'updated'
  image?: VisibleResultCardImage
}

export interface ArtifactBridge {
  open(path: string): Promise<void>
  reveal(path: string): Promise<void>
}
```

Add `artifacts: ArtifactBridge` to `BarnBridge`.

**Step 2: Implement guarded IPC**

Create `src/main/artifacts/artifact-ipc.ts`:

```ts
import { realpath, stat } from 'node:fs/promises'
import { ipcMain, shell, type IpcMainInvokeEvent } from 'electron'
import { z } from 'zod'
import { isDeniedPath } from '../tools/workspace-path-policy'

export function registerArtifactIpc(
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean,
  accessRoots: readonly string[],
): void {
  const resolve = async (value: unknown): Promise<string> => {
    const path = await realpath(z.string().min(1).max(4_000).parse(value))
    if (isDeniedPath(path)) throw new Error('Access to this path is denied')
    const info = await stat(path)
    if (!info.isFile()) throw new Error('Artifact is not a file')
    if (!accessRoots.some((root) => path === root || path.startsWith(`${root}/`) || path.startsWith(`${root}\\`))) {
      throw new Error('Artifact is outside the authorized file scope')
    }
    return path
  }

  ipcMain.handle('artifacts:open', async (event, path) => {
    if (!isTrustedSender(event)) throw new Error('Untrusted sender')
    const resolved = await resolve(path)
    const error = await shell.openPath(resolved)
    if (error !== '') throw new Error(error)
  })

  ipcMain.handle('artifacts:reveal', async (event, path) => {
    if (!isTrustedSender(event)) throw new Error('Untrusted sender')
    shell.showItemInFolder(await resolve(path))
  })
}
```

Register it in `src/main/index.ts` after `accessRoots` is available.

**Step 3: Add preload methods**

```ts
const artifacts: ArtifactBridge = {
  open: (path) => ipcRenderer.invoke('artifacts:open', path),
  reveal: (path) => ipcRenderer.invoke('artifacts:reveal', path),
}
```

**Step 4: Add actions to the result card**

Extend `AssistantResult` props:

```ts
onOpenFile?: (path: string) => void
onRevealFile?: (path: string) => void
```

Render:

```tsx
{card.filePath !== undefined && onOpenFile !== undefined && (
  <Button type="button" onClick={() => onOpenFile(card.filePath!)}>
    {t('artifacts.open')}
  </Button>
)}
{card.filePath !== undefined && onRevealFile !== undefined && (
  <Button type="button" onClick={() => onRevealFile(card.filePath!)}>
    {t('artifacts.showInFolder')}
  </Button>
)}
```

Do not add a Save As button.

**Step 5: Parse the new fields**

In `conversation.ts`, allow `filePath` and `fileAction`; reject relative paths and unsupported action values.

**Step 6: Add i18n strings**

English:

```text
Open
Open file location
```

Chinese:

```text
打开
打开文件位置
```

**Step 7: Run tests**

```bash
pnpm vitest run tests/artifacts/artifact-ipc.test.ts tests/renderer/conversation.test.ts
pnpm security:check
pnpm typecheck
```

Expected: PASS.

**Step 8: Commit**

```bash
git add src/shared/models.ts src/preload/index.ts src/main/artifacts/artifact-ipc.ts src/main/index.ts src/renderer/AssistantResult.tsx src/renderer/App.tsx src/renderer/conversation.ts src/renderer/i18n/resources.ts tests/artifacts/artifact-ipc.test.ts tests/renderer/conversation.test.ts
git commit -m "feat: add Office artifact file actions"
```

---

## Task 11: Add visual rendering through OfficeCLI HTML and Electron

**Files:**
- Create: `src/main/office/office-renderer.ts`
- Modify: `src/main/tools/tool-service.ts`
- Test: `tests/office/office-renderer.test.ts`
- E2E: `tests/e2e/office-artifacts.spec.ts`

**Step 1: Use OfficeCLI only for HTML generation**

The OfficeCLI process must not open a browser in production. It runs:

```bash
officecli view <path> html --page <n> -o <html> --json
```

The Electron renderer then captures the HTML.

**Step 2: Implement the hidden renderer**

Create `src/main/office/office-renderer.ts`:

```ts
export class OfficeRenderer {
  async capture(htmlPath: string, options: { width: number; height: number }) {
    const window = new BrowserWindow({
      show: false,
      width: options.width,
      height: options.height,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        partition: 'office-preview',
      },
    })
    try {
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      window.webContents.on('will-navigate', (event) => event.preventDefault())
      await window.loadFile(htmlPath)
      await window.webContents.executeJavaScript('document.fonts?.ready')
      const image = await window.webContents.capturePage()
      return image.toPNG()
    } finally {
      window.destroy()
    }
  }
}
```

**Step 3: Block remote content by default**

Create a dedicated session partition and deny `http` and `https` requests unless the asset is explicitly allowlisted. The first release should prefer security over rendering remote equations or 3D assets. If the document needs them, return a warning rather than opening an unrestricted browser.

**Step 4: Implement `office_render`**

```ts
const source = await this.officeSourcePath(args.path, roots, workingRoot)
const render = await this.office.renderPages(source, {
  pages: args.pages,
  maxPages: args.maxPages,
  maxWidth: args.maxWidth,
})
return {
  content: [
    { type: 'text', text: JSON.stringify({ path: source, pages: render.pages }) },
    ...render.images.map((image) => ({
      type: 'image' as const,
      data: image.toString('base64'),
      mimeType: 'image/png',
    })),
  ],
  details: { path: source, pages: render.pages, totalPages: render.totalPages },
}
```

**Step 5: Add E2E coverage**

Add an E2E scenario that:

1. creates a PPTX through the conversation;
2. calls `office_render`;
3. verifies the model receives images;
4. verifies the output file exists at the requested path;
5. verifies the result card includes Open and Open file location.

Run:

```bash
pnpm vitest run tests/office/office-renderer.test.ts
pnpm test:e2e -- tests/e2e/office-artifacts.spec.ts
```

Expected: PASS.

**Step 6: Commit**

```bash
git add src/main/office/office-renderer.ts src/main/tools/tool-service.ts tests/office/office-renderer.test.ts tests/e2e/office-artifacts.spec.ts
git commit -m "feat: render Office pages through Electron"
```

---

## Task 12: Add drag-and-drop attachment registration

**Files:**
- Modify: `src/main/session/session-ipc.ts`
- Modify: `src/preload/index.ts`
- Modify: `src/renderer/components/PromptBar.jsx`
- Modify: `src/renderer/TaskDetailPage.tsx`
- Test: `tests/session/attachment-semantics.test.ts`
- E2E: `tests/e2e/office-artifacts.spec.ts`

**Step 1: Extract attach registration**

Create an internal `registerAttachments(sessionId, sourcePaths)` function used by both:

- `sessions:attach` after file picker;
- `sessions:register-attachments` after a drop.

The function must return the original source `path` and managed `previewPath`.

**Step 2: Add a drop bridge**

Expose a preload method that resolves dropped File objects to absolute paths using Electron's `webUtils.getPathForFile` and calls `sessions:register-attachments`.

The renderer must send absolute source paths, never fake browser file names.

**Step 3: Add drop UI**

On drop:

- reject unsupported/binary types only for preview, not silently;
- attach all dropped files;
- keep the input focused;
- do not copy the original path into a different visible path.

**Step 4: Add E2E coverage**

Drag a fixture PPTX into the composer, ask to change slide 1, and assert the original fixture was modified and no copy was created beside it.

**Step 5: Commit**

```bash
git add src/main/session/session-ipc.ts src/preload/index.ts src/renderer/components/PromptBar.jsx src/renderer/TaskDetailPage.tsx tests/session/attachment-semantics.test.ts tests/e2e/office-artifacts.spec.ts
git commit -m "feat: support original-path file drops"
```

---

## Task 13: Add Office-specific error handling and cancellation

**Files:**
- Modify: `src/main/office/officecli-executor.ts`
- Modify: `src/main/office/officecli-service.ts`
- Modify: `src/main/tools/tool-service.ts`
- Modify: `src/renderer/i18n/resources.ts`
- Test: `tests/office/office-errors.test.ts`

**Step 1: Normalize OfficeCLI errors**

Map these cases to user-facing errors:

| Condition | User-facing text |
|---|---|
| Missing binary | Office editing is unavailable in this build. |
| Unsupported extension | Barn supports modern DOCX, PPTX, and XLSX files only. |
| `file_locked` | Close the file in Word, PowerPoint, Excel, or WPS and try again. |
| `invalid_value` | The requested document change was invalid. |
| `unsupported_property` | That formatting operation is not supported. |
| Validation failure | The edited file failed validation and the original was not changed. |
| Timeout | Office editing took too long and was stopped. |
| Abort | Office editing was cancelled. |

**Step 2: Ensure cancellation covers the whole pipeline**

Cancellation must stop:

- OfficeCLI batch execution;
- validation;
- rendering;
- BrowserWindow capture;
- any pending approval wait.

**Step 3: Add tests**

Tests must assert that a failed validation does not emit an artifact event.

Run:

```bash
pnpm vitest run tests/office/office-errors.test.ts
pnpm typecheck
```

Expected: PASS.

**Step 4: Commit**

```bash
git add src/main/office/officecli-executor.ts src/main/office/officecli-service.ts src/main/tools/tool-service.ts src/renderer/i18n/resources.ts tests/office/office-errors.test.ts
git commit -m "fix: harden Office error handling"
```

---

## Task 14: Harden the execution boundary

**Files:**
- Modify: `src/main/office/officecli-executor.ts`
- Modify: `src/main/sandbox/macos-seatbelt.ts`
- Modify: `src/main/index.ts`
- Test: `tests/office/officecli-executor.test.ts`
- Test: `tests/sandbox/macos-shell.test.ts`

**Step 1: Enforce the command allowlist**

`OfficeCliService` may invoke only:

```text
create
view
inspect-equivalent view modes
get
query
add
set
remove
move
swap
batch
merge
validate
dump
```

Do not expose `install`, `watch`, `mcp`, `plugins`, `raw`, `raw-set`, or arbitrary shell execution to the model.

**Step 2: Run with a scrubbed environment**

Pass only the environment needed by OfficeCLI. Do not inherit provider keys, connector credentials, SSH configuration, or browser profiles.

**Step 3: Use macOS Seatbelt where available**

Add an argv-based Seatbelt runner so OfficeCLI can execute:

```text
sandbox-exec -p <profile> <officecli> <args...>
```

without constructing a shell command. Allow:

- reads from the source and authorized roots;
- writes only to the target directory and private temp root;
- no network.

On Windows and Linux, document that the process boundary is not currently an OS sandbox and keep path validation, argv isolation, and timeout controls mandatory.

**Step 4: Enforce limits**

- Max input Office file: 100 MB.
- Max operations per batch: 500.
- Max stdout/stderr per command: 10 MB.
- Max render pages: 8 per call.
- Max concurrent Office jobs: 1 per Task.
- Max concurrent Office jobs globally: 2.
- Cold command timeout: 120 seconds.
- Render timeout: 180 seconds.

**Step 5: Run tests**

```bash
pnpm vitest run tests/office/officecli-executor.test.ts tests/sandbox/macos-shell.test.ts
pnpm security:check
pnpm typecheck
```

Expected: PASS.

**Step 6: Commit**

```bash
git add src/main/office/officecli-executor.ts src/main/sandbox/macos-seatbelt.ts src/main/index.ts tests/office/officecli-executor.test.ts tests/sandbox/macos-shell.test.ts
git commit -m "security: harden OfficeCLI execution"
```

---

## Task 15: Add integration and release verification

**Files:**
- Create: `tests/office/officecli.integration.test.ts`
- Create: `tests/e2e/office-artifacts.spec.ts`
- Create: `scripts/verify-officecli-package.ts`
- Modify: `package.json`
- Modify: `docs/RELEASE.md`

**Step 1: Add opt-in integration tests**

Run the real binary only when explicitly enabled:

```bash
BARN_OFFICECLI_INTEGRATION=1 pnpm vitest run tests/office/officecli.integration.test.ts
```

The test must:

- create PPTX, DOCX, and XLSX;
- add content;
- validate all three;
- verify `=SUM(A1:A2)` computes;
- edit a DOCX in place;
- render a PPTX page;
- verify a failed batch leaves the source untouched.

**Step 2: Add artifact E2E scenarios**

Cover:

1. explicit path output;
2. attach-and-edit original;
3. no-path default output;
4. result card Open file location;
5. cancellation midway;
6. locked file error.

**Step 3: Add package verification**

Create `scripts/verify-officecli-package.ts` to check:

- packaged binary exists under `Contents/Resources/officecli/<target>/`;
- executable mode is set on macOS;
- binary `--version` matches `OFFICECLI_VERSION`;
- macOS binary is signed;
- no OfficeCLI binary is inside `app.asar`.

Run:

```bash
pnpm package:mac:dir
pnpm tsx scripts/verify-officecli-package.ts release/mac-arm64/Barn.app
```

Expected: all checks PASS.

**Step 4: Run the full verification suite**

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm security:check
pnpm test:e2e
```

Expected: PASS.

**Step 5: Commit**

```bash
git add tests/office/officecli.integration.test.ts tests/e2e/office-artifacts.spec.ts scripts/verify-officecli-package.ts package.json docs/RELEASE.md
git commit -m "test: verify Office engine end to end"
```

---

## Task 16: Update Agent Notes and delivery documentation

**Files:**
- Modify: `.agents/notes/proposed/architecture/2026-12-02-officecli-office-engine.md`
- Create: `resources/officecli/LICENSE`
- Create: `resources/officecli/NOTICE`
- Modify: `docs/RELEASE.md`

**Step 1: Replace the proposed note with the implemented note**

Move it to:

```text
.agents/notes/implemented/architecture/2026-12-02-officecli-office-engine.md
```

Update status to `implemented` and record the shipped:

- pinned version;
- tool names;
- in-place edit semantics;
- attachment `previewPath` semantics;
- artifact event and result card behavior;
- sandbox limitations;
- render limitations.

**Step 2: Add license notices**

Include the OfficeCLI Apache-2.0 license and NOTICE in `resources/officecli/`.

**Step 3: Update release docs**

Document:

- OfficeCLI version pin;
- binary fetch and checksum;
- macOS nested binary signing;
- Windows packaging;
- manual smoke test steps;
- known rendering limitation when external equation/3D assets are blocked.

**Step 4: Run docs and security checks**

```bash
pnpm docs:check
pnpm security:check
```

Expected: PASS.

**Step 5: Commit**

```bash
git add .agents/notes/implemented/architecture/2026-12-02-officecli-office-engine.md resources/officecli/LICENSE resources/officecli/NOTICE docs/RELEASE.md
git commit -m "docs: record OfficeCLI office engine"
```

---

## Acceptance Criteria

The implementation is complete only when all of the following are true:

1. A user can ask Barn to create a DOCX, PPTX, or XLSX and receives a real Office file.
2. A user can attach an existing Office file and request changes; the original path is modified in place.
3. An explicit output path is honored exactly.
4. No path is requested if the user already supplied one.
5. No default Save As action appears in the UI.
6. Result cards show Open and Open file location.
7. A failed batch or validation leaves the original file byte-for-byte unchanged.
8. A file changed externally during editing is not overwritten.
9. Unsupported extensions, locked files, missing binaries, and validation failures have actionable errors.
10. Artifact paths survive Task/Session reload.
11. OfficeCLI never runs through a shell string controlled by the model.
12. OfficeCLI is pinned, checksum-verified, and packaged outside `app.asar`.
13. macOS packaging signs the nested executable and passes the package verifier.
14. `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm security:check`, and `pnpm test:e2e` pass.
15. The implemented Agent Note matches the shipped behavior.

## Rollout

1. Land the engine behind `BARN_OFFICECLI=1` if needed during development.
2. Dogfood create, inspect, edit, and render flows internally.
3. Run the integration suite on macOS arm64, macOS x64, and Windows x64.
4. Enable by default in the next release after artifact-path and in-place-edit tests pass.
5. Keep the old text extraction path as fallback when the OfficeCLI binary is unavailable.
6. Do not enable runtime OfficeCLI auto-update.

## Key Risks and Mitigations

| Risk | Mitigation |
|---|---|
| OfficeCLI is fast-moving | Pin `v1.0.163`, checksum, upgrade deliberately with regression tests |
| Native parser security | argv isolation, path policy, size limits, timeout, macOS Seatbelt |
| In-place corruption | staged sibling copy, validation, external-change check, atomic rename |
| Attachment copy reaches model instead of original | `path` is original, `previewPath` is managed copy only |
| Render differs from Microsoft Office | treat rendering as QA, not a guarantee; report limitations |
| No installed Chrome/Edge | do not rely on OfficeCLI screenshot; use Electron HTML capture |
| Binary size | per-platform asset; exclude from asar; package only target architecture |
| File locked by Office/WPS | detect `file_locked`, ask user to close the app, never force overwrite |
| Result card points to stale path | artifact event stores the actual committed path and action |
| Large document hangs | input cap, page cap, timeout, cancellation propagation |

---

## Implementation Status

Implemented on 2026-12-03.

- Pinned OfficeCLI `1.0.163` fetch and SHA256 verification are in `scripts/fetch-officecli.ts`.
- Typed Office tools are available to Workers.
- In-place edits and explicit target paths are implemented.
- Attachments preserve the original path and use a managed preview copy.
- Durable Office artifacts project into file result cards with Open and Open file location.
- Rendered Office pages use OfficeCLI HTML through a sandboxed Electron window.
- Real OfficeCLI integration and Electron E2E validation pass.
- Packaged macOS app verification confirms the binary is executable, versioned, and outside `app.asar`.


### General intent contract follow-up

The Office-specific edit policy was removed and replaced with a generic
`IntentContract` host boundary. Router-generated Task contracts now carry the
verbatim request, assumptions, scope markers, and file mutation policy. The Host
strips unsupported scope expansion before persistence and requires an updated
artifact at the attached original for in-place file edits.

File artifacts are generic. `write_file`, `edit_file`, and Office mutation tools
all emit the same file artifact contract, so completion validation is not tied
to Office formats.
