import { createAssistantMessageEventStream, type AssistantMessage, type Context, type SimpleStreamOptions } from '@earendil-works/pi-ai'
import { describe, expect, it } from 'vitest'
import type { ModelSelection } from '../../src/shared/models'
import type { ModelService } from '../../src/main/models/model-service'
import { ModelConnectorSemanticClassifier } from '../../src/main/sources/connector-semantic-classifier'

describe('ModelConnectorSemanticClassifier', () => {
  it('parses structured semantic decisions and ignores surrounding model prose fences', async () => {
    const classifier = new ModelConnectorSemanticClassifier(fakeModel(`Here is the result:
\`\`\`json
{"results":[{"id":"event-1","matches":true,"confidence":0.91,"category":"code"},{"id":"event-2","matches":false,"confidence":0.84,"category":"chat"}]}
\`\`\``))

    const decisions = await classifier.classify({
      query: 'Code-related technical work',
      instruction: 'Tell me when this needs attention.',
      events: [
        { id: 'event-1', provider: 'dingtalk', title: 'Timeout', text: 'Connection timeout is 60s', summary: '', actor: 'Alice', mentionsMe: false },
        { id: 'event-2', provider: 'dingtalk', title: 'Lunch', text: 'Lunch options', summary: '', mentionsMe: false },
      ],
    })

    expect(decisions).toEqual([
      { id: 'event-1', matches: true, confidence: 0.91, category: 'code' },
      { id: 'event-2', matches: false, confidence: 0.84, category: 'chat' },
    ])
  })
})

function fakeModel(response: string): ModelService {
  const selection: ModelSelection = { providerId: 'openai', modelId: 'semantic-model' }
  return {
    getSnapshot: async () => ({ providers: [], defaultModel: selection, modelSettingsVersion: 1 }),
    getModelDescriptor: () => ({
      id: 'semantic-model',
      name: 'Semantic Model',
      providerId: 'openai',
      api: 'openai-responses',
      reasoning: false,
      reasoningEfforts: [],
      contextWindow: 128_000,
      maxTokens: 8_000,
      input: ['text'],
    }),
    streamSimple: (_selection: ModelSelection, _context: Context, _options?: SimpleStreamOptions) => {
      const stream = createAssistantMessageEventStream()
      const empty = assistant('')
      const complete = assistant(response)
      stream.push({ type: 'start', partial: empty })
      stream.push({ type: 'text_start', contentIndex: 0, partial: empty })
      stream.push({ type: 'text_delta', contentIndex: 0, delta: response, partial: complete })
      stream.push({ type: 'text_end', contentIndex: 0, content: response, partial: complete })
      stream.push({ type: 'done', reason: 'stop', message: complete })
      return stream
    },
  } as unknown as ModelService
}

function assistant(text: string): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text }],
    api: 'openai-responses',
    provider: 'openai',
    model: 'semantic-model',
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'stop',
    timestamp: Date.now(),
  }
}
