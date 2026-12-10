import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronUp, FileDiff, Undo2, X } from 'lucide-react'
import type { ChangedFile } from './changed-files'
import { notifyError, notifySuccess } from './notifications'
import { Button } from './components/Button'

const INITIAL_VISIBLE_FILES = 3

export function ChangedFilesCard({ files }: { files: ChangedFile[] }) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [undoing, setUndoing] = useState(false)
  const [undone, setUndone] = useState(false)
  if (files.length === 0) return null

  const additions = files.reduce((total, file) => total + file.additions, 0)
  const deletions = files.reduce((total, file) => total + file.deletions, 0)
  const visibleFiles = expanded ? files : files.slice(0, INITIAL_VISIBLE_FILES)
  const hiddenCount = files.length - visibleFiles.length
  const changeIds = files.flatMap((file) => file.changeIds)

  const undo = async (): Promise<void> => {
    if (changeIds.length === 0) {
      notifyError(t('conversation.changedFiles.undoUnavailable'))
      return
    }
    setUndoing(true)
    try {
      const result = await window.barn.workspace.undoChanges(changeIds.toReversed())
      if (result.failed.length > 0) {
        notifyError(t('conversation.changedFiles.undoPartial'))
        return
      }
      setUndone(true)
      notifySuccess(t('conversation.changedFiles.undoSuccess'))
    } catch {
      notifyError(t('conversation.changedFiles.undoPartial'))
    } finally {
      setUndoing(false)
    }
  }

  return (
    <>
      <section
        className="changed-files-card"
        data-part="changed-files"
        aria-label={t('conversation.changedFiles.dialogTitle')}
      >
        <header className="changed-files-header">
          <span className="changed-files-icon" aria-hidden="true">
            <FileDiff size={18} strokeWidth={1.9} />
          </span>
          <div className="changed-files-heading">
            <div className="changed-files-title">
              {undone
                ? t('conversation.changedFiles.undoneTitle', { count: files.length })
                : t('conversation.changedFiles.title', { count: files.length })}
            </div>
            {!undone && (
              <div className="changed-files-totals" aria-label={t('conversation.changedFiles.dialogTitle')}>
                <span className="changed-files-add">+{additions}</span>
                <span className="changed-files-del">-{deletions}</span>
              </div>
            )}
          </div>
          {!undone && (
            <div className="changed-files-actions">
              <Button
                type="button"
                className="changed-files-undo"
                size="sm"
                variant="ghost"
                disabled={undoing || changeIds.length === 0}
                onClick={() => void undo()}
                title={changeIds.length === 0 ? t('conversation.changedFiles.undoUnavailable') : undefined}
              >
                <span>{undoing ? t('conversation.changedFiles.undoing') : t('conversation.changedFiles.undo')}</span>
                <Undo2 size={14} strokeWidth={1.9} aria-hidden="true" />
              </Button>
              <Button
                type="button"
                className="changed-files-view"
                size="sm"
                variant="secondary"
                onClick={() => setDialogOpen(true)}
              >
                {t('conversation.changedFiles.viewChanges')}
              </Button>
            </div>
          )}
        </header>

        <div className="changed-files-list">
          {visibleFiles.map((file) => (
            <div className="changed-files-row" key={file.path}>
              <span className="changed-files-path" title={file.displayPath}>{file.displayPath}</span>
              <span className="changed-files-counts">
                <span className="changed-files-add">+{file.additions}</span>
                <span className="changed-files-del">-{file.deletions}</span>
              </span>
            </div>
          ))}
        </div>

        {hiddenCount > 0 && (
          <Button
            type="button"
            className="changed-files-more"
            size="sm"
            variant="ghost"
            onClick={() => setExpanded(true)}
          >
            <span>{t('conversation.changedFiles.more', { count: hiddenCount })}</span>
            <ChevronDown size={15} strokeWidth={2} aria-hidden="true" />
          </Button>
        )}
        {expanded && files.length > INITIAL_VISIBLE_FILES && (
          <Button
            type="button"
            className="changed-files-more"
            size="sm"
            variant="ghost"
            onClick={() => setExpanded(false)}
          >
            <span>{t('conversation.changedFiles.collapse')}</span>
            <ChevronUp size={15} strokeWidth={2} aria-hidden="true" />
          </Button>
        )}
      </section>

      {dialogOpen && (
        <ChangedFilesDialog
          files={files}
          additions={additions}
          deletions={deletions}
          onClose={() => setDialogOpen(false)}
        />
      )}
    </>
  )
}

function ChangedFilesDialog({
  files,
  additions,
  deletions,
  onClose,
}: {
  files: ChangedFile[]
  additions: number
  deletions: number
  onClose: () => void
}) {
  const { t } = useTranslation()
  const closeRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    closeRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  return createPortal(
    <div
      className="changed-files-dialog-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        className="changed-files-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="changed-files-dialog-title"
      >
        <header className="changed-files-dialog-header">
          <div>
            <h2 id="changed-files-dialog-title">{t('conversation.changedFiles.dialogTitle')}</h2>
            <p>
              {t('conversation.changedFiles.dialogSubtitle', { count: files.length })}
              <span className="changed-files-dialog-totals">
                <span className="changed-files-add">+{additions}</span>
                <span className="changed-files-del">-{deletions}</span>
              </span>
            </p>
          </div>
          <Button
            ref={closeRef}
            type="button"
            className="changed-files-dialog-close"
            size="icon"
            variant="ghost"
            onClick={onClose}
            aria-label={t('conversation.changedFiles.close')}
          >
            <X size={17} strokeWidth={2} />
          </Button>
        </header>
        <div className="changed-files-dialog-body">
          {files.map((file, index) => (
            <DiffSection key={file.path} file={file} defaultOpen={index === 0 && file.lines.length > 0} />
          ))}
        </div>
      </div>
    </div>,
    document.body,
  )
}

function DiffSection({ file, defaultOpen }: { file: ChangedFile; defaultOpen: boolean }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(defaultOpen)
  return (
    <section className={`changed-files-diff-section${open ? ' open' : ''}`}>
      <Button
        type="button"
        className="changed-files-diff-heading"
        size="sm"
        variant="ghost"
        onClick={() => setOpen((value) => !value)}
      >
        <span className="changed-files-path" title={file.displayPath}>{file.displayPath}</span>
        <span className="changed-files-counts">
          <span className="changed-files-add">+{file.additions}</span>
          <span className="changed-files-del">-{file.deletions}</span>
        </span>
        {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
      </Button>
      {open && (
        <div className="changed-files-diff">
          {file.lines.length === 0
            ? <p className="changed-files-diff-empty">{t('conversation.changedFiles.noDiff')}</p>
            : file.lines.map((line, index) => (
                <div className={`changed-files-diff-line ${line.tone}`} key={`${index}:${line.text}`}>
                  <span className="changed-files-diff-sign" aria-hidden="true">{diffSign(line.tone)}</span>
                  <span>{line.text.length === 0 ? ' ' : line.text}</span>
                </div>
              ))}
        </div>
      )}
    </section>
  )
}

function diffSign(tone: 'context' | 'add' | 'del'): ReactNode {
  return tone === 'add' ? '+' : tone === 'del' ? '-' : ' '
}
