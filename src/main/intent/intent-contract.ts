import { extname, resolve } from 'node:path'
import { realpathSync } from 'node:fs'
import type { FileArtifact } from '../artifacts/file-artifacts'
import type { AttachmentDescriptor, FileMutationPolicy, Task, TaskIntent } from '../../shared/models'

const EDIT_INTENT = /(修改|更改|改成|替换|更新|编辑|改写|调整|重写|\b(?:modify|edit|change|replace|update|rewrite)\b)/i
const READ_INTENT = /(读取|查看|分析|总结|摘要|检查|read|inspect|analy|summari[sz]e|review)/i
const COPY_INTENT = /(另存为?|复制|导出|保存为新文件|生成新文件|创建新文件|save\s*as|\bcopy\b|\bexport\b|new file)/i
const CREATE_INTENT = /(创建|新建|生成|create|generate|make)/i
const NEGATED_COPY_INTENT = /(?:不要|不得|禁止|请勿|别|不能|不可|无需|不)\s*(?:另存为?|复制|导出|新建|创建新文件|保存为新文件)|(?:do not|don't|never)\s+(?:copy|save as|export|create a new file)/gi
const EXPLICIT_REPEAT_INTENT = /(每段|每个段落|每一段|所有段落|逐段|全部段落|every paragraph|each paragraph|all paragraphs)/i
const SCOPE_EXPANSION = /(段落与列表|每个段落|每一段|所有段落|逐段|全部段落|every paragraph|each paragraph|all paragraphs)/i
const COPY_CONSTRAINT = /(不得覆盖|不要覆盖|不得修改原|不要修改原|另存为新文件|保存为新文件|输出到工作区.*新|save\s*as|do not overwrite|do not modify the original|create a new file|output (?:a|to a) new file)/i
const COPY_DELIVERABLE = /(新文件|另存|副本|new file|save\s*as|copy)/i

const QUANTIFIER_MARKERS = ['全部', '所有', '每个', '每一', '逐', '全文', '整个', 'all', 'every', 'each', 'entire', 'whole'] as const

export interface IntentContractLike {
  objective: string
  deliverable: string
  constraints: string[]
  inputRefs: string[]
  sourceRefs: string[]
  acceptanceCriteria: string[]
  forbiddenActions: string[]
  risk: 'none' | 'local_write' | 'external_write' | 'destructive'
  deadline?: string
  executionLane: 'interactive' | 'background' | 'scheduled'
  expectedArtifacts: string[]
  intent?: TaskIntent
}

export interface IntentNormalization {
  contract: IntentContractLike
  intent: TaskIntent
  interventions: string[]
}

export interface IntentCompletion {
  required: boolean
  satisfied: boolean
  paths: string[]
}

export function normalizeTaskContractForIntent<T extends IntentContractLike>(
  contract: T,
  userText: string,
  attachments: readonly AttachmentDescriptor[],
): IntentNormalization {
  const verbatimRequest = userText.trim()
  const userQuantifiers = quantifierMarkers(verbatimRequest)
  const contractText = [
    contract.objective,
    contract.deliverable,
    ...contract.constraints,
    ...contract.acceptanceCriteria,
    ...contract.forbiddenActions,
  ].join('\n')
  const contractQuantifiers = quantifierMarkers(contractText)
  const unsupportedQuantifiers = contractQuantifiers.filter((marker) => !userQuantifiers.includes(marker))
  const expandedScope = unsupportedQuantifiers.length > 0 && SCOPE_EXPANSION.test(contractText) && !EXPLICIT_REPEAT_INTENT.test(verbatimRequest)

  const explicitCopy = hasExplicitCopyIntent(verbatimRequest)
  const fileMutationPolicy = inferFileMutationPolicy(verbatimRequest, attachments, explicitCopy)
  const filePaths = attachments
    .filter((attachment) => attachment.kind !== 'directory')
    .map((attachment) => canonicalPath(attachment.path))
  const filePolicyConflict = fileMutationPolicy === 'in-place' && COPY_DELIVERABLE.test(contract.deliverable)
  const copyConflict = !explicitCopy && (COPY_CONSTRAINT.test(contractText) || COPY_DELIVERABLE.test(contract.deliverable))
  const interventions: string[] = []

  if (expandedScope) interventions.push('removed unsupported scope expansion')
  if (copyConflict || filePolicyConflict) interventions.push('preserved the user file mutation policy')

  const assumptions: string[] = []
  if (expandedScope) assumptions.push('The requested text is treated as one content value, not repeated per paragraph.')
  if (fileMutationPolicy === 'in-place') assumptions.push('An attached file requested for modification is edited in place.')
  if (copyConflict) assumptions.push('No new file or copy is created unless explicitly requested.')

  const constraints = [
    ...contract.constraints.filter((constraint) => (
      !COPY_CONSTRAINT.test(constraint) && (!expandedScope || !SCOPE_EXPANSION.test(constraint))
    )),
    'Follow the verbatim user request. Do not broaden or narrow its scope.',
  ]
  if (fileMutationPolicy === 'in-place' && filePaths.length > 0) {
    constraints.push(`Edit the attached original file in place: ${filePaths.join(', ')}`)
  }
  if (expandedScope) {
    constraints.push('When replacing document content with one text value, write that value once unless the user explicitly asked to repeat it.')
  }

  const forbiddenActions = [
    ...contract.forbiddenActions.filter((action) => !COPY_CONSTRAINT.test(action)),
    'Do not add file copies, save-as behavior, deletions, or broader scope unless explicitly requested.',
  ]

  const normalizedObjective = expandedScope
    ? 'Execute the verbatim user request with the stated scope and file policy. Do not infer broader scope.'
    : contract.objective
  const intent: TaskIntent = {
    verbatimRequest,
    resolvedGoal: normalizedObjective,
    assumptions,
    scopeMarkers: userQuantifiers,
    fileMutationPolicy,
  }

  return {
    interventions,
    intent,
    contract: {
      ...contract,
      objective: normalizedObjective,
      deliverable: expandedScope || copyConflict || filePolicyConflict
        ? 'Complete the verbatim user request and report the resulting artifact(s) and verification.'
        : contract.deliverable,
      constraints,
      inputRefs: [...new Set([...contract.inputRefs, ...(fileMutationPolicy === 'in-place' ? filePaths : [])])],
      acceptanceCriteria: expandedScope
        ? ['The result matches the verbatim user request, not an expanded interpretation.']
        : contract.acceptanceCriteria,
      forbiddenActions,
      expectedArtifacts: fileMutationPolicy === 'in-place' && filePaths.length > 0 ? filePaths : contract.expectedArtifacts,
      intent,
    },
  }
}

export function assessTaskIntentCompletion(
  task: Pick<Task, 'attachments' | 'contract'>,
  artifacts: readonly FileArtifact[],
): IntentCompletion {
  const intent = task.contract?.intent
  if (intent?.fileMutationPolicy !== 'in-place') return { required: false, satisfied: true, paths: [] }
  const paths = (task.attachments ?? [])
    .filter((attachment) => attachment.kind !== 'directory')
    .map((attachment) => canonicalPath(attachment.path))
  if (paths.length === 0) return { required: false, satisfied: true, paths }
  const updated = new Set(artifacts
    .filter((artifact) => artifact.action === 'updated')
    .map((artifact) => canonicalPath(artifact.path)))
  return {
    required: true,
    satisfied: paths.some((path) => updated.has(path)),
    paths,
  }
}

export function inferFileMutationPolicy(
  userText: string,
  attachments: readonly Pick<AttachmentDescriptor, 'path' | 'kind'>[],
  explicitCopy = hasExplicitCopyIntent(userText),
): FileMutationPolicy {
  if (explicitCopy || CREATE_INTENT.test(stripNegatedCopy(userText))) return 'new-file'
  if (attachments.length > 0 && EDIT_INTENT.test(userText)) return 'in-place'
  if (READ_INTENT.test(userText)) return 'read-only'
  return 'unspecified'
}

function hasExplicitCopyIntent(text: string): boolean {
  return COPY_INTENT.test(stripNegatedCopy(text))
}

function stripNegatedCopy(text: string): string {
  return text.replace(NEGATED_COPY_INTENT, '')
}

function quantifierMarkers(text: string): string[] {
  const lower = text.toLowerCase()
  return QUANTIFIER_MARKERS.filter((marker) => lower.includes(marker.toLowerCase()))
}

function canonicalPath(path: string): string {
  const resolved = resolve(path)
  try {
    return realpathSync.native(resolved)
  } catch {
    return resolved
  }
}

export function fileFormat(path: string): string {
  return extname(path).slice(1).toLowerCase() || 'file'
}
