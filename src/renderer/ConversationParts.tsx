import { Children, isValidElement, useEffect, useState, type ComponentProps, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Streamdown, type Components, type ExtraProps } from 'streamdown'
import CodeBlock from '@/components/beautiful-ui/original/primitives/CodeBlock'
import { ChangedFilesCard } from './ChangedFilesCard'
import { changedFilesFromTools } from './changed-files'
import ToolChips, { type ToolStep } from '@/components/beautiful-ui/original/primitives/ToolChips'
import { ThinkingIndicator, type ThinkingState } from '@/components/agents-ui/agent-thinking-indicator'
import {
  groupConversationParts,
  type ChatMessage,
  type ConversationDisplayPart,
  type ConversationPart,
  type ToolCallView,
} from './conversation'

const STREAMDOWN_COMPONENTS: Components = {
  pre: MarkdownCodeBlock,
  table: ({ children }) => (
    <div className="markdown-table-wrap">
      <table>{children}</table>
    </div>
  ),
}

function MarkdownCodeBlock({ children }: ComponentProps<'pre'> & ExtraProps) {
  const { t } = useTranslation()
  const codeElement = Children.toArray(children).find(isValidElement) as
    | ReactElement<{ className?: string; children?: ReactNode }>
    | undefined
  const className = codeElement?.props.className ?? ''
  const language = /(?:^|\s)language-([\w+-]+)/.exec(className)?.[1]
  const code = reactNodeText(children).replace(/\n$/u, '')
  const lines = code.split('\n')

  return (
    <CodeBlock
      className="assistant-markdown-code-block"
      code={code}
      filename={codeLanguageLabel(language, t('conversation.plainText'))}
      labels={{
        copy: t('conversation.copyCode'),
        copied: t('conversation.copiedCode'),
      }}
      lines={lines}
    />
  )
}

function reactNodeText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(reactNodeText).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) return reactNodeText(node.props.children)
  return ''
}

function codeLanguageLabel(language: string | undefined, plainText: string): string {
  if (language === undefined || ['text', 'txt', 'plain', 'plaintext'].includes(language.toLowerCase())) {
    return plainText
  }
  const labels: Record<string, string> = {
    bash: 'Bash',
    sh: 'Shell',
    shell: 'Shell',
    zsh: 'Zsh',
    js: 'JavaScript',
    javascript: 'JavaScript',
    jsx: 'JSX',
    ts: 'TypeScript',
    typescript: 'TypeScript',
    tsx: 'TSX',
    py: 'Python',
    python: 'Python',
    json: 'JSON',
    yaml: 'YAML',
    yml: 'YAML',
    toml: 'TOML',
    md: 'Markdown',
    markdown: 'Markdown',
    html: 'HTML',
    css: 'CSS',
    scss: 'SCSS',
    sql: 'SQL',
    diff: 'Diff',
    rs: 'Rust',
    rust: 'Rust',
    go: 'Go',
    java: 'Java',
    cs: 'C#',
    csharp: 'C#',
    cpp: 'C++',
    c: 'C',
    rb: 'Ruby',
    ruby: 'Ruby',
    php: 'PHP',
    swift: 'Swift',
    kt: 'Kotlin',
    kotlin: 'Kotlin',
    ps1: 'PowerShell',
    powershell: 'PowerShell',
  }
  return labels[language.toLowerCase()] ?? language.toUpperCase()
}

function ToolGroup({ tools }: { tools: ToolCallView[] }) {
  const { t } = useTranslation()
  const running = tools.find((tool) => tool.status === 'running')
  const [expanded, setExpanded] = useState(running !== undefined)
  const steps = tools.map((tool) => toolChipStep(tool))

  useEffect(() => {
    if (running !== undefined) setExpanded(true)
  }, [running])

  return (
    <ToolChips
      className="barn-tool-chips tool-group"
      diffLines={{}}
      diffs={[]}
      expanded={expanded}
      labels={{ header: toolGroupLabel(tools, t) }}
      onOpenChange={setExpanded}
      steps={steps}
      visibleStepCount={tools.length}
    />
  )
}

function toolGroupLabel(tools: ToolCallView[], t: ReturnType<typeof useTranslation>['t']): string {
  const translate = t as (key: string, options?: Record<string, unknown>) => string
  const running = tools.find((tool) => tool.status === 'running')
  if (running !== undefined) {
    const command = toolCommand(running)
    return command === undefined
      ? translate('tools.running', { label: toolActionLabel(running.name, t) })
      : translate('tools.runningCommand', { command: truncate(command, 72) })
  }
  if (tools.length === 1) return toolActionLabel(tools[0]?.name ?? '', t)
  if (tools.every((tool) => tool.name === 'shell')) return translate('tools.ranCommands', { count: tools.length })
  if (tools.every((tool) => tool.name === 'read_file')) return translate('tools.readFiles', { count: tools.length })
  const labels = [...new Set(tools.map((tool) => toolActionLabel(tool.name, t)))]
  return labels.join(' · ')
}

function toolChipStep(tool: ToolCallView): ToolStep {
  const action = tool.name === 'shell'
    ? 'run'
    : tool.name === 'write_file' || tool.name === 'edit_file'
      ? 'edit'
      : 'read'
  const argumentsText = toolArgumentsText(tool)
  const output = tool.output?.slice(0, 8_000) ?? ''
  const detail = [argumentsText, output]
    .filter((value) => value.length > 0)
    .map((text) => ({ text }))

  return {
    id: tool.id,
    icon: action === 'run' ? 'run' : action === 'edit' ? 'write' : 'read',
    label: toolDisplayName(tool.name),
    chip: toolThinkingTarget(tool),
    mono: true,
    detailMono: true,
    detail,
    status: tool.status === 'running' ? 'running' : tool.status === 'error' ? 'error' : 'complete',
  }
}

function toolThinkingTarget(tool: ToolCallView): string {
  const parsed = toolArgumentsRecord(tool)
  for (const key of ['command', 'url', 'path', 'file_path', 'directory', 'folder', 'pattern', 'query', 'cwd']) {
    const value = parsed?.[key]
    if (typeof value === 'string' && value.trim().length > 0) return truncate(value.trim(), 72)
  }
  return toolDisplayName(tool.name)
}

function toolActionLabel(name: string, t: ReturnType<typeof useTranslation>['t']): string {
  const translate = t as (key: string) => string
  switch (name) {
    case 'shell': return translate('tools.shell')
    case 'read_file': return translate('tools.readFile')
    case 'write_file': return translate('tools.writeFile')
    case 'edit_file': return translate('tools.editFile')
    case 'list_dir': return translate('tools.listDir')
    case 'search_files': return translate('tools.searchFiles')
    case 'find_files': return translate('tools.findFiles')
    case 'view_image': return translate('tools.viewImage')
    case 'memory_search': return translate('tools.memorySearch')
    case 'memory_save': return translate('tools.memorySave')
    case 'memory_forget': return translate('tools.memoryForget')
    case 'connector_list': return translate('tools.connectorList')
    case 'connector_call': return translate('tools.connectorCall')
    case 'session_history': return translate('tools.sessionHistory')
    case 'browser_open': return translate('tools.browserOpen')
    case 'browser_observe': return translate('tools.browserObserve')
    case 'browser_act': return translate('tools.browserAct')
    case 'browser_read': return translate('tools.browserRead')
    case 'browser_tab': return translate('tools.browserTab')
    case 'browser_upload': return translate('tools.browserUpload')
    case 'browser_screenshot': return translate('tools.browserScreenshot')
    default: return (t as (key: string, options?: Record<string, unknown>) => string)('tools.ranTool', { name })
  }
}

function toolDisplayName(name: string): string {
  return name.split('_').map((part) => part.length === 0 ? part : `${part[0]?.toUpperCase()}${part.slice(1)}`).join(' ')
}

function toolCommand(tool: ToolCallView): string | undefined {
  const parsed = toolArgumentsRecord(tool)
  return typeof parsed?.command === 'string' && parsed.command.trim().length > 0
    ? parsed.command.trim()
    : undefined
}

function toolArgumentsText(tool: ToolCallView): string {
  const command = toolCommand(tool)
  if (command !== undefined) return `$ ${command}`
  const parsed = toolArgumentsRecord(tool)
  if (parsed === undefined) return tool.arguments
  return JSON.stringify(parsed, null, 2)
}

function toolArgumentsRecord(tool: ToolCallView): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(tool.arguments)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : undefined
  } catch {
    return undefined
  }
}

function truncate(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength - 1)}…`
}

type ThinkingConversationPart = Extract<ConversationPart, { type: 'thinking' }>

export interface PendingThinkingProps {
  label?: string
  detail?: string
  state?: ThinkingState
}

export function PendingThinking({ label, detail, state = 'composing' }: PendingThinkingProps) {
  const { t } = useTranslation()
  return (
    <ThinkingIndicator
      className="barn-thinking-indicator"
      state={state}
      size={20}
      label={label ?? t('conversation.thinkingNow')}
      {...(detail === undefined ? {} : { detail })}
    />
  )
}

function ThinkingBlock({ part }: { part: ThinkingConversationPart }) {
  const { t } = useTranslation()
  const streaming = part.streaming === true
  const [expanded, setExpanded] = useState(streaming)
  const [rowOpen, setRowOpen] = useState(streaming)

  useEffect(() => {
    setExpanded(streaming)
    setRowOpen(streaming)
  }, [streaming])

  const reasoning = part.text.trim()
  const steps: ToolStep[] = [{
    id: 'reasoning',
    icon: 'think',
    label: t('conversation.thoughtProcess'),
    chip: reasoning.length === 0 ? t('conversation.working') : truncate(reasoning.replaceAll(/\s+/g, ' '), 96),
    mono: false,
    detailMono: false,
    detail: reasoning.length === 0 ? [] : [{ text: part.text }],
    status: streaming ? 'running' : 'complete',
  }]

  return (
    <div className="conversation-part" data-part="thinking">
      <ToolChips
        className="barn-tool-chips agent-thinking-state"
        diffLines={{}}
        diffs={[]}
        expanded={expanded}
        expandedRowIds={rowOpen ? ['reasoning'] : []}
        labels={{ header: streaming ? t('conversation.thinking') : t('conversation.thoughtProcess') }}
        onOpenChange={setExpanded}
        onRowOpenChange={(_, open) => setRowOpen(open)}
        steps={steps}
        visibleStepCount={1}
      />
    </div>
  )
}

export function ConversationParts({
  parts,
  role,
  keyPrefix,
}: {
  parts: ConversationPart[]
  role: ChatMessage['role']
  keyPrefix: string
}) {
  const displayParts = groupConversationParts(parts)
  const changedFiles = role === 'assistant'
    ? changedFilesFromTools(parts.flatMap((part) => part.type === 'tool' ? [part.tool] : []))
    : []
  const visibleParts: ConversationDisplayPart[] = []
  for (const part of displayParts) {
    if (part.type !== 'tool-group' || changedFiles.length === 0) {
      visibleParts.push(part)
      continue
    }
    const tools = part.tools.filter((tool) => (
      tool.status !== 'success' || (tool.name !== 'edit_file' && tool.name !== 'write_file')
    ))
    if (tools.length > 0) visibleParts.push({ ...part, tools })
  }
  return (
    <div className="conversation-parts">
      {visibleParts.map((part, index) => {
        if (part.type === 'thinking') {
          return <ThinkingBlock key={`${keyPrefix}:thinking:${index}`} part={part} />
        }
        if (part.type === 'tool-group') {
          return (
            <div
              className="conversation-part conversation-tool-group"
              data-part="tool-group"
              key={`${keyPrefix}:tools:${part.key}`}
            >
              <ToolGroup tools={part.tools} />
            </div>
          )
        }
        return (
          <div
            className={`conversation-part conversation-text${part.streaming === true ? ' streaming' : ''}`}
            data-part="text"
            key={`${keyPrefix}:text:${index}`}
          >
            {role === 'assistant' ? (
              <Streamdown
                className="message-copy assistant-markdown"
                components={STREAMDOWN_COMPONENTS}
                animated={part.streaming === true}
                isAnimating={part.streaming === true}
              >
                {part.text}
              </Streamdown>
            ) : (
              <div className="message-copy">{part.text}</div>
            )}
          </div>
        )
      })}
      {changedFiles.length > 0 && (
        <div className="conversation-part conversation-changed-files" data-part="changed-files">
          <ChangedFilesCard files={changedFiles} />
        </div>
      )}
    </div>
  )
}
