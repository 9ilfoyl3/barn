import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { assessTaskIntentCompletion, normalizeTaskContractForIntent } from '../../src/main/intent/intent-contract'
import type { FileArtifact } from '../../src/main/artifacts/file-artifacts'

const attachment = resolve('/Users/bobby/Desktop/wordExample.docx')

function contract(overrides: Record<string, unknown> = {}) {
  return {
    objective: '把文档正文（段落与列表文字）全部替换为目标句。',
    deliverable: '就地修改后的 wordExample.docx',
    constraints: ['每个段落文本都必须等于目标句子', '保留原有段落结构'],
    inputRefs: [],
    sourceRefs: [],
    acceptanceCriteria: ['每个段落文本确为目标句子'],
    forbiddenActions: [],
    risk: 'local_write' as const,
    executionLane: 'background' as const,
    expectedArtifacts: [attachment],
    ...overrides,
  }
}

describe('generic intent contract', () => {
  it('keeps the verbatim request authoritative and removes unsupported scope expansion', () => {
    const normalized = normalizeTaskContractForIntent(
      contract(),
      '帮我将这份文档内容修改为 Its a test file for barn office capability',
      [{ name: 'wordExample.docx', path: attachment, size: 10, kind: 'file' }],
    )

    expect(normalized.intent.verbatimRequest).toBe('帮我将这份文档内容修改为 Its a test file for barn office capability')
    expect(normalized.intent.fileMutationPolicy).toBe('in-place')
    expect(normalized.contract.objective).not.toContain('段落与列表')
    expect(normalized.contract.constraints).not.toContain('每个段落文本都必须等于目标句子')
    expect(normalized.contract.constraints).toEqual(expect.arrayContaining([
      'Follow the verbatim user request. Do not broaden or narrow its scope.',
      `Edit the attached original file in place: ${attachment}`,
    ]))
    expect(normalized.contract.expectedArtifacts).toEqual([attachment])
    expect(normalized.interventions).toContain('removed unsupported scope expansion')
  })

  it('preserves explicit every-paragraph scope', () => {
    const normalized = normalizeTaskContractForIntent(
      contract(),
      '请把每个段落都改成 Its a test file',
      [{ name: 'wordExample.docx', path: attachment, size: 10, kind: 'file' }],
    )
    expect(normalized.contract.objective).toContain('段落与列表文字')
    expect(normalized.contract.constraints).toContain('每个段落文本都必须等于目标句子')
  })

  it('does not treat a generated prohibition against copying as a user copy request', () => {
    const normalized = normalizeTaskContractForIntent(
      contract({
        objective: '修改附件内容。',
        deliverable: '修改后的附件',
        constraints: ['不要复制到其他路径', '不要覆盖原文件'],
        forbiddenActions: ['Do not create a copy.'],
        acceptanceCriteria: [],
      }),
      '帮我修改这份文档内容',
      [{ name: 'wordExample.docx', path: attachment, size: 10, kind: 'file' }],
    )
    expect(normalized.intent.fileMutationPolicy).toBe('in-place')
    expect(normalized.contract.constraints).not.toContain('不要覆盖原文件')
  })

  it('requires an updated artifact at the attached original for in-place edits', () => {
    const normalized = normalizeTaskContractForIntent(
      contract(),
      '帮我修改这份文档内容',
      [{ name: 'wordExample.docx', path: attachment, size: 10, kind: 'file' }],
    )
    const task = {
      attachments: [{ name: 'wordExample.docx', path: attachment, size: 10, kind: 'file' as const }],
      contract: normalized.contract,
    }
    const updated: FileArtifact = {
      type: 'file',
      path: attachment,
      action: 'updated',
      format: 'docx',
      title: 'wordExample.docx',
    }
    expect(assessTaskIntentCompletion(task, [])).toEqual({
      required: true,
      satisfied: false,
      paths: [attachment],
    })
    expect(assessTaskIntentCompletion(task, [updated])).toEqual({
      required: true,
      satisfied: true,
      paths: [attachment],
    })
  })

  it('does not require in-place completion when the user explicitly requested a copy', () => {
    const normalized = normalizeTaskContractForIntent(
      contract({ objective: '复制文档并修改副本。', deliverable: '新的副本文件' }),
      '把这份文档复制一份并修改内容',
      [{ name: 'wordExample.docx', path: attachment, size: 10, kind: 'file' }],
    )
    expect(normalized.intent.fileMutationPolicy).toBe('new-file')
    expect(assessTaskIntentCompletion({
      attachments: [{ name: 'wordExample.docx', path: attachment, size: 10, kind: 'file' }],
      contract: normalized.contract,
    }, [])).toEqual({ required: false, satisfied: true, paths: [] })
  })
})
