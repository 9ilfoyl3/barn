# Agent Note: Routine cards resume from history instead of replaying old work

Status: implemented

## Problem

Connector-backed routine work could behave badly after the desktop app was quit and reopened:

- Queued `routine` Tasks from the previous process resumed on startup. Each completion appended a new routine card, so a person reopening the app watched hours-old DingTalk/GitHub observations stream in one by one.
- A source's persisted cursor could be hours behind the restart. The first poll then turned every missed event into a separate Task, which compounded the old-card stream.
- DingTalk evidence showed raw UTC ISO timestamps, which made 10 AM Shanghai messages look like 2 AM/2 PM depending on how the reader interpreted the offset. DingTalk also emits and consumes Shanghai wall-clock strings without an offset.

The desired behavior is a snapshot: load the durable routine history that is already available, then append only genuinely new work.

## Decision

- `ConnectorSourceService` marks a source as catching up when its persisted `lastCheckedAt` is older than the restart gap (the larger of thirty minutes and twice its poll interval). Events before that boundary are still recorded in the durable source-event pool for audit and deduplication, but they do not create Tasks. The boundary clears once the provider cursor passes it.
- `TaskKeeper.start()` can be configured with `resumeQueuedRoutineTasks: false`. The production host uses this setting: queued/running routine Tasks from a previous process are cancelled as stale background work. User Tasks retain their normal durable resume behavior.
- Connector summaries render timestamps in the host's local timezone instead of raw ISO strings. DingTalk wall-clock values are parsed as Asia/Shanghai, and cursors are sent back to `dws` as `yyyy-MM-dd HH:mm:ss` in that same zone.
- Routine cards also normalize raw ISO timestamps at render time so history recorded before this change displays correctly; the durable encrypted quote is not rewritten.
- The renderer subscribes to routine events before loading the durable snapshot, then merges the two by id. A card created while the snapshot is loading is not lost or duplicated.
- The routine feed is keyset-paginated at 20 cards per page. The header count comes from the total number of open routine notifications, and scrolling near the bottom loads the next older page instead of rendering every card up front.

## Alternatives considered

**Resume every queued routine Task and let results stream in.** Rejected: this is exactly the one-by-one replay of hours-old observations that made reopening the app noisy.

**Backfill every missed connector event as a separate Task.** Rejected: a bot-heavy conversation can produce dozens of events during a short quit, and the analyses are stale by the time the person sees them. Recording the events as history preserves auditability without flooding the routine feed.

**Discard user Tasks too.** Rejected: user-requested work and reminders should remain durable across restarts; only time-sensitive routine observations are superseded.

**Send ISO timestamps back to `dws`.** Rejected: the CLI documents Shanghai wall-clock time. Formatting the cursor explicitly avoids host-timezone ambiguity.

## Consequences

- Routine observations that occurred entirely while the app was not running are no longer backfilled as individual analyses. They remain visible in the durable event history, and the next event after restart produces fresh work. This avoids replaying stale analyses that no longer describe the current state.
- User-created and reminder Tasks are unaffected; they still resume across restarts.
- A quick restart inside the catch-up window keeps normal polling behavior.

## Verification

- `tests/sources/connector-source-service.test.ts` covers recording missed events after restart without creating routine work, then creating work for events after the restart boundary.
- `tests/tasks/task-keeper.test.ts` covers skipping routine Tasks left by a previous process.
- `tests/connectors/event-source-utils.test.ts` covers Shanghai parsing, local display, and the DingTalk CLI cursor format.
- `tests/renderer/routine-format.test.ts` covers formatting raw timestamps already stored in routine history.
- `tests/tasks/routine-store.test.ts` covers keyset pagination, total counts, and non-overlapping pages.
