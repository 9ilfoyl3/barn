# Agent Note: Conversation shows edited files with review and undo actions

Status: implemented

## Problem

The conversation could hide a completed run behind tool chips, so users could not quickly see which files changed, how large each change was, or whether a change should be kept. The previous file-diff chips existed in the visual primitive but the conversation passed an empty diff list, leaving no durable change summary.

## Decision

Each assistant message now renders a changed-files card after its tool activity when successful `edit_file` or `write_file` calls are present. The card groups changes by file, shows per-file additions and deletions, exposes a line-level change dialog, and collapses long file lists to the first three entries.

Workspace write tools attach compact change metadata to their tool result: display path, additions, deletions, preview lines, and an optional undo id. The renderer uses that structured metadata when available and falls back to the tool arguments for older sessions. When a Task completes, the Task Keeper aggregates the same change metadata from its worker session into the Principal Thread task-result message, so the main conversation shows the same card without opening Task details.

Undo is a main-process capability. Before a write or edit is committed, Barn records the prior file bytes (or absence of the file) in a bounded in-memory `WorkspaceUndoStore`. The renderer receives only opaque undo ids and asks the main process to restore them newest-first. Restoring an absent file deletes it; restoring an existing file atomically writes the prior bytes back with the original mode. Each snapshot also records a digest of the applied result, so undo refuses to overwrite a file that changed again after the run.

## Alternatives considered

**Keep the changed-files card hidden and rely on tool chips.** Rejected because a multi-file run is hard to review and users cannot tell which files were touched without expanding every tool call.

**Compute everything in the renderer from tool arguments.** Rejected because it cannot account for overwritten files or reliably undo writes. It remains the fallback for older sessions that predate structured change metadata.

**Persist full before/after file contents in session events for undo.** Rejected because it duplicates potentially large file bodies in the event store and leaves sensitive snapshots at rest longer than necessary. The undo store keeps only recent snapshots in memory and is bounded by count and total bytes.

## Consequences

- Users can review edited files directly in the Task detail and in the main conversation task result, and open a focused diff dialog from either surface.
- Undo works for both edits and newly created files during the current app session.
- Undo is intentionally unavailable after an app restart or once the bounded snapshot cache evicts an entry; the card explains that state instead of silently failing.
- Sessions created before this change still show file summaries from tool arguments, but have no undo ids.
