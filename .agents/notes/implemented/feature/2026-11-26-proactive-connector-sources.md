# Agent Note: Connected app watches are automatic for GitHub and conversational for DingTalk

Status: implemented

## Problem

Barn could call GitHub and DingTalk on demand, but a connector could not watch a scoped source over time. An explicit event-source settings page also forced users to translate “watch this repository or group for this purpose” into connector IDs, targets, event kinds, polling intervals, and automation modes. That is implementation language, not the user's intent.

The product needs two different defaults:

- GitHub should begin observing the connected user's repositories, pull requests, and issues after the account is connected;
- DingTalk must stay quiet by default because conversation observation is more sensitive;
- a person should start a DingTalk or narrower GitHub watch by asking the Router in ordinary language, including whether Barn should analyze the match or prepare a reply.

## Decision

`ConnectorSourceStore` remains the durable internal source/event pool. Source configuration, cursor state, errors, and event summaries are authenticated-encrypted. Events are unique by `(source_id, event_key)` and keep a matter key, URL, occurrence time, and linked Task id. There is no user-facing connector event-source configuration page.

On each connector source pass, `ConnectorSourceService` ensures one `github-default` watch for every ready GitHub connector. That watch has `bound-user` scope, observes the most recently updated open issues and pull requests across up to 20 owned, collaborator, or organization-member repositories returned for the connected account, and runs in `active` mode. It records a baseline on first read. It needs no settings flow and follows new repositories on later reads.

DingTalk has no default watch. The Router exposes three validated tools:

- `watch_create`: provider, optional connector, natural-language target, actors, keywords, purpose (`analysis` or `reply`), and the user's instruction;
- `watch_list`: active watches in user terms;
- `watch_cancel`: stop by id, name, or DingTalk target label.

Every watch stores a provider-independent `ConnectorTriggerPolicy`. Actors are a hard scope. `keywords`, `mentionMe`, and an optional semantic query are OR signals after that scope. Connectors normalize their items into one event shape carrying title, bounded text, actor, structured mentions, `mentionsMe`, occurrence time, URL, and a stable event key. The collector first records a baseline without creating work; later unseen events are evaluated before task creation, so a classifier failure does not advance the cursor or lose messages.

Keyword and mention matches are deterministic and do not call a model. An optional semantic trigger sends only the remaining ambiguous events to a bounded batch classifier that returns `matches`, `confidence`, and a short category. The classifier treats event content as untrusted evidence and cannot execute tools. The same trigger policy and classifier are used for every connector event source rather than provider-specific relevance logic.

A Router-created watch is active: a matching item becomes a queued Task. Analysis watches ask the Worker for a recommendation or next step. Reply watches ask the Worker to prepare the reply through the approval-backed external-write path, except when the connection explicitly allows direct send; the collector itself remains read-only and never sends as the user.

For GitHub, Router targets accept `owner/repository` or a GitHub URL and optional author logins. “My repositories” resolves to the default bound-user watch. For DingTalk, an explicit `openConversationId` or `user:<id>` is used directly; otherwise `dingtalk.chatList` resolves an exact or unique group name, followed by `dingtalk.chatSearch` and `dingtalk.contactSearch` for messages or people. Ambiguous or unresolved targets produce a clarification request rather than an invented identifier. A conversation watch reads group messages only; it never mixes in the user's personal todo list.

The existing automation settings remain the fallback mode for sources without a per-watch mode. First collection is always a baseline. DingTalk reads the latest page toward older messages for that baseline, then advances with a newer-than cursor; later versions use the existing event deduplication, matter grouping, Task creation, TaskRun, guard, approval, Action outbox, Needs You, and result delivery paths.

A connector's previous call error is health, not configuration. Source passes retry an `error` connector on the source's normal cadence instead of stopping every watch until a person tests it by hand; only disabled or needs-setup connectors are skipped. A first pass records the newest bounded sample for display but sets the cursor from the whole read, so a read larger than one batch cannot turn baseline events into work on the next pass. Later GitHub passes use an updated-at cursor and process a bounded backlog oldest-first; DingTalk's message cursor ignores todo activity. Network or power resume kicks connector polling with the other local sources.

A restart or a source idle gap longer than thirty minutes (or twice its poll interval) is a catch-up boundary: missed events are recorded for durable history and deduplication, the cursor advances through them, but they do not create routine work. Only events after the boundary create new routine Tasks, and routine Tasks queued by a previous process are discarded instead of replayed one by one. Raw UTC evidence timestamps are rendered in the host's local timezone; DingTalk wall-clock values are parsed as Asia/Shanghai and cursors are sent back to `dws` in its documented `yyyy-MM-dd HH:mm:ss` form.

Due sources run with a small fixed concurrency (two by default). A slow provider therefore does not serialize every other watch, while provider request volume remains bounded.

Collection is connector-owned. Each adapter may expose a `ConnectorEventSource` with `collect` and `cursorFor`; the source service owns only the provider-independent baseline, cursor persistence, dedupe, trigger matching, Task creation, and attention policy. GitHub and DingTalk implement that interface in their own modules, so a new polling connector registers a source on its adapter instead of editing a provider switch in `ConnectorSourceService`.

The connector detail page tells people that a semantic watch sends that connector's text to their configured model. Deterministic keyword and mention matching do not.

An active analysis watch creates a Task with `presentation: routine`. Its Worker run is still durable and guard-protected, but its result is projected into the encrypted `routine_notifications` store instead of the Principal Thread or Router request list. The routine prompt asks the Worker to return hidden card metadata containing a concise next-action title and a self-contained follow-up prompt. The Task keeps the matched source summary as its visible quote. A routine card shows the action, then quotes that original message, then names the source. Choosing the card stages the executable prompt in the composer and focuses it; it does not send anything or open the hidden Task. Acknowledging the notification is durable and removes it from the feed. Observe-mode suggestions and reply watches remain ordinary Tasks because they need a person to review or approve an external action. Routine projections are also excluded from Task-center events and operating-system Task notifications. The observe-mode pending limit and suggestion cooldown do not suppress active watch events; every bounded poll batch still becomes routine work.

## Alternatives considered

**Keep the event-source settings page.** Rejected because it exposes transport details and duplicates intent already present in the conversation. Router tools are a smaller, goal-level surface.

**Watch every DingTalk conversation by default.** Rejected because DingTalk content is private and noisy. A person must explicitly name the conversation or person and the matching purpose.

**Create one giant GitHub bound-user source with unbounded repositories.** Rejected. Discovery is capped at 20 repositories per pass so a large account cannot create an unbounded burst of API calls and Tasks.

**Create a Task just to configure a watch.** Rejected. Watch configuration is a small bounded host mutation; the watch itself creates future Tasks only when a matching event arrives.

**Auto-send replies from a reply watch.** Rejected. A reply watch prepares the response, but the existing approval/outbox boundary remains authoritative for external writes.

**Run all Router-created watches in observe mode.** Rejected because the user explicitly asked Barn to analyze or reply. The resulting Task is queued, while any external side effect still waits for approval.

**Project silent watch results into the Router list.** Rejected because the person asked for a standing observation, not a new front-door request per matched message. Routine cards preserve the result while keeping the conversation and Task center quiet.

**Treat every watch result as a routine.** Rejected because observe-mode suggestions need promotion and reply watches need approval. Both remain visible Tasks.

**Keep literal keyword filters inside each connector collector.** Rejected because “code-related” spans changing vocabulary and every connector would otherwise duplicate mention and semantic logic. Keyword matching remains as a low-cost deterministic fast path.

**Ask the Worker to decide whether every message was relevant after creating a Task.** Rejected because it creates background work and noise for unrelated chatter. The semantic gate runs before Task creation and batches ambiguous events.

## Consequences

- GitHub observation starts automatically with a connected account and needs no UI.
- DingTalk remains silent until the user asks the Router to watch a specific target.
- Active analysis results appear as routine notifications without adding noise to the Router thread, Task center, or Needs You count.
- Routine cards follow the Comma shape: an action objective, the original source quote, and a prompt that is staged in the composer for explicit review before sending.
- Natural-language watchers preserve the user's instruction, target label, keywords, purpose, and per-watch mode.
- Watchers can combine actor scope, literal keywords, @-me detection, and model-evaluated semantic relevance with OR semantics.
- Semantic classification is provider-independent and is skipped when a deterministic keyword or mention rule already matches.
- A semantic-classification failure leaves the source cursor unchanged so the next poll retries the same messages.
- Source creation and watch management are auditable in the same encrypted source/event store.
- Users can list or cancel watches conversationally without seeing connector implementation details.
- A first read establishes a baseline; only later changes create suggestions or queued work.
- Reopening the app restores existing routine history and resumes with new events rather than replaying stale queued analyses.
- A transient connector failure retries automatically; it does not permanently disable the connector's watches.
- Large reads do not replay their baseline or starve later repositories and messages: the own cursor is separate from the bounded display sample and is advanced by the processed batch.
- New polling connectors implement `ConnectorEventSource` on their adapter; the source service has no provider-specific collection branch.
- Semantic watch relevance is model-backed and disclosed on the GitHub and DingTalk connector pages.
- The collector is polling and read-only. Webhook/stream ingestion and model-based semantic drift auditing remain future work.

Real-environment validation against the configured GitHub and DingTalk accounts passed connector tests and exercised both event sources through temporary baseline sources: GitHub produced issue and pull-request events; DingTalk produced message events; neither source reported an error, and the temporary sources were removed.

Related: [Proactive automation defaults to observe mode with attention budgets](2026-11-14-proactive-observe-mode.md), [Local file and schedule events become proposed Tasks](2026-11-14-local-event-sources.md), [Durable Task runs use an outer guard for silent work](../architecture/2026-11-26-task-run-guard.md).
