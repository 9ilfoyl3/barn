# Agent Note: macOS Seatbelt permits metadata traversal to authorized roots

Status: implemented

## Problem

The macOS Seatbelt profile denies file reads under `/Users` and then allows data reads beneath the selected working directory, managed roots, and authorized user-file roots. A later rule can reopen a descendant, but it cannot help a process resolve the literal ancestor paths on the way to that descendant.

Git exposes this when the selected working directory is a linked worktree. Git validates its working path and the linked `.git` control path by walking from `/Users`. Even when `/Users/<user>` and the worktree metadata are authorized, Seatbelt rejects metadata access to `/Users`, so commands such as `git status`, `git diff`, and `git rev-parse` fail with:

```text
fatal: Invalid path '/Users': Operation not permitted
```

## Decision

The Seatbelt profile grants `file-read-metadata` on the literal ancestor directories of every authorized read root. It keeps the broad `/Users` data-read denial, grants full reads only below authorized roots, and applies credential-path denials last.

This is metadata-only. It permits path lookup and `stat` on ancestor directories but does not permit listing `/Users` or reading file data outside an authorized root.

## Alternatives considered

**Hard-code metadata access for `/Users` only.** Rejected because the same path-resolution problem can affect other authorized roots and future denied ancestors. Deriving ancestors from the policy keeps the rule correct as roots change.

**Grant `file-read*` on `/Users`.** Rejected because it would expose every user directory and unrelated home contents, rather than only resolving paths to roots Barn has already authorized.

**Bypass Seatbelt when the access mode is `full`.** Rejected because `full` changes approval and write policy, not the requirement for an enforcing sandbox. System and credential locations must remain unavailable.

**Require users to use ordinary repositories only.** Rejected because linked Git worktrees are a standard coding workflow and the sandbox can support them without broadening data access.

## Consequences

- Git commands work in a linked worktree when its selected directory and metadata location are both authorized, such as the Home root under `full` access.
- Ancestor metadata remains visible only on explicit literal paths; directory enumeration and file contents outside authorized roots remain denied.
- Interactive terminals keep their narrower policy. A terminal can resolve ancestors of its working directory but cannot read linked-worktree metadata that lives outside its authorized roots.
- Every authorized read root contributes ancestor metadata rules, including managed output and temporary roots already covered by the default macOS read policy.
