import { access, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ModelService } from '../src/main/models/model-service'

const provider = {
  id: 'draft-gateway',
  name: 'Draft Gateway',
  baseUrl: 'https://127.0.0.1:9/v1',
  api: 'openai-completions' as const,
  models: [{
    id: 'draft-model',
    name: 'Draft Model',
    contextWindow: 8_192,
    maxTokens: 1_024,
    reasoning: false,
    reasoningEfforts: [],
    input: ['text' as const],
  }],
}

describe('ModelService custom provider testing', () => {
  it('tests a draft provider without persisting settings or credentials', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'barn-model-service-'))
    const service = new ModelService(directory)
    await service.initialize()

    const result = await service.testCustomProvider({
      provider,
      apiKey: 'draft-key',
      modelId: 'draft-model',
    })

    expect(result.ok).toBe(false)
    expect(result.errorKind).toBe('provider')
    expect(result.latencyMs).toBeGreaterThanOrEqual(0)
    expect(result.providerName).toBe('Draft Gateway')
    expect(result.protocol).toBe('openai-completions')
    expect(result.baseUrl).toBe('https://127.0.0.1:9/v1')
    expect(result.modelId).toBe('draft-model')
    await expect(access(join(directory, 'models', 'model-settings.json'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
    await expect(access(join(directory, 'models', 'credentials.bin'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  it('reports an unavailable draft model without making a request', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'barn-model-service-'))
    const service = new ModelService(directory)
    await service.initialize()

    const result = await service.testCustomProvider({
      provider,
      apiKey: 'draft-key',
      modelId: 'missing-model',
    })

    expect(result.ok).toBe(false)
    expect(result.errorKind).toBe('model')
    expect(result.error).toContain('missing-model')
  })
})
