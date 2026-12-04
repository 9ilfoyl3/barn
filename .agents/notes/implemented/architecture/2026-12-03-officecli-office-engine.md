# Agent Note: OfficeCLI-backed Office engine

Status: implemented

## Problem

Barn could extract text from modern Office files and render PDFs, but it could
not create or edit DOCX, PPTX, or XLSX files. Existing attachment handling also
copied files into a managed store and exposed the copy as the Agent-visible
path, so an in-place edit request would not modify the user's original file.

## Decision

Barn bundles a pinned OfficeCLI `1.0.163` binary outside `app.asar` and runs it
behind a Host-owned typed tool boundary. Workers receive `office_inspect`,
`office_create`, `office_apply`, and `office_render`; they do not receive a
free-form OfficeCLI shell or raw XML tool.

File semantics follow the user's explicit intent. `office_apply` edits the input
path in place when `targetPath` is omitted. An explicit output path is written
exactly as supplied. Barn does not introduce a default Save As step. Mutations
are staged in a sibling file, validated, checked against concurrent source
changes, and atomically committed.

Attachment descriptors now keep the original user path in `path` and create a
managed preview-only copy in `previewPath`. This applies to picker attachments
and dropped files. Agent prompts and Office tools use `path`; thumbnails use
`previewPath`.

Successful Office writes persist a `tool.artifact` Session event. Task completion
projects Office artifacts into `file:` result artifacts and a file result card
with Open and Open file location actions. Both actions are guarded by trusted
sender checks, path policy, and canonical authorized roots.

OfficeCLI runs with `OFFICECLI_SKIP_UPDATE=1` and
`OFFICECLI_NO_AUTO_RESIDENT=1`. Commands use argv arrays, scrubbed environment
variables, bounded output, bounded time, supported-extension checks, and a
100 MB input limit. Each OfficeCLI invocation owns a process group. Timeout and
cancellation kill that group; normal exit drains a bounded final output window,
then clears any remaining descendants and settles independently of inherited
pipe handles. This prevents a
LibreOffice `soffice` descendant from holding its Task open or surviving a
cancelled render. Renderer crashes map
to `render_unavailable` with a retryable explanation instead of surfacing the
underlying daemon dump. Visual verification uses OfficeCLI HTML plus a sandboxed
Electron BrowserWindow with outbound network requests denied rather than
depending on an installed Chrome or Edge.

Router and Worker both see the structured Office mutation tools. Prompt and
tool descriptions direct DOCX, PPTX, and XLSX work through `office_create`,
`office_inspect`, `office_apply`, and `office_render`. The generic shell rejects
`soffice` and `libreoffice` commands even in full access mode, because a shell
conversion would bypass Office process isolation, staged file safety, and typed
error projection.

## Alternatives considered

- Emitting OOXML directly from the Worker was rejected because it is brittle and
  cannot provide a reliable structured edit and render-inspect-fix loop.
- Exposing OfficeCLI's MCP tool was rejected because its single free-form
  command string weakens typed tool validation and bypasses Host path policy.
- Copy-on-write for every edit was rejected because it contradicts an attached
  original-file edit request and adds an unwanted Save As product flow.
- Relying on the system browser for screenshots was rejected because it makes
  visual verification depend on user-installed browsers and runs outside Barn's
  content controls.
- Letting the Worker use LibreOffice through the generic shell for Office
  formats was rejected because it bypasses process-tree cleanup, atomic
  mutation, and the typed Office error surface.

## Consequences

- Barn can produce real Office files and modify attached originals directly.
- A failed batch or validation leaves the original unchanged.
- Result cards reflect the committed path and action.
- OfficeCLI upgrades require a deliberate version/hash change and regression
  testing.
- HTML rendering is a visual QA surface, not a Microsoft Office pixel-identity
  guarantee. Equation and 3D assets served from external CDNs remain blocked by
  the Electron renderer.
- A crashed Office renderer does not leave either the command or its task stuck
  waiting on a descendant process. The user gets a retryable render error and
  the source file remains unchanged.
- Windows and Linux process isolation currently relies on argv separation,
  scrubbed environment, path policy, limits, and timeouts rather than an OS
  sandbox equivalent to macOS Seatbelt.


## General intent and artifact boundary

The initial Office-specific policy was replaced by a general Host-owned intent
boundary. `TaskContract.intent` stores the user's verbatim request, a derived
goal, assumptions, scope markers, and the inferred file mutation policy.

The Host normalizes every Router-generated Task contract before persistence:

- The verbatim request is immutable and is included in the Worker task brief.
- Derived scope cannot add quantifiers or a file policy the user did not state.
- Unsupported scope expansion is removed.
- An attached file requested for modification defaults to `in-place`.
- The Worker brief places the verbatim request above derived goals and
  assumptions.

File artifacts are now generic rather than Office-only. `write_file`,
`edit_file`, and Office mutation tools all emit a `file` artifact. Task
completion checks a general file mutation policy: an `in-place` attachment edit
must produce an `updated` artifact at the attached original path or the Task
fails. This keeps completion validation independent of Office file types.
