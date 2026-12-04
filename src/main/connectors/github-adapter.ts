import { z } from 'zod'
import type { ConnectorCapabilityDefinition, ConnectorIdentity } from '../../shared/models'
import type { ConnectorAdapter, ConnectorExecutionContext } from './types'
import { GithubEventSource } from './github-event-source'

const GITHUB_API_BASE = 'https://api.github.com'
const GITHUB_API_VERSION = '2022-11-28'
const REQUEST_TIMEOUT_MS = 20_000

const credentialsSchema = z.object({
  token: z.string().trim().min(1).max(500),
})

const repositoryArgsSchema = z.object({
  owner: z.string().trim().min(1).max(200),
  repo: z.string().trim().min(1).max(200),
})

const paginationFields = {
  page: z.number().int().min(1).max(1_000).default(1),
  perPage: z.number().int().min(1).max(50).optional(),
  limit: z.number().int().min(1).max(50).optional(),
}

const searchRepositoriesArgsSchema = z.object({
  query: z.string().trim().min(1).max(500),
  includeLanguages: z.boolean().default(false),
  ...paginationFields,
})

const listRepositoriesArgsSchema = z.object({
  includeLanguages: z.boolean().default(false),
  ...paginationFields,
})

const getRepositoryArgsSchema = repositoryArgsSchema.extend({
  includeLanguages: z.boolean().default(true),
})

const listIssuesArgsSchema = repositoryArgsSchema.extend({
  state: z.enum(['open', 'closed', 'all']).default('open'),
  sort: z.enum(['created', 'updated', 'comments']).default('created'),
  direction: z.enum(['asc', 'desc']).default('desc'),
  ...paginationFields,
})

const issueArgsSchema = repositoryArgsSchema.extend({
  number: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
})

const listPullRequestsArgsSchema = repositoryArgsSchema.extend({
  state: z.enum(['open', 'closed', 'all']).default('open'),
  sort: z.enum(['created', 'updated', 'popularity', 'long-running']).default('created'),
  direction: z.enum(['asc', 'desc']).default('desc'),
  ...paginationFields,
})

const searchIssuesArgsSchema = z.object({
  query: z.string().trim().min(1).max(500),
  ...paginationFields,
})

const createIssueArgsSchema = repositoryArgsSchema.extend({
  title: z.string().trim().min(1).max(256),
  body: z.string().max(20_000).optional(),
  labels: z.array(z.string().trim().min(1).max(100)).max(20).optional(),
})

const commentArgsSchema = issueArgsSchema.extend({
  body: z.string().trim().min(1).max(20_000),
})

const collaboratorArgsSchema = repositoryArgsSchema.extend({
  username: z.string().trim().min(1).max(100),
})

const addCollaboratorArgsSchema = collaboratorArgsSchema.extend({
  permission: z.enum(['pull', 'triage', 'push', 'maintain', 'admin']).default('push'),
})

const listRepositoryInvitationsArgsSchema = repositoryArgsSchema.extend({
  ...paginationFields,
})

export interface GithubRequest {
  method: 'GET' | 'POST' | 'PUT'
  path: string
  token: string
  body?: unknown
  signal?: AbortSignal
}

export interface GithubTransport {
  request<T = unknown>(input: GithubRequest): Promise<T>
}

export class GithubConnectorAdapter implements ConnectorAdapter {
  readonly kind = 'github'
  readonly events = new GithubEventSource()

  constructor(private readonly transport: GithubTransport = createGithubTransport(fetch, process.env.BARN_GITHUB_API_BASE_URL ?? GITHUB_API_BASE)) {}

  async test(context: ConnectorExecutionContext): Promise<{ message: string }> {
    const identity = await this.identity(context)
    if (identity?.name === undefined) throw new Error('GitHub did not return an authenticated user')
    return { message: `Connected to GitHub as ${identity.name}` }
  }

  async identity(context: ConnectorExecutionContext): Promise<ConnectorIdentity | undefined> {
    const token = credentialsSchema.parse(context.secrets).token
    const user = asRecord(await this.transport.request({
      method: 'GET',
      path: '/user',
      token,
      ...(context.signal === undefined ? {} : { signal: context.signal }),
    }))
    const login = stringValue(user.login, 'GitHub user login')
    return { id: login, name: login, aliases: [login] }
  }

  async call(
    context: ConnectorExecutionContext,
    capability: ConnectorCapabilityDefinition,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    const token = credentialsSchema.parse(context.secrets).token
    const request = (method: GithubRequest['method'], path: string, body?: unknown) => this.transport.request({
      method,
      path,
      token,
      ...(body === undefined ? {} : { body }),
      ...(context.signal === undefined ? {} : { signal: context.signal }),
    })

    switch (capability.id) {
      case 'github.searchRepositories': {
        const input = searchRepositoriesArgsSchema.parse(args)
        const perPage = pageSize(input)
        const result = asRecord(await request(
          'GET',
          `/search/repositories?q=${encodeURIComponent(input.query)}&per_page=${perPage}&page=${input.page}`,
        ))
        const totalCount = numberValue(result.total_count, 'repository count')
        const repositories = await enrichRepositories(
          records(result.items).map(repositorySummary),
          request,
          input.includeLanguages,
        )
        return {
          totalCount,
          page: input.page,
          perPage,
          hasNextPage: input.page * perPage < totalCount,
          repositories,
        }
      }
      case 'github.listRepositories': {
        const input = listRepositoriesArgsSchema.parse(args)
        const perPage = pageSize(input)
        const result = await request(
          'GET',
          `/user/repos?affiliation=owner,collaborator,organization_member&per_page=${perPage}&page=${input.page}&sort=pushed&direction=desc&visibility=all`,
        )
        const repositories = await enrichRepositories(
          records(result).map(repositorySummary),
          request,
          input.includeLanguages,
        )
        return {
          page: input.page,
          perPage,
          hasNextPage: repositories.length === perPage,
          repositories,
        }
      }
      case 'github.getRepository': {
        const input = getRepositoryArgsSchema.parse(args)
        const repository = repositorySummary(asRecord(await request(
          'GET',
          `/repos/${repositoryPath(input)}`,
        )))
        if (!input.includeLanguages) return repository
        const languages = await languagesForRepository(request, input.owner, input.repo)
        return {
          ...repository,
          language: languages[0]?.name ?? repository.language,
          languages,
        }
      }
      case 'github.searchIssues': {
        const input = searchIssuesArgsSchema.parse(args)
        const perPage = pageSize(input)
        const result = asRecord(await request(
          'GET',
          `/search/issues?q=${encodeURIComponent(input.query)}&per_page=${perPage}&page=${input.page}`,
        ))
        const totalCount = numberValue(result.total_count, 'issue count')
        return {
          totalCount,
          page: input.page,
          perPage,
          hasNextPage: input.page * perPage < totalCount,
          items: records(result.items).map(issueSummary),
        }
      }
      case 'github.listIssues': {
        const input = listIssuesArgsSchema.parse(args)
        const perPage = pageSize(input)
        const result = records(await request(
          'GET',
          `/repos/${repositoryPath(input)}/issues?state=${input.state}&sort=${input.sort}&direction=${input.direction}&per_page=${perPage}&page=${input.page}`,
        ))
        return {
          page: input.page,
          perPage,
          hasNextPage: result.length === perPage,
          issues: result
            .filter((issue) => issue.pull_request === undefined)
            .map(issueSummary),
        }
      }
      case 'github.getIssue': {
        const input = issueArgsSchema.parse(args)
        const issue = asRecord(await request('GET', `/repos/${repositoryPath(input)}/issues/${input.number}`))
        return issueDetail(issue)
      }
      case 'github.listPullRequests': {
        const input = listPullRequestsArgsSchema.parse(args)
        const perPage = pageSize(input)
        const result = records(await request(
          'GET',
          `/repos/${repositoryPath(input)}/pulls?state=${input.state}&sort=${input.sort}&direction=${input.direction}&per_page=${perPage}&page=${input.page}`,
        ))
        return {
          page: input.page,
          perPage,
          hasNextPage: result.length === perPage,
          pullRequests: result.map(pullRequestSummary),
        }
      }
      case 'github.getPullRequest': {
        const input = issueArgsSchema.parse(args)
        const pullRequest = asRecord(await request('GET', `/repos/${repositoryPath(input)}/pulls/${input.number}`))
        return pullRequestDetail(pullRequest)
      }
      case 'github.createIssue': {
        const input = createIssueArgsSchema.parse(args)
        const issue = asRecord(await request('POST', `/repos/${repositoryPath(input)}/issues`, {
          title: input.title,
          ...(input.body === undefined ? {} : { body: input.body }),
          ...(input.labels === undefined ? {} : { labels: input.labels }),
        }))
        return issueDetail(issue)
      }
      case 'github.comment': {
        const input = commentArgsSchema.parse(args)
        const comment = asRecord(await request(
          'POST',
          `/repos/${repositoryPath(input)}/issues/${input.number}/comments`,
          { body: input.body },
        ))
        return {
          id: numberValue(comment.id, 'comment id'),
          htmlUrl: stringValue(comment.html_url, 'comment URL'),
          createdAt: stringValue(comment.created_at, 'comment creation time'),
        }
      }
      case 'github.getCollaboratorPermission': {
        const input = collaboratorArgsSchema.parse(args)
        const result = asRecord(await request(
          'GET',
          `${collaboratorPath(input)}/permission`,
        ))
        return collaboratorPermission(result, input.username)
      }
      case 'github.listRepositoryInvitations': {
        const input = listRepositoryInvitationsArgsSchema.parse(args)
        const perPage = pageSize(input)
        const result = records(await request(
          'GET',
          `/repos/${repositoryPath(input)}/invitations?per_page=${perPage}&page=${input.page}`,
        ))
        return {
          page: input.page,
          perPage,
          hasNextPage: result.length === perPage,
          invitations: result.map(repositoryInvitation),
        }
      }
      case 'github.addCollaborator': {
        const input = addCollaboratorArgsSchema.parse(args)
        const body = input.permission === 'push' ? undefined : { permission: input.permission }
        const result = await request('PUT', collaboratorPath(input), body)
        if (result === undefined) {
          return {
            username: input.username,
            permission: input.permission,
            pendingInvitation: false,
            invitation: null,
          }
        }
        return {
          username: input.username,
          permission: input.permission,
          pendingInvitation: true,
          invitation: repositoryInvitation(asRecord(result)),
        }
      }
      default:
        throw new Error(`Unknown GitHub capability: ${capability.id}`)
    }
  }
}

export function createGithubTransport(fetchImpl: typeof fetch = fetch, baseUrl = GITHUB_API_BASE): GithubTransport {
  return {
    async request<T>(input: GithubRequest): Promise<T> {
      if (!input.path.startsWith('/') || input.path.startsWith('//')) {
        throw new Error('GitHub API path must be relative to api.github.com')
      }
      const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      const response = await fetchImpl(`${baseUrl.replace(/\/$/, '')}${input.path}`, {
        method: input.method,
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${input.token}`,
          'X-GitHub-Api-Version': GITHUB_API_VERSION,
          'User-Agent': 'barn-desktop',
          ...(input.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
        signal: input.signal === undefined ? timeout : AbortSignal.any([input.signal, timeout]),
      })
      const text = await response.text()
      const payload: unknown = text.length === 0 ? undefined : parseJson(text)
      if (!response.ok) throw new Error(githubErrorMessage(response, payload))
      return payload as T
    },
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new Error('GitHub API returned an invalid JSON response')
  }
}

function githubErrorMessage(response: Response, payload: unknown): string {
  let message = ''
  if (isRecord(payload) && typeof payload.message === 'string') message = payload.message.trim()
  if (response.status === 401) return 'GitHub rejected the personal access token'
  if (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0') {
    return 'GitHub API rate limit reached; try again later'
  }
  if (response.status === 404) return 'GitHub resource not found or the token cannot access it'
  return `GitHub API returned HTTP ${response.status}${message.length === 0 ? '' : `: ${message}`}`
}

function repositoryPath(input: { owner: string; repo: string }): string {
  return `${encodeURIComponent(input.owner)}/${encodeURIComponent(input.repo)}`
}

function collaboratorPath(input: { owner: string; repo: string; username: string }): string {
  return `/repos/${repositoryPath(input)}/collaborators/${encodeURIComponent(input.username)}`
}

type GithubRequestFn = (method: GithubRequest['method'], path: string, body?: unknown) => Promise<unknown>
type RepositorySummary = ReturnType<typeof repositorySummary>

interface RepositoryLanguage {
  name: string
  bytes: number
  percent: number
}

function pageSize(input: { perPage?: number | undefined; limit?: number | undefined }): number {
  return input.perPage ?? input.limit ?? 20
}

async function enrichRepositories(
  repositories: RepositorySummary[],
  request: GithubRequestFn,
  includeLanguages: boolean,
): Promise<Array<RepositorySummary & { languages?: RepositoryLanguage[] }>> {
  if (!includeLanguages) return repositories
  const enriched: Array<RepositorySummary & { languages?: RepositoryLanguage[] }> = [...repositories]
  let next = 0
  const workers = Array.from({ length: Math.min(4, repositories.length) }, async () => {
    while (next < repositories.length) {
      const index = next++
      const repository = repositories[index]
      if (repository === undefined) return
      const languages = await languagesForRepository(request, repository.owner, repository.name)
      enriched[index] = {
        ...repository,
        language: languages[0]?.name ?? repository.language,
        languages,
      }
    }
  })
  await Promise.all(workers)
  return enriched
}

async function languagesForRepository(
  request: GithubRequestFn,
  owner: string,
  repo: string,
): Promise<RepositoryLanguage[]> {
  const payload = asRecord(await request('GET', `/repos/${repositoryPath({ owner, repo })}/languages`))
  const entries = Object.entries(payload)
    .filter((entry): entry is [string, number] => typeof entry[1] === 'number' && entry[1] > 0)
  const total = entries.reduce((sum, [, bytes]) => sum + bytes, 0)
  return entries
    .map(([name, bytes]) => ({
      name,
      bytes,
      percent: total === 0 ? 0 : Math.round(bytes / total * 1_000) / 10,
    }))
    .toSorted((left, right) => right.bytes - left.bytes)
}

function repositorySummary(value: Record<string, unknown>) {
  const owner = isRecord(value.owner) ? value.owner : {}
  const license = isRecord(value.license) ? value.license : undefined
  return {
    id: numberValue(value.id, 'repository id'),
    fullName: stringValue(value.full_name, 'repository full name'),
    name: stringValue(value.name, 'repository name'),
    owner: stringValue(owner.login, 'repository owner'),
    private: value.private === true,
    visibility: nullableString(value.visibility) ?? (value.private === true ? 'private' : 'public'),
    fork: value.fork === true,
    archived: value.archived === true,
    description: nullableString(value.description) ?? null,
    defaultBranch: stringValue(value.default_branch, 'default branch'),
    language: nullableString(value.language) ?? null,
    stars: numberValue(value.stargazers_count, 'repository star count'),
    watchers: numberValue(value.watchers_count, 'repository watcher count'),
    forks: numberValue(value.forks_count, 'repository fork count'),
    openIssues: numberValue(value.open_issues_count, 'repository open issue count'),
    topics: stringArray(value.topics),
    license: license === undefined
      ? null
      : nullableString(license.spdx_id) ?? nullableString(license.name) ?? null,
    htmlUrl: stringValue(value.html_url, 'repository URL'),
    createdAt: nullableString(value.created_at) ?? null,
    updatedAt: nullableString(value.updated_at) ?? null,
    pushedAt: nullableString(value.pushed_at) ?? null,
  }
}

function issueSummary(value: Record<string, unknown>) {
  return {
    id: numberValue(value.id, 'issue id'),
    number: numberValue(value.number, 'issue number'),
    title: stringValue(value.title, 'issue title'),
    state: stringValue(value.state, 'issue state'),
    isPullRequest: value.pull_request !== undefined,
    author: userLogin(value.user),
    labels: records(value.labels).flatMap((label): string[] => (
      typeof label.name === 'string' ? [label.name] : []
    )),
    comments: numberValue(value.comments, 'comment count'),
    htmlUrl: stringValue(value.html_url, 'issue URL'),
    createdAt: stringValue(value.created_at, 'creation time'),
    updatedAt: stringValue(value.updated_at, 'update time'),
    body: boundedSummaryBody(value.body),
  }
}

function issueDetail(value: Record<string, unknown>) {
  return {
    ...issueSummary(value),
    body: boundedText(value.body),
  }
}

function pullRequestSummary(value: Record<string, unknown>) {
  const head = isRecord(value.head) ? value.head : {}
  const base = isRecord(value.base) ? value.base : {}
  return {
    id: numberValue(value.id, 'pull request id'),
    number: numberValue(value.number, 'pull request number'),
    title: stringValue(value.title, 'pull request title'),
    state: stringValue(value.state, 'pull request state'),
    draft: value.draft === true,
    author: userLogin(value.user),
    head: stringValue(head.ref, 'pull request head branch'),
    base: stringValue(base.ref, 'pull request base branch'),
    htmlUrl: stringValue(value.html_url, 'pull request URL'),
    createdAt: stringValue(value.created_at, 'creation time'),
    updatedAt: stringValue(value.updated_at, 'update time'),
    body: boundedSummaryBody(value.body),
  }
}

function pullRequestDetail(value: Record<string, unknown>) {
  return {
    ...pullRequestSummary(value),
    body: boundedText(value.body),
    mergeableState: nullableString(value.mergeable_state),
    commits: optionalNumber(value.commits),
    additions: optionalNumber(value.additions),
    deletions: optionalNumber(value.deletions),
    changedFiles: optionalNumber(value.changed_files),
  }
}

function collaboratorPermission(value: Record<string, unknown>, fallbackUsername: string) {
  return {
    username: userLogin(value.user) ?? fallbackUsername,
    permission: stringValue(value.permission, 'collaborator permission'),
    roleName: nullableString(value.role_name) ?? null,
  }
}

function repositoryInvitation(value: Record<string, unknown>) {
  return {
    id: numberValue(value.id, 'repository invitation id'),
    invitee: userLogin(value.invitee) ?? null,
    inviter: userLogin(value.inviter) ?? null,
    permission: nullableString(value.permissions) ?? null,
    htmlUrl: nullableString(value.html_url) ?? null,
    createdAt: nullableString(value.created_at) ?? null,
  }
}

function userLogin(value: unknown): string | undefined {
  return isRecord(value) && typeof value.login === 'string' ? value.login : undefined
}

function boundedText(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0) return undefined
  return value.length <= 20_000 ? value : `${value.slice(0, 20_000)}\n…`
}

function boundedSummaryBody(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0) return undefined
  return value.length <= 4_000 ? value : `${value.slice(0, 4_000)}\n…`
}

function nullableString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []
}

function stringValue(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new Error(`GitHub response is missing ${label}`)
  return value
}

function numberValue(value: unknown, label: string): number {
  if (typeof value !== 'number') throw new Error(`GitHub response is missing ${label}`)
  return value
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : []
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error('GitHub API returned an invalid response')
  return value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
