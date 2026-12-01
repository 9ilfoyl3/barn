# Agent Note: Codex integration is staged from model provider to sandboxed runtime

Status: proposed

## Problem

Barn should use Codex models and, if the product requires it, Codex's native agent loop without weakening the local-first security boundary. Comma already integrates Codex as an external runtime: one `codex app-server` per profile, one thread per Session, per-thread configuration, a runner that survives Station restarts, and external ChatGPT tokens. Comma can run Codex with `danger-full-access` because it executes inside a disposable cloud VM. Barn runs on the user's computer, so copying that model would expose the user's OS, credentials, and files.

## Proposal

Stage the work in two independent tracks.

Track A adds `openai-codex` as a Barn model provider. The Electron Host uses pi-ai's existing ChatGPT OAuth flow, stores the resulting OAuth credential in `EncryptedCredentialStore`, and keeps model streaming inside the Host. The existing Pi Worker, Host tools, approvals, sandbox, and Session storage remain unchanged. This is the default and first shippable path.

Track B adds Codex as a second execution runtime only if native Codex behavior is a product requirement. The Host starts a pinned `codex app-server` per runtime profile, stores one thread per Session, and exposes Barn capabilities through `dynamicTools` and `item/tool/call` rather than a loopback MCP server. Codex native shell and file tools run only inside a per-Session OS sandbox with `workspace-write`, writable roots limited to the managed workspace, output, and temp roots, and network denied. External writes continue through `ToolService`, `PermissionService`, and the durable Action outbox. A Codex runtime is unavailable on platforms without an enforcing sandbox.

The Host remains the only owner of credentials, approvals, persistence, and external effects. Codex thread state is an execution detail; Barn Session events, Task results, Approvals, and Actions remain the product facts. Runtime versions are pinned and checked at startup, and app-server protocol usage is covered by contract tests against that version.

## Alternatives considered

**Use Codex only as a model provider.** Rejected as the complete answer because it does not provide Codex's native agent loop, tools, or skills. Accepted as the first track because it covers the common need with no new OS execution surface.

**Run Codex app-server with `danger-full-access` and `approvalPolicy: never` as Comma does.** Rejected because Comma's isolation comes from a disposable cloud VM, which Barn does not have on the user's computer.

**Route Barn tools through a loopback MCP server and per-Session bearer token.** Rejected as the default because `dynamicTools` and `item/tool/call` preserve the same capability boundary with no extra listener or token. MCP remains a fallback if a pinned Codex version cannot use dynamic tools reliably.

**Put Codex credentials in the app-server environment or write `auth.json`.** Rejected because provider tokens would move outside the Host's encrypted credential path. External token login and refresh requests keep credentials in Host memory and the encrypted store.

**Require a user-installed Codex CLI.** Rejected for the default product path because it is not beginner-friendly and weakens version control. A pinned, signed, bundled runtime is preferred; a user-installed CLI can remain a developer option.

## Acceptance criteria

- A user can sign in with ChatGPT and use `openai-codex` models without installing Codex CLI.
- OAuth credentials persist across restarts, refresh without double-refresh, and are removed on sign-out.
- No token reaches the renderer, Worker, prompt, logs, crash reports, or shell environment.
- Track B runs Codex in a per-Session sandbox with network denied and writes limited to managed roots.
- Codex native approvals, if enabled, create durable Barn Approvals; denial and timeout produce no external effect.
- Barn connector writes from Codex always pass through PermissionService and the Action outbox.
- A crashed app-server or Host marks the active run interrupted or unknown and never replays an unknown external effect.
- A Codex runtime version mismatch disables the runtime with an actionable error instead of attempting an unknown protocol.
- macOS is supported first; Windows remains unavailable until an enforcing sandbox is verified.

## Risks

- Codex app-server and external-token APIs are experimental and can change between versions.
- A shared app-server can make one crash affect several Sessions; loaded threads and restart policy must stay bounded.
- Bundling the Codex binary adds package size, signing, notarization, licensing, and update obligations.
- Dynamic tool support and approval request shapes must be validated against the pinned version before implementation.
- ChatGPT subscription terms and quotas must be respected; Barn must not bypass limits or share accounts.
- The native Codex shell remains a larger blast radius than Barn's typed tools and requires dedicated security testing.
