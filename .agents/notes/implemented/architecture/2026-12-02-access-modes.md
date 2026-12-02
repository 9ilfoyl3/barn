# Agent Note: Two access modes grant complete user-file scope with risk-based approvals

Status: implemented

## Problem

Ordinary users expect a local Agent to find and organize files on the Desktop, in Documents, and on mounted drives such as `D:` without first configuring a folder allowlist. The previous file tools were bounded by the managed workspace and the current working directory, so a plain prompt could not reach those files. A three-way approval picker (ask every time, smart approval, unrestricted) also added a decision ordinary users could not predict.

## Decision

Barn exposes two access modes through the Prompt Bar: `recommended` and `full`.

Both modes grant the same complete user-file scope: the home directory and existing mounted user volumes. `~` expands to the user's home in file tools. System locations and credential stores remain denied even in `full` mode.

`recommended` is the default. Reads and ordinary writes inside the user-file scope proceed automatically. Existing-file overwrites, destructive shell commands, external writes, and other approval-backed actions ask through the existing durable Approval flow.

`full` is opt-in and switches the permission preset so external writes and destructive actions are allowed. Existing-file overwrites and destructive shell commands no longer ask. The mode is visible in the Prompt Bar, persisted in the encrypted Desktop database, and can be changed back at any time.

The Host remains the security boundary. File roots are resolved by the Host, not supplied by the model. ToolService adds the mode's user-file roots to its path checks. The macOS Seatbelt profile now denies reads under `/Users` outside the authorized read roots while continuing to allow the system binaries and libraries the shell needs. Browser uploads use the same user-file roots. Shell commands that match common mutating patterns are approval-gated in `recommended` mode; only `full` mode or an approved file-changing command adds the user-file roots to that shell's write roots. Shell writes remain bounded by the resolved write roots.

The access-mode picker is rendered inside the Prompt Bar immediately after the attachment button. Model and reasoning-effort controls sit together to the left of Send. The Prompt Bar owns only presentation and selection; policy evaluation stays in Main.

## Alternatives considered

**Three modes copied from a general assistant picker.** Rejected because “smart approval” is hard to make predictable, and ordinary users do not need to reason about three overlapping concepts.

**Ask the user to choose readable folders at onboarding.** Rejected because the product promise is to handle a plain request such as “organize my Desktop”; a one-time folder wizard turns that into setup work. Mounted user volumes are included in the profile instead.

**Silently default to unrestricted access.** Rejected because the user must be able to see and reverse a mode that removes confirmations. The Prompt Bar chip is the persistent disclosure and control.

**Run the Agent process with full host access as some local Agent products do.** Rejected because Barn keeps model-driven Workers behind Host-owned, typed tools. The mode broadens file scope and approval presets; it does not move OS authority into the Worker.

## Consequences

- A plain prompt can search and organize the user's ordinary files without a folder picker.
- Credential paths, browser profiles, keychains, and system locations remain hard-denied.
- `full` mode removes most confirmations and therefore carries materially higher prompt-injection and data-loss risk; it stays opt-in and visibly marked.
- Shell command classification is intentionally conservative but heuristic. A command hidden inside a script or interpreter can still perform a write that the pattern does not recognize; write roots and the Host sandbox remain the final bound.
- macOS still controls Desktop, Documents, Downloads, and Full Disk Access at the OS layer. Barn does not bypass or simulate those prompts.
- External-read behavior and general browser navigation are unchanged by this note; they continue to follow connector and browser capability rules.
