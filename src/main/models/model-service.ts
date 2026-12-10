import { join } from 'node:path'
import { InMemoryCredentialStore } from '@earendil-works/pi-ai'
import type {
  Api,
  AssistantMessageEventStream,
  Context,
  Model,
  SimpleStreamOptions,
} from '@earendil-works/pi-ai'
import { normalizeContext } from '@earendil-works/pi-ai/utils/transcript'
import {
  resolveReasoningEffort,
  type CustomProviderConfig,
  type CustomProviderTestInput,
  type ModelConfigSnapshot,
  type ModelDescriptor,
  type ModelSelection,
  type ModelTestResult,
  type SetDefaultModelInput,
} from '../../shared/models'
import { EncryptedCredentialStore } from './credential-store'
import { ElectronSecretCodec } from './electron-secret-codec'
import { ModelSettingsStore } from './model-settings-store'
import { createCustomProviderModels, PiModelRuntime } from './pi-model-runtime'

export class ModelService {
  private readonly settings: ModelSettingsStore
  private readonly runtime: PiModelRuntime
  private readonly credentials: EncryptedCredentialStore
  private defaultSelection: ModelSelection | undefined

  constructor(userDataDirectory: string) {
    const modelsDirectory = join(userDataDirectory, 'models')
    this.settings = new ModelSettingsStore(modelsDirectory)
    this.credentials = new EncryptedCredentialStore(
      join(modelsDirectory, 'credentials.bin'),
      new ElectronSecretCodec(),
    )
    this.runtime = new PiModelRuntime(this.credentials)
  }

  async initialize(): Promise<void> {
    const current = await this.settings.read()
    this.runtime.replaceCustomProviders(current.customProviders)
    this.defaultSelection = current.defaultModel
  }

  async getSnapshot(): Promise<ModelConfigSnapshot> {
    const settings = await this.settings.read()
    this.defaultSelection = settings.defaultModel
    const customIds = new Set(settings.customProviders.map((provider) => provider.id))
    const providers = await Promise.all(this.runtime.getProviders().map(async (provider) => {
      const auth = await this.runtime.checkAuth(provider.id)
      return {
        id: provider.id,
        name: provider.name,
        ...(provider.baseUrl === undefined ? {} : { baseUrl: provider.baseUrl }),
        kind: customIds.has(provider.id) ? 'custom' as const : 'builtin' as const,
        configured: auth.configured,
        ...(auth.source === undefined ? {} : { authSource: auth.source }),
        modelCount: this.runtime.getModels(provider.id).length,
      }
    }))

    return {
      providers: providers.toSorted((a, b) => a.name.localeCompare(b.name)),
      ...(settings.defaultModel === undefined ? {} : { defaultModel: settings.defaultModel }),
      ...(settings.defaultReasoningEffort === undefined
        ? {}
        : { defaultReasoningEffort: settings.defaultReasoningEffort }),
      modelSettingsVersion: 1,
    }
  }

  async getConfiguredModels(): Promise<ModelDescriptor[]> {
    const providers = await Promise.all(this.runtime.getProviders().map(async (provider) => ({
      provider,
      configured: (await this.runtime.checkAuth(provider.id)).configured,
    })))
    return providers
      .filter((entry) => entry.configured)
      .flatMap((entry) => this.runtime.getModels(entry.provider.id))
  }

  async getModels(providerId: string): Promise<ModelDescriptor[]> {
    return this.runtime.getModels(providerId)
  }

  getModelDescriptor(selection: ModelSelection): ModelDescriptor | undefined {
    return this.runtime.getModelDescriptor(selection)
  }

  getDefaultSelection(): ModelSelection | undefined {
    return this.defaultSelection
  }

  getModelFingerprint(selection: ModelSelection): string | undefined {
    const model = this.runtime.getModel(selection)
    const descriptor = this.runtime.getModelDescriptor(selection)
    if (model === undefined || descriptor === undefined) return undefined
    return JSON.stringify({
      descriptor,
      baseUrl: model.baseUrl,
      providerName: model.provider,
    })
  }

  streamSimple(
    selection: ModelSelection,
    context: Context,
    options?: SimpleStreamOptions,
  ): AssistantMessageEventStream {
    const model = this.runtime.getModel(selection)
    if (model === undefined) throw new Error('Selected model is not available')
    const ark = selection.providerId === 'volcengine-ark'
      || model.baseUrl.includes('ark.cn-beijing.volces.com')
    if (!ark) return this.runtime.streamSimple(selection, context, options)

    const originalOnPayload = options?.onPayload
    return this.runtime.streamSimple(selection, context, {
      ...options,
      cacheRetention: 'none',
      onPayload: async (payload, selectedModel) => {
        const transformed = originalOnPayload === undefined
          ? payload
          : await originalOnPayload(payload, selectedModel)
        if (!isRecord(transformed)) return transformed
        const sanitized = { ...transformed }
        delete sanitized.prompt_cache_key
        delete sanitized.prompt_cache_retention
        delete sanitized.prompt_cache_options
        delete sanitized.store
        return sanitized
      },
    })
  }

  async testModel(selection: ModelSelection): Promise<ModelTestResult> {
    return testModelSelection(
      (entry) => this.runtime.getModel(entry),
      (model, context, options) => this.runtime.streamSimple(
        { providerId: model.provider, modelId: model.id },
        context,
        options,
      ),
      selection,
    )
  }

  async testCustomProvider(input: CustomProviderTestInput): Promise<ModelTestResult> {
    const provider = normalizeCustomProvider(input.provider)
    const credentials = new InMemoryCredentialStore()
    const apiKey = input.apiKey?.trim()
    const savedCredential = await this.credentials.read(provider.id)
    const credential = apiKey !== undefined && apiKey.length > 0
      ? { type: 'api_key' as const, key: apiKey }
      : savedCredential
    if (credential !== undefined) {
      await credentials.modify(provider.id, async () => credential)
    }
    const models = createCustomProviderModels(provider, credentials)
    const result = await testModelSelection(
      (selection) => models.getModel(selection.providerId, selection.modelId),
      (model, context, options) => models.streamSimple(model, context, options),
      { providerId: provider.id, modelId: input.modelId },
    )
    return {
      ...result,
      providerName: provider.name,
      protocol: provider.api,
      baseUrl: provider.baseUrl,
      modelId: input.modelId,
    }
  }

  async saveCredential(providerId: string, apiKey: string): Promise<ModelConfigSnapshot> {
    const provider = this.runtime.getProviders().find((entry) => entry.id === providerId)
    if (provider === undefined) throw new Error(`Unknown provider: ${providerId}`)
    if (apiKey.trim().length === 0) throw new Error('API key is required')

    await this.credentials.modify(providerId, async () => ({
      type: 'api_key',
      key: apiKey.trim(),
    }))
    return this.getSnapshot()
  }

  async deleteCredential(providerId: string): Promise<ModelConfigSnapshot> {
    await this.credentials.delete(providerId)
    return this.getSnapshot()
  }

  async setDefault(input: SetDefaultModelInput): Promise<ModelConfigSnapshot> {
    const selection: ModelSelection = {
      providerId: input.providerId,
      modelId: input.modelId,
    }
    const descriptor = this.runtime.getModelDescriptor(selection)
    if (descriptor === undefined) throw new Error('Selected model is not available')
    const reasoningEffort = resolveReasoningEffort(
      input.reasoningEffort,
      descriptor.reasoningEfforts,
    )
    await this.settings.setDefault(selection, reasoningEffort)
    return this.getSnapshot()
  }

  async saveCustomProvider(config: CustomProviderConfig): Promise<ModelConfigSnapshot> {
    const normalized = normalizeCustomProvider(config)
    const current = await this.settings.read()
    if (this.runtime.getProviders().some((provider) => provider.id === normalized.id && !current.customProviders.some((entry) => entry.id === normalized.id))) {
      throw new Error('Custom provider ID conflicts with a built-in provider')
    }
    const next = await this.settings.upsertCustomProvider(normalized)
    this.runtime.replaceCustomProviders(next.customProviders)
    return this.getSnapshot()
  }

  async deleteCustomProvider(providerId: string): Promise<ModelConfigSnapshot> {
    const next = await this.settings.deleteCustomProvider(providerId)
    this.runtime.replaceCustomProviders(next.customProviders)
    await this.credentials.delete(providerId).catch(() => undefined)
    return this.getSnapshot()
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeCustomProvider(config: CustomProviderConfig): CustomProviderConfig {
  let baseUrl = config.baseUrl.trim().replace(/\/+$/, '')
  if (config.api === 'openai-responses') baseUrl = baseUrl.replace(/\/responses$/, '')
  if (config.api === 'openai-completions') baseUrl = baseUrl.replace(/\/chat\/completions$/, '')
  return { ...config, baseUrl }
}

async function testModelSelection(
  getModel: (selection: ModelSelection) => Model<Api> | undefined,
  streamSimple: (
    model: Model<Api>,
    context: Context,
    options?: SimpleStreamOptions,
  ) => AssistantMessageEventStream,
  selection: ModelSelection,
): Promise<ModelTestResult> {
  const startedAt = Date.now()
  try {
    const model = getModel(selection)
    if (model === undefined) {
      throw new Error(`Model "${selection.modelId}" is not available for "${selection.providerId}"`)
    }
    const signal = AbortSignal.timeout(45_000)
    const stream = streamSimple(model, normalizeContext({
      messages: [{
        role: 'user',
        content: 'Reply with exactly: OK',
        timestamp: Date.now(),
      }],
    }), {
      maxTokens: 64,
      cacheRetention: 'none',
      signal,
    })
    let text = ''
    for await (const event of stream) {
      if (event.type === 'text_delta') text += event.delta
      if (event.type === 'error') {
        const detail = event.error.errorMessage ?? 'Model request failed'
        throw new ModelConnectionError(classifyConnectionError(detail), detail)
      }
    }
    return {
      ok: true,
      latencyMs: Date.now() - startedAt,
      text: text.trim() || 'Connected',
    }
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : String(error)
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      error: rawMessage,
      errorKind: error instanceof ModelConnectionError
        ? error.kind
        : classifyConnectionError(rawMessage),
    }
  }
}

type ConnectionErrorKind = NonNullable<ModelTestResult['errorKind']>

class ModelConnectionError extends Error {
  constructor(readonly kind: ConnectionErrorKind, message: string) {
    super(message)
  }
}

function classifyConnectionError(message: string): ConnectionErrorKind {
  const text = message.toLowerCase()
  if (/timed?\s*out|timeout|aborterror|aborted/.test(text)) return 'timeout'
  if (/econnrefused|enotfound|eai_again|fetch failed|socket hang up|getaddrinfo/.test(text)) {
    return 'network'
  }
  if (/\b(401|403)\b|unauthori[sz]ed|forbidden|invalid.*(api[_ ]?key|token)|authentication/.test(text)) {
    return 'authentication'
  }
  if (/\b(404|405)\b|not found|invalid url|unknown endpoint/.test(text)) return 'endpoint'
  if (/model.*(not found|does not exist|unsupported|unavailable|is not available)|no such model/.test(text)) {
    return 'model'
  }
  return 'provider'
}
