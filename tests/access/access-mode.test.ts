import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  accessPolicyFor,
  DEFAULT_ACCESS_MODE,
  requireAccessMode,
  resolveUserFileRoots,
} from '../../src/main/access/access-mode'

describe('access modes', () => {
  it('uses recommended as the default and full for fewer approvals', () => {
    expect(DEFAULT_ACCESS_MODE).toBe('recommended')
    expect(accessPolicyFor('recommended')).toMatchObject({
      localRead: 'allow',
      workspaceWrite: 'allow',
      externalWrite: 'ask',
      destructive: 'ask',
    })
    expect(accessPolicyFor('full')).toMatchObject({
      localRead: 'allow',
      workspaceWrite: 'allow',
      externalWrite: 'allow',
      destructive: 'allow',
    })
  })

  it('rejects unknown modes', () => {
    expect(() => requireAccessMode('read-only')).toThrow('Unknown access mode')
  })

  it('includes the user home in the complete file scope', () => {
    expect(resolveUserFileRoots()).toContain(resolve(homedir()))
  })
})
