import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import {
  ArrowRight,
  File,
  FileArchive,
  FileBraces,
  FileCode2,
  FileImage,
  FileMusic,
  FileSpreadsheet,
  FileText,
  FileVideoCamera,
  Hash,
  Home,
  ListTodo,
  Presentation,
  Search,
  X,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { attachmentDisplayName } from '../shared/attachments'
import type { AttachmentDescriptor, Task } from '../shared/models'
import { Tabs, TabsList, TabsTrigger } from './components/beui/components/motion/tabs'

export interface CommandPaletteProps {
  open: boolean
  tasks: Task[]
  attachments: AttachmentDescriptor[]
  onClose: () => void
  onOpenTask: (task: Task) => void
  onOpenHome: () => void
  onOpenFile: (path: string) => void
}

type CommandFilter = 'all' | 'actions' | 'tasks' | 'files'
type CommandSectionKey = Exclude<CommandFilter, 'all'>

interface CommandRow {
  key: string
  section: CommandSectionKey
  title: string
  detail: string
  icon: ReactNode
  fileKind?: string
  showArrow?: boolean
  searchText: string
  onSelect: () => void
}

const FILTERS: readonly CommandFilter[] = ['all', 'tasks', 'actions', 'files']
const IMAGE_EXTENSIONS = new Set(['avif', 'gif', 'jpeg', 'jpg', 'png', 'svg', 'webp'])
const CODE_EXTENSIONS = new Set(['c', 'cc', 'cpp', 'cs', 'go', 'html', 'java', 'js', 'jsx', 'php', 'py', 'rb', 'rs', 'sh', 'swift', 'ts', 'tsx', 'vue'])
const STYLE_EXTENSIONS = new Set(['css', 'less', 'sass', 'scss'])
const TEXT_EXTENSIONS = new Set(['doc', 'docx', 'log', 'md', 'pdf', 'rtf', 'txt'])
const SPREADSHEET_EXTENSIONS = new Set(['csv', 'xls', 'xlsx'])
const ARCHIVE_EXTENSIONS = new Set(['7z', 'bz2', 'gz', 'rar', 'tar', 'xz', 'zip'])
const AUDIO_EXTENSIONS = new Set(['aac', 'flac', 'm4a', 'mp3', 'ogg', 'wav'])
const VIDEO_EXTENSIONS = new Set(['avi', 'm4v', 'mkv', 'mov', 'mp4', 'webm'])
const PRESENTATION_EXTENSIONS = new Set(['key', 'ppt', 'pptx'])

function matchesQuery(row: CommandRow, query: string): boolean {
  return query.length === 0 || row.searchText.toLocaleLowerCase().includes(query)
}

function fileVisual(name: string): { kind: string; icon: ReactNode } {
  const extension = name.toLocaleLowerCase().match(/\.([^.]+)$/)?.[1] ?? ''
  if (STYLE_EXTENSIONS.has(extension)) return { kind: 'style', icon: <Hash size={15} aria-hidden="true" /> }
  if (CODE_EXTENSIONS.has(extension)) return { kind: 'code', icon: <FileCode2 size={15} aria-hidden="true" /> }
  if (extension === 'json') return { kind: 'json', icon: <FileBraces size={15} aria-hidden="true" /> }
  if (IMAGE_EXTENSIONS.has(extension)) return { kind: 'image', icon: <FileImage size={15} aria-hidden="true" /> }
  if (SPREADSHEET_EXTENSIONS.has(extension)) return { kind: 'spreadsheet', icon: <FileSpreadsheet size={15} aria-hidden="true" /> }
  if (PRESENTATION_EXTENSIONS.has(extension)) return { kind: 'presentation', icon: <Presentation size={15} aria-hidden="true" /> }
  if (ARCHIVE_EXTENSIONS.has(extension)) return { kind: 'archive', icon: <FileArchive size={15} aria-hidden="true" /> }
  if (AUDIO_EXTENSIONS.has(extension)) return { kind: 'audio', icon: <FileMusic size={15} aria-hidden="true" /> }
  if (VIDEO_EXTENSIONS.has(extension)) return { kind: 'video', icon: <FileVideoCamera size={15} aria-hidden="true" /> }
  if (TEXT_EXTENSIONS.has(extension)) return { kind: 'text', icon: <FileText size={15} aria-hidden="true" /> }
  return { kind: 'file', icon: <File size={15} aria-hidden="true" /> }
}

export function CommandPalette({
  open,
  tasks,
  attachments,
  onClose,
  onOpenTask,
  onOpenHome,
  onOpenFile,
}: CommandPaletteProps) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<CommandFilter>('all')
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const rowRefs = useRef<Array<HTMLButtonElement | null>>([])

  useEffect(() => {
    if (!open) return
    setQuery('')
    setFilter('all')
    setActiveIndex(0)
    const frame = requestAnimationFrame(() => inputRef.current?.focus())
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open, onClose])

  const normalized = query.trim().toLocaleLowerCase()
  const actionRows = useMemo<CommandRow[]>(() => [
    {
      key: 'action-back-home',
      section: 'actions',
      title: t('secretary.commandPalette.backHome'),
      detail: t('secretary.commandPalette.backHomeDetail'),
      icon: <Home size={15} aria-hidden="true" />,
      showArrow: true,
      searchText: `${t('secretary.commandPalette.backHome')} ${t('secretary.commandPalette.backHomeDetail')}`,
      onSelect: onOpenHome,
    },
  ], [onOpenHome, t])

  const taskRows = useMemo<CommandRow[]>(() => tasks
    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .map((task) => {
      const detail = task.detail ?? t(`tasks.statusDetail.${task.status}`)
      return {
        key: `chat-${task.id}`,
        section: 'tasks',
        title: task.title,
        detail,
        icon: <ListTodo size={15} aria-hidden="true" />,
        searchText: `${task.title} ${detail} ${t(`tasks.status.${task.status}`)}`,
        onSelect: () => onOpenTask(task),
      }
    }), [onOpenTask, t, tasks])

  const fileRows = useMemo<CommandRow[]>(() => {
    const files = new Map<string, CommandRow>()
    const addFile = (path: string, name: string, searchContext: string): void => {
      if (files.has(path)) return
      const visual = fileVisual(name)
      files.set(path, {
        key: `file-${path}`,
        section: 'files',
        title: name,
        detail: '',
        icon: visual.icon,
        fileKind: visual.kind,
        searchText: `${name} ${searchContext} ${path}`,
        onSelect: () => onOpenFile(path),
      })
    }

    for (const attachment of attachments) {
      if (attachment.kind === 'directory') continue
      addFile(
        attachment.path,
        attachmentDisplayName(attachment),
        t('secretary.commandPalette.currentAttachment'),
      )
    }
    for (const task of tasks.toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt))) {
      for (const attachment of task.attachments ?? []) {
        if (attachment.kind === 'directory') continue
        addFile(attachment.path, attachmentDisplayName(attachment), task.title)
      }
      for (const artifact of task.result?.artifacts ?? []) {
        addFile(artifact, attachmentDisplayName({ name: '', path: artifact }), task.title)
      }
    }
    return Array.from(files.values())
  }, [attachments, onOpenFile, t, tasks])

  const sections = useMemo(() => [
    {
      key: 'actions' as const,
      title: t('secretary.commandPalette.quickActions'),
      rows: filter === 'all' || filter === 'actions'
        ? actionRows.filter((row) => matchesQuery(row, normalized))
        : [],
    },
    {
      key: 'tasks' as const,
      title: t('secretary.commandPalette.tasks'),
      rows: filter === 'all' || filter === 'tasks'
        ? taskRows.filter((row) => matchesQuery(row, normalized)).slice(0, normalized.length === 0 ? 6 : 12)
        : [],
    },
    {
      key: 'files' as const,
      title: t('secretary.commandPalette.recentFiles'),
      rows: filter === 'all' || filter === 'files'
        ? fileRows.filter((row) => matchesQuery(row, normalized)).slice(0, normalized.length === 0 ? 5 : 12)
        : [],
    },
  ], [actionRows, fileRows, filter, normalized, t, taskRows])
  const visibleRows = sections.flatMap((section) => section.rows)

  useEffect(() => {
    setActiveIndex(0)
  }, [filter, normalized, open])

  useEffect(() => {
    if (!open) return
    rowRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, open])

  function runRow(row: CommandRow): void {
    onClose()
    row.onSelect()
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLElement>): void {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (visibleRows.length === 0) return
      setActiveIndex((current) => {
        const offset = event.key === 'ArrowDown' ? 1 : -1
        return (current + offset + visibleRows.length) % visibleRows.length
      })
      return
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      if (visibleRows.length > 0) setActiveIndex(event.key === 'Home' ? 0 : visibleRows.length - 1)
      return
    }
    if (event.key === 'Enter') {
      const row = visibleRows[activeIndex]
      if (row === undefined) return
      event.preventDefault()
      runRow(row)
    }
  }

  if (!open) return null

  let rowIndex = -1
  return (
    <div className="command-backdrop" role="presentation" onPointerDown={(event) => {
      if (event.target === event.currentTarget) onClose()
    }}>
      <section
        className="command-palette"
        role="dialog"
        aria-modal="true"
        aria-label={t('secretary.search')}
        onKeyDown={handleKeyDown}
      >
        <div className="command-search-row">
          <Search className="command-search-icon" size={17} aria-hidden="true" />
          <input
            ref={inputRef}
            className="command-search-input"
            type="search"
            value={query}
            aria-label={t('secretary.search')}
            aria-controls="command-results-list"
            placeholder={t('secretary.searchPlaceholder')}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && query.length > 0) {
                event.preventDefault()
                event.stopPropagation()
                setQuery('')
              }
            }}
          />
          <button className="command-close" type="button" aria-label={t('common.close')} onClick={onClose}>
            <X size={15} aria-hidden="true" />
          </button>
        </div>

        <div
          className="command-results"
          id="command-results-panel"
          role="tabpanel"
          aria-labelledby={`command-filter-tab-${filter}`}
        >
          <div className="command-results-list" id="command-results-list" role="listbox" aria-label={t('secretary.commandPalette.results')}>
            {sections.map((section) => {
              if (section.rows.length === 0) return null
              return (
                <div className="command-section" key={section.key}>
                  <p className="command-section-title">{section.title}</p>
                  {section.rows.map((row) => {
                    rowIndex += 1
                    const index = rowIndex
                    const active = index === activeIndex
                    return (
                      <button
                        ref={(element) => { rowRefs.current[index] = element }}
                        className="command-row"
                        data-active={active}
                        data-file-kind={row.fileKind}
                        data-single-line={row.detail.length === 0}
                        id={`command-result-${index}`}
                        key={row.key}
                        type="button"
                        role="option"
                        aria-selected={active}
                        onMouseMove={() => setActiveIndex(index)}
                        onClick={() => runRow(row)}
                      >
                        <span className="command-row-icon">{row.icon}</span>
                        <span className="command-row-copy">
                          <strong>{row.title}</strong>
                          {row.detail.length > 0 && <small>{row.detail}</small>}
                        </span>
                        {row.showArrow === true
                          && <ArrowRight className="command-row-arrow" size={14} aria-hidden="true" />}
                      </button>
                    )
                  })}
                </div>
              )
            })}
            {visibleRows.length === 0 && (
              <div className="command-empty-state">
                <strong>{t('secretary.commandPalette.noResults')}</strong>
                <span>{t('secretary.commandPalette.noResultsDescription')}</span>
              </div>
            )}
          </div>
        </div>

        <Tabs
          className="command-filter-tabs"
          value={filter}
          onValueChange={(value) => setFilter(value as CommandFilter)}
          variant="segment"
        >
          <TabsList className="command-filter-list" aria-label={t('secretary.commandPalette.filters')}>
            {FILTERS.map((value) => (
              <TabsTrigger
                className="command-filter-tab"
                indicatorClassName="command-filter-indicator"
                key={value}
                value={value}
                id={`command-filter-tab-${value}`}
                aria-controls="command-results-panel"
              >
                {t(`secretary.commandPalette.filter.${value}`)}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </section>
    </div>
  )
}
