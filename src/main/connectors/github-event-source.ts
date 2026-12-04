import type { ConnectorIdentity, ConnectorInstance, ConnectorSourceConfig } from '../../shared/models'
import type { CollectedConnectorEvent, ConnectorEventSource, ConnectorEventSourceContext } from './event-source'
import {
  displayTime,
  integer,
  mentionsInText,
  recordsFrom,
  strings,
  text,
  timeText,
  truncate,
  watchTaskPrompt,
  latestOccurredAt,
} from './event-source-utils'

interface GithubItem {
  number: number
  title: string
  state: string
  author?: string
  labels: string[]
  comments?: number
  body?: string
  htmlUrl: string
  createdAt: string
  updatedAt: string
}

type GithubSourceConfig = Extract<ConnectorSourceConfig, { kind: 'github' }>

export class GithubEventSource implements ConnectorEventSource {
  readonly kind = 'github' as const

  async collect({ source, connector, cursor, read, identity }: ConnectorEventSourceContext): Promise<CollectedConnectorEvent[]> {
    const config = source.config
    if (config.kind !== 'github') throw new Error('GitHub event source received a non-GitHub source')
    const repositories = config.scope === 'bound-user'
      ? await boundUserRepositories(read)
      : [{ owner: config.owner!, repo: config.repo! }]
    const events: CollectedConnectorEvent[] = []
    const identityValue = config.trigger?.mentionMe === true ? await identity() : undefined
    for (const repository of repositories.slice(0, 20)) {
      const repoConfig = { ...config, owner: repository.owner, repo: repository.repo }
      if (config.events.includes('issues')) {
        const value = await read('github.listIssues', {
          owner: repository.owner,
          repo: repository.repo,
          state: 'open',
          sort: 'updated',
          direction: 'desc',
          perPage: 50,
        })
        for (const item of recordsFrom(value, ['issues'])) {
          const issue = githubItem(item)
          if (issue === undefined) continue
          events.push(githubEvent(connector, repoConfig, issue, false, identityValue))
        }
      }
      if (config.events.includes('pullRequests')) {
        const value = await read('github.listPullRequests', {
          owner: repository.owner,
          repo: repository.repo,
          state: 'open',
          sort: 'updated',
          direction: 'desc',
          perPage: 50,
        })
        for (const item of recordsFrom(value, ['pullRequests'])) {
          const pull = githubItem(item)
          if (pull === undefined) continue
          events.push(githubEvent(connector, repoConfig, pull, true, identityValue))
        }
      }
    }
    return events.filter((event) => atOrAfterCursor(event.occurredAt, cursor))
  }

  cursorFor(events: readonly CollectedConnectorEvent[], previous: string | undefined): string | undefined {
    return latestOccurredAt(events) ?? previous
  }
}

export function parseGithubRepository(value: string): { owner: string; repo: string } | undefined {
  const url = value.match(/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:[#/?]|$)/iu)
  const shorthand = value.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/u)
  const match = url ?? shorthand
  if (match === null) return undefined
  return { owner: match[1]!, repo: match[2]!.replace(/\.git$/u, '') }
}

async function boundUserRepositories(
  read: ConnectorEventSourceContext['read'],
): Promise<Array<{ owner: string; repo: string }>> {
  const value = await read('github.listRepositories', {
    perPage: 50,
    includeLanguages: false,
  })
  return recordsFrom(value, ['repositories']).flatMap((item) => {
    const fullName = text(item.fullName ?? item.full_name)
    if (fullName !== undefined) {
      const parsed = parseGithubRepository(fullName)
      if (parsed !== undefined) return [parsed]
    }
    const owner = text(item.owner)
    const repo = text(item.name)
    return owner === undefined || repo === undefined ? [] : [{ owner, repo }]
  })
}

function githubItem(value: Record<string, unknown>): GithubItem | undefined {
  const number = integer(value.number)
  const title = text(value.title)
  const htmlUrl = text(value.htmlUrl ?? value.html_url)
  const author = text(value.author)
  const comments = integer(value.comments)
  if (number === undefined || title === undefined || htmlUrl === undefined) return undefined
  return {
    number,
    title,
    state: text(value.state) ?? 'open',
    ...(author === undefined ? {} : { author }),
    labels: strings(value.labels),
    ...(comments === undefined ? {} : { comments }),
    ...(text(value.body) === undefined ? {} : { body: text(value.body)! }),
    htmlUrl,
    createdAt: timeText(value.createdAt ?? value.created_at) ?? new Date().toISOString(),
    updatedAt: timeText(value.updatedAt ?? value.updated_at) ?? new Date().toISOString(),
  }
}

function githubEvent(
  connector: ConnectorInstance,
  config: GithubSourceConfig,
  item: GithubItem,
  pullRequest: boolean,
  identity: ConnectorIdentity | undefined,
): CollectedConnectorEvent {
  const label = pullRequest ? 'pull request' : 'issue'
  const repository = `${config.owner}/${config.repo}`
  const eventKind = pullRequest ? 'github_pull_request' : 'github_issue'
  const matterKey = `github:${repository}:${pullRequest ? 'pull' : 'issue'}:${item.number}`
  const eventText = [item.title, item.body].filter((value): value is string => value !== undefined).join('\n\n')
  const mentionInfo = mentionsInText(eventText, identity)
  const summary = [
    `${repository} · ${label} #${item.number}`,
    `State: ${item.state}`,
    `Author: ${item.author ?? 'unknown'}`,
    mentionInfo.mentionsMe ? 'Mentions: you' : undefined,
    item.labels.length === 0 ? undefined : `Labels: ${item.labels.join(', ')}`,
    item.comments === undefined ? undefined : `Comments: ${item.comments}`,
    `Updated: ${displayTime(item.updatedAt)}`,
  ].filter((line): line is string => line !== undefined).join('\n')
  return {
    provider: 'github',
    text: eventText,
    ...(item.author === undefined ? {} : { actor: item.author }),
    mentions: mentionInfo.mentions,
    mentionsMe: mentionInfo.mentionsMe,
    eventKey: `${repository}:${eventKind}:${item.number}:${item.updatedAt}:${item.state}`,
    matterKey,
    kind: eventKind,
    title: `${repository} ${label} #${item.number}: ${item.title}`,
    summary,
    url: item.htmlUrl,
    occurredAt: item.updatedAt || item.createdAt || new Date().toISOString(),
    taskTitle: `Review GitHub ${repository} ${label} #${item.number}: ${truncate(item.title, 120)}`,
    taskPrompt: watchTaskPrompt(connector.name, summary, config, item.htmlUrl),
  }
}

function atOrAfterCursor(occurredAt: string, cursor: string | undefined): boolean {
  if (cursor === undefined) return true
  const cursorTime = Date.parse(cursor)
  const eventTime = Date.parse(occurredAt)
  return !Number.isFinite(cursorTime) || !Number.isFinite(eventTime) || eventTime >= cursorTime
}
