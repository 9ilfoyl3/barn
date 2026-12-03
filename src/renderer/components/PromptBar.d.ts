import type { ReactElement } from 'react'

export interface PromptBarSource {
  key: string
  name: string
  description?: string
  icon?: unknown
  attach?: boolean
}

export interface PromptBarCommand {
  key: string
  name: string
  description?: string
}

export interface PromptBarModel {
  key: string
  name: string
  tag?: string
  icon?: unknown
}

export interface PromptBarAccessMode {
  key: string
  name: string
  description: string
  warning?: boolean
}

export interface PromptBarSendMeta<TAttachment, TModel> {
  attachments: TAttachment[]
  model: TModel | undefined
  effort: string
}

export interface PromptBarProps<TAttachment = unknown, TModel extends PromptBarModel = PromptBarModel> {
  placeholder?: string
  sources?: PromptBarSource[]
  commands?: PromptBarCommand[]
  models?: TModel[]
  model?: string
  defaultModel?: string
  efforts?: string[]
  defaultEffort?: string
  accessModes?: PromptBarAccessMode[]
  accessMode?: string
  defaultAccessMode?: string
  value?: string
  defaultValue?: string
  onValueChange?: (value: string) => void
  attachments?: TAttachment[]
  defaultAttachments?: TAttachment[]
  onAttachmentsChange?: (attachments: TAttachment[]) => void
  getAttachmentLabel?: (attachment: TAttachment, index: number) => string
  getAttachmentKey?: (attachment: TAttachment, index: number) => string | number
  onModelChange?: (modelKey: string) => void
  onEffortChange?: (effort: string) => void
  onAccessModeChange?: (modeKey: string) => void
  busy?: boolean
  disabled?: boolean
  onSend?: (text: string, meta: PromptBarSendMeta<TAttachment, TModel>) => void | Promise<void>
  onStop?: () => void
  onAttach?: () => TAttachment[] | TAttachment | void | Promise<TAttachment[] | TAttachment | void>
  onDropFiles?: (files: File[]) => void
  onDictate?: () => string | void | Promise<string | void>
  ariaLabel?: string
  sendLabel?: string
  stopLabel?: string
  addLabel?: string
  sourcesLabel?: string
  commandsLabel?: string
  modelsLabel?: string
  effortLabel?: string
  accessModeLabel?: string
  accessModesLabel?: string
  accessModeScopeLabel?: string
  background?: string
  color?: string
  menuBackground?: string
  sparkColor?: string
  sparkBoost?: number
  width?: number
  radius?: number
  maxRows?: number
  morphDuration?: number
  squash?: number
  tilt?: number
  pressScale?: number
  className?: string
}

export default function PromptBar<TAttachment = unknown, TModel extends PromptBarModel = PromptBarModel>(
  props: PromptBarProps<TAttachment, TModel>,
): ReactElement | null
