# Agent Note: GitHub uses a local token connector

Status: implemented

## Problem

Barn needed a GitHub connector that lets the Agent work with repositories, issues, and pull requests without introducing a hosted OAuth control plane into a local-first desktop product. The connector also needed a real execution path rather than a catalog-only placeholder.

## Decision

GitHub is a built-in connector backed by the GitHub REST API at `https://api.github.com`. A connection stores a fine-grained personal access token in the operating-system credential store; the token is never exposed to the model or returned by list APIs.

The repository capability set is intentionally bounded: search repositories, list repositories visible to the connected account including private and fork repositories, read one repository with its language breakdown, search issues and pull requests, list and read repository issues, list and read pull requests, create an issue, comment on an issue or pull request, read a collaborator's effective permission, list pending repository invitations, and invite a collaborator with an explicit role. Repository search and list operations accept `page` and `perPage`; `includeLanguages` adds exact per-repository language byte/percentage breakdowns. Reads use the existing external-read policy. Issue creation, comments, and collaborator invitations use the existing external-write approval queue.

Connector capabilities can provide generic approval presentation metadata (`approval.title`, `approval.summary`, and a bounded `approval.detailsTemplate`). `ConnectorService` renders that metadata before enqueueing any external-write `connector.effect`, so GitHub collaborator access and future connector authorization operations use the same durable Action and beUI Approval Card path. A capability can still explicitly opt into direct execution only when the product supports that narrower mode; GitHub collaborator changes never do.

The Plugins page shows GitHub in the integrations category with its official brand mark. Its configuration form explains the token requirement and links to GitHub's fine-grained token creation page. The adapter uses GitHub API version `2022-11-28`, validates response shapes, normalizes results to bounded summaries, and maps authentication, access, rate-limit, and HTTP failures to safe messages. Repository summaries include visibility, fork/archive state, language, stars, watchers, forks, open issues, topics, license, and timestamps. Fork language gaps are filled from `/repos/{owner}/{repo}/languages` when language enrichment is requested.

## Alternatives considered

**Hosted OAuth through Comma or another control plane.** Rejected because Barn's core experience must remain local-first and must not require a hosted account service to connect a personal GitHub account.

**Embed a GitHub OAuth client secret in the desktop app.** Rejected because a distributed client secret is not secret and would create an unsafe authorization model.

**Use GitHub's remote MCP server.** Deferred because it adds a second authorization/session mechanism before the local connector surface is proven. The REST adapter gives a smaller, auditable first slice.

**Expose only repository search.** Rejected because issue and pull-request reads are the common office workflow and the existing connector approval system already supports safe external writes.

**Expose a generic GitHub REST passthrough.** Rejected because arbitrary method/path access would bypass capability-specific validation, risk classification, and approval presentation. Collaborator management is modeled as explicit read and external-write capabilities instead.

## Consequences

- Users create a fine-grained token with repository metadata, issues, and pull-request access.
- Repository collaborator changes additionally require the fine-grained token's Administration write permission.
- The Agent can discover and use GitHub through the generic `connector_list` and `connector_call` tools.
- Issue creation, comments, and collaborator invitations cannot execute without user approval.
- A collaborator invitation may remain pending until the invited person accepts it; permission reads and invitation listing provide the verification path.
- GitHub Enterprise endpoints, OAuth device flow, code search, and repository file editing remain future work.
