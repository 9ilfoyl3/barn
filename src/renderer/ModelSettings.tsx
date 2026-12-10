import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Check,
  ChevronLeft,
  KeyRound,
  Pencil,
  Plus,
  PlugZap,
  Sparkles,
  Trash2,
} from 'lucide-react'
import { TooltipButton } from './components/TooltipButton'
import { Input } from './components/Input'
import {
  Alert,
  AlertContent,
  AlertDescription,
  AlertIcon,
  AlertTitle,
} from './components/beui/components/motion/alert'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './components/beui/components/motion/select'
import { notifySuccess, useErrorToast } from './notifications'
import {
  REASONING_EFFORTS,
  resolveReasoningEffort,
  type CustomProviderApi,
  type CustomModelConfig,
  type CustomProviderConfig,
  type ModelConfigSnapshot,
  type ModelDescriptor,
  type ModelInput,
  type ModelProviderSummary,
  type ModelTestResult,
  type ReasoningEffort,
} from '../shared/models'
import { Button } from './components/Button'
import { ProviderIcon } from './icons/ProviderIcon'

interface ModelSettingsProps {
  snapshot: ModelConfigSnapshot | undefined
  onSnapshot(value: ModelConfigSnapshot): void
  onClose?: () => void
  embedded?: boolean
}

type ModelPageStep = 'overview' | 'providers' | 'connect' | 'custom'

export function ModelSettings({ snapshot, onSnapshot }: ModelSettingsProps) {
  const { t } = useTranslation()
  const [step, setStep] = useState<ModelPageStep>('overview')
  const [configuredModels, setConfiguredModels] = useState<ModelDescriptor[]>([])
  const [selectedProviderId, setSelectedProviderId] = useState<string>()
  const [apiKey, setApiKey] = useState('')
  const [busyAction, setBusyAction] = useState<'connect' | 'remove' | 'default' | 'effort'>()
  const busy = busyAction !== undefined
  const [error, setError] = useState<string>()
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort | undefined>(snapshot?.defaultReasoningEffort)

  useErrorToast(error)

  useEffect(() => {
    let active = true
    void window.barn.models.getConfiguredModels()
      .then((models) => { if (active) setConfiguredModels(models) })
      .catch((reason: unknown) => { if (active) setError(errorMessage(reason, t)) })
    return () => { active = false }
  }, [snapshot, t])

  useEffect(() => {
    setReasoningEffort(snapshot?.defaultReasoningEffort)
  }, [snapshot?.defaultReasoningEffort])

  const providers = snapshot?.providers ?? []
  const selectedProvider = providers.find((provider) => provider.id === selectedProviderId)
  const selectedModel = configuredModels.find((model) =>
    model.providerId === snapshot?.defaultModel?.providerId && model.id === snapshot?.defaultModel?.modelId)
  const providerGroups = useMemo(() => groupProviders(providers), [providers])

  async function chooseDefault(model: ModelDescriptor): Promise<void> {
    setBusyAction('default')
    setError(undefined)
    try {
      const effort = model.providerId === snapshot?.defaultModel?.providerId && model.id === snapshot?.defaultModel?.modelId
        ? reasoningEffort
        : undefined
      const next = await window.barn.models.setDefault({
        providerId: model.providerId,
        modelId: model.id,
        reasoningEffort: resolveReasoningEffort(effort, model.reasoningEfforts),
      })
      onSnapshot(next)
      setReasoningEffort(next.defaultReasoningEffort)
      notifySuccess(t('settings.defaultModelSaved'))
    } catch (reason) {
      setError(errorMessage(reason, t))
    } finally {
      setBusyAction(undefined)
    }
  }

  async function saveEffort(effort: ReasoningEffort): Promise<void> {
    if (snapshot?.defaultModel === undefined) return
    setReasoningEffort(effort)
    setBusyAction('effort')
    setError(undefined)
    try {
      onSnapshot(await window.barn.models.setDefault({ ...snapshot.defaultModel, reasoningEffort: effort }))
    } catch (reason) {
      setError(errorMessage(reason, t))
    } finally {
      setBusyAction(undefined)
    }
  }

  async function connectProvider(): Promise<void> {
    if (selectedProvider === undefined || apiKey.trim().length === 0) return
    setBusyAction('connect')
    setError(undefined)
    try {
      onSnapshot(await window.barn.models.saveCredential({ providerId: selectedProvider.id, apiKey }))
      setApiKey('')
      setStep('overview')
      setSelectedProviderId(undefined)
      notifySuccess(t('settings.providerConnected', { name: selectedProvider.name }))
    } catch (reason) {
      setError(errorMessage(reason, t))
    } finally {
      setBusyAction(undefined)
    }
  }

  async function removeCredential(provider: ModelProviderSummary): Promise<void> {
    setBusyAction('remove')
    setError(undefined)
    try {
      onSnapshot(await window.barn.models.deleteCredential(provider.id))
      notifySuccess(t('settings.credentialRemoved'))
    } catch (reason) {
      setError(errorMessage(reason, t))
    } finally {
      setBusyAction(undefined)
    }
  }

  function openProvider(provider: ModelProviderSummary): void {
    setSelectedProviderId(provider.id)
    setApiKey('')
    setError(undefined)
    if (provider.kind === 'custom') {
      setStep('custom')
    } else {
      setStep('connect')
    }
  }

  if (step === 'custom') {
    const provider = selectedProvider?.kind === 'custom' ? selectedProvider : undefined
    return (
      <div className="model-settings-page model-settings-wizard">
        <CustomProviderForm
          key={provider?.id ?? 'new-provider'}
          mode={provider === undefined ? 'create' : 'edit'}
          initialProvider={provider === undefined ? undefined : providerConfigFrom(provider.id, snapshot, configuredModels)}
          providerConfigured={provider?.configured ?? false}
          initialDefaultModelId={snapshot?.defaultModel?.providerId === provider?.id
            ? snapshot?.defaultModel?.modelId
            : undefined}
          onCancel={() => {
            setSelectedProviderId(undefined)
            setStep('providers')
          }}
          onSaved={(next) => {
            onSnapshot(next)
            setSelectedProviderId(undefined)
            setStep('overview')
            notifySuccess(t('settings.providerSaved'))
          }}
        />
      </div>
    )
  }

  if (step === 'connect' && selectedProvider !== undefined) {
    return (
      <div className="model-settings-page model-settings-wizard">
        <Button className="model-wizard-back" type="button" onClick={() => setStep('providers')}>
          <ChevronLeft size={15} aria-hidden="true" />{t('settings.chooseProvider')}
        </Button>
        <header className="model-wizard-heading">
          <h1>{t('settings.connectProvider', { name: selectedProvider.name })}</h1>
          <p>{t('settings.connectProviderDescription')}</p>
        </header>
        <section className="model-connect-card">
          <div className="model-connect-copy">
            <strong>{t('settings.apiKey')}</strong>
            <span>{t('settings.apiKeyStoredLocally')}</span>
          </div>
          <Input
            type="password"
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            placeholder={selectedProvider.configured ? t('settings.replaceStoredKey') : t('settings.enterProviderKey')}
            autoComplete="off"
            aria-label={t('settings.apiKey')}
            density="compact"
          />
          {selectedProvider.configured && (
            <div className="model-connect-existing">
              <span>{selectedProvider.authSource ?? t('settings.configured')}</span>
              <Button
                type="button"
                disabled={busy}
                state={busyAction === 'remove' ? 'loading' : 'idle'}
                loadingText={t('common.saving')}
                onClick={() => void removeCredential(selectedProvider)}
              >
                <Trash2 size={13} aria-hidden="true" />{t('settings.removeKey')}
              </Button>
            </div>
          )}
        </section>
        <div className="model-wizard-actions">
          <Button
            className="primary-button"
            type="button"
            disabled={apiKey.trim().length === 0 || busy}
            state={busyAction === 'connect' ? 'loading' : 'idle'}
            loadingText={t('settings.connecting')}
            icon={<KeyRound size={14} aria-hidden="true" />}
            onClick={() => void connectProvider()}
          >
            {t('settings.connect')}
          </Button>
        </div>
      </div>
    )
  }

  if (step === 'providers') {
    return (
      <div className="model-settings-page model-settings-wizard">
        <Button className="model-wizard-back" type="button" onClick={() => setStep('overview')}>
          <ChevronLeft size={15} aria-hidden="true" />{t('settings.modelsAndApi')}
        </Button>
        <header className="model-wizard-heading">
          <h1>{t('settings.chooseProvider')}</h1>
          <p>{t('settings.chooseProviderDescription')}</p>
        </header>
        <div className="provider-choice-groups">
          {providerGroups.map((group) => (
            <section className="provider-choice-group" key={group.id}>
              <h3>{t(group.labelKey)}</h3>
              <div className="provider-choice-grid">
                {group.providers.map((provider) => (
                  <Button type="button" key={provider.id} aria-label={provider.name} onClick={() => openProvider(provider)}>
                    <ProviderIcon providerId={provider.id} name={provider.name} size={30} />
                    <span>{provider.name}</span>
                    {provider.configured && <Check size={14} aria-label={t('settings.configured')} />}
                  </Button>
                ))}
                {group.id === 'local' && (
                  <Button type="button" onClick={() => setStep('custom')}>
                    <span className="provider-choice-mark"><Plus size={18} aria-hidden="true" /></span>
                    <span>{t('settings.customProvider')}</span>
                  </Button>
                )}
              </div>
            </section>
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className="model-settings-page model-settings-wizard">
      <header className="model-wizard-heading model-overview-heading">
        <h1>{t('settings.modelsAndApi')}</h1>
      </header>
      <div className="settings-groups model-overview-groups">
        <section className="settings-group">
          <h2>{t('settings.agentGroup')}</h2>
          <div className="settings-card">
            <div className="settings-row">
              <div className="settings-row-copy">
                <h3>{t('settings.defaultModel')}</h3>
                <p>{t('settings.defaultModelDescription')}</p>
              </div>
              <div className="settings-row-control">
                <Select
                  value={snapshot?.defaultModel === undefined ? '' : `${snapshot.defaultModel.providerId}:${snapshot.defaultModel.modelId}`}
                  onValueChange={(value) => {
                    const model = configuredModels.find((entry) => `${entry.providerId}:${entry.id}` === value)
                    if (model !== undefined) void chooseDefault(model)
                  }}
                  disabled={configuredModels.length === 0}
                  className="model-select-root model-default-select"
                >
                  <SelectTrigger className="settings-select beui-select-trigger" ariaLabel={t('settings.defaultModel')}>
                    <SelectValue placeholder={t('settings.notSelected')} />
                  </SelectTrigger>
                  <SelectContent>
                    {snapshot?.defaultModel === undefined && <SelectItem value="" disabled>{t('settings.notSelected')}</SelectItem>}
                    {configuredModels.map((model) => (
                      <SelectItem key={`${model.providerId}:${model.id}`} value={`${model.providerId}:${model.id}`}>
                        {model.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="settings-row">
              <div className="settings-row-copy">
                <h3>{t('settings.reasoningEffort')}</h3>
                <p>{t('settings.reasoningEffortDescription')}</p>
              </div>
              <div className="settings-row-control">
                <Select
                  value={reasoningEffort ?? ''}
                  onValueChange={(value) => void saveEffort(value as ReasoningEffort)}
                  disabled={selectedModel?.reasoning !== true}
                  className="model-select-root"
                >
                  <SelectTrigger className="settings-select beui-select-trigger" ariaLabel={t('settings.reasoningEffort')}>
                    <SelectValue placeholder={t('settings.notSupported')} />
                  </SelectTrigger>
                  <SelectContent>
                    {selectedModel?.reasoning !== true && <SelectItem value="" disabled>{t('settings.notSupported')}</SelectItem>}
                    {selectedModel?.reasoningEfforts.map((effort) => (
                      <SelectItem key={effort} value={effort}>{t(`settings.efforts.${effort}`)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="settings-row">
              <div className="settings-row-copy">
                <h3>{t('settings.runLocation')}</h3>
                <p>{t('settings.runLocationDescription')}</p>
              </div>
              <div className="settings-row-control"><span className="settings-static-value">{t('settings.localDevice')}</span></div>
            </div>
          </div>
        </section>

        <section className="settings-group">
          <div className="model-library-heading">
            <h2>{t('settings.configuredModels')}</h2>
            {configuredModels.length > 0 && (
              <Button className="settings-action-button" type="button" onClick={() => setStep('providers')}>
                <Plus size={14} aria-hidden="true" />{t('settings.addProvider')}
              </Button>
            )}
          </div>
          <div className="settings-card model-library-card">
            {configuredModels.length === 0 ? (
              <div className="model-library-empty">
                <Sparkles size={18} aria-hidden="true" />
                <div>
                  <strong>{t('settings.noConfiguredModels')}</strong>
                  <p>{t('settings.noConfiguredModelsDescription')}</p>
                </div>
                <Button className="settings-action-button" type="button" onClick={() => setStep('providers')}>
                  <Plus size={14} aria-hidden="true" />{t('settings.addProvider')}
                </Button>
              </div>
            ) : configuredModels.map((model) => {
              const active = model.providerId === snapshot?.defaultModel?.providerId && model.id === snapshot?.defaultModel?.modelId
              const provider = providers.find((entry) => entry.id === model.providerId)
              return (
                <div className="model-library-row" key={`${model.providerId}:${model.id}`}>
                  <ProviderIcon providerId={model.providerId} name={provider?.name ?? model.providerId} size={30} />
                  <div>
                    <strong>{model.name}</strong>
                    <p>{provider?.name ?? model.providerId}</p>
                  </div>
                  <span className="model-library-facts">{formatContext(model.contextWindow)}</span>
                  <div className="model-library-actions">
                    {active
                      ? <span className="model-default-badge"><Check size={13} aria-hidden="true" />{t('settings.defaultModel')}</span>
                      : (
                        <Button
                          className="settings-action-button"
                          type="button"
                          disabled={busy}
                          state={busyAction === 'default' ? 'loading' : 'idle'}
                          loadingText={t('settings.useModel')}
                          onClick={() => void chooseDefault(model)}
                        >
                          {t('settings.useModel')}
                        </Button>
                      )}
                    {provider !== undefined && (
                      <Button
                        className="settings-action-button model-edit-button"
                        type="button"
                        disabled={busy}
                        aria-label={`${t('settings.editModelConfig')}: ${model.name}`}
                        onClick={() => openProvider(provider)}
                      >
                        <Pencil size={13} aria-hidden="true" />
                        {t('settings.editModelConfig')}
                      </Button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </section>
      </div>
    </div>
  )
}

type ProviderGroupLabelKey =
  | 'settings.providerGroupLocal'
  | 'settings.providerGroupMainstream'
  | 'settings.providerGroupChina'
  | 'settings.providerGroupAggregators'
  | 'settings.providerGroupCloud'
  | 'settings.providerGroupOther'

interface ProviderGroup {
  id: string
  labelKey: ProviderGroupLabelKey
  providers: ModelProviderSummary[]
}

function groupProviders(providers: ModelProviderSummary[]): ProviderGroup[] {
  const groups: ProviderGroup[] = [
    { id: 'local', labelKey: 'settings.providerGroupLocal', providers: [] },
    { id: 'mainstream', labelKey: 'settings.providerGroupMainstream', providers: [] },
    { id: 'china', labelKey: 'settings.providerGroupChina', providers: [] },
    { id: 'aggregators', labelKey: 'settings.providerGroupAggregators', providers: [] },
    { id: 'cloud', labelKey: 'settings.providerGroupCloud', providers: [] },
    { id: 'other', labelKey: 'settings.providerGroupOther', providers: [] },
  ]
  const byId = new Map(groups.map((group) => [group.id, group]))
  for (const provider of providers) {
    const id = provider.id.toLowerCase()
    const name = provider.name.toLowerCase()
    const group = provider.kind === 'custom' || id.includes('ollama')
      ? 'local'
      : /openai|anthropic|google|gemini|xai|mistral/.test(id)
        ? 'mainstream'
        : /deepseek|qwen|kimi|moonshot|zai|minimax|ant|baichuan|volcengine/.test(id) || /deepseek|qwen|kimi|moonshot|智谱|minimax|火山/.test(name)
          ? 'china'
          : /openrouter|github|vercel|cloudflare|opencode/.test(id)
            ? 'aggregators'
            : /azure|aws|bedrock|vertex/.test(id)
              ? 'cloud'
              : 'other'
    byId.get(group)?.providers.push(provider)
  }
  return groups.filter((group) => group.providers.length > 0 || group.id === 'local')
}

interface CustomProviderFormProps {
  mode: 'create' | 'edit'
  initialProvider?: CustomProviderConfig | undefined
  providerConfigured: boolean
  initialDefaultModelId?: string | undefined
  onCancel(): void
  onSaved(snapshot: ModelConfigSnapshot, providerId: string): void
}

interface EditableModel {
  key: string
  id: string
  name: string
  contextWindow: string
  maxTokens: string
  reasoning: boolean
  reasoningEfforts: ReasoningEffort[]
  input: ModelInput[]
}

const ARK_PRESET = {
  id: 'volcengine-ark',
  name: 'Volcengine Ark',
  baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
  api: 'openai-responses' as CustomProviderApi,
  modelId: 'deepseek-v4-1-flash-261017',
  modelName: 'DeepSeek V4.1 Flash',
  contextWindow: '262144',
  maxTokens: '32768',
}

function CustomProviderForm({
  mode,
  initialProvider,
  providerConfigured,
  initialDefaultModelId,
  onCancel,
  onSaved,
}: CustomProviderFormProps) {
  const { t } = useTranslation()
  const initialModels = initialProvider?.models ?? []
  const [id, setId] = useState(initialProvider?.id ?? '')
  const [name, setName] = useState(initialProvider?.name ?? '')
  const [baseUrl, setBaseUrl] = useState(initialProvider?.baseUrl ?? '')
  const [api, setApi] = useState<CustomProviderApi>(initialProvider?.api ?? 'openai-responses')
  const [draftModels, setDraftModels] = useState<EditableModel[]>(() => initialModels.map(toEditableModel))
  const [defaultModelId, setDefaultModelId] = useState(
    initialDefaultModelId ?? initialModels[0]?.id ?? '',
  )
  const [apiKey, setApiKey] = useState('')
  const [makeDefault, setMakeDefault] = useState(initialDefaultModelId !== undefined || initialProvider === undefined)
  const [busyAction, setBusyAction] = useState<'save' | 'test'>()
  const [error, setError] = useState<string>()
  const [testResult, setTestResult] = useState<ModelTestResult>()

  useErrorToast(error)

  const modelsValid = draftModels.length > 0 && draftModels.every((model) => {
    return model.id.trim().length > 0
      && model.name.trim().length > 0
      && Number(model.contextWindow) > 0
      && Number(model.maxTokens) > 0
      && model.input.length > 0
      && (!model.reasoning || model.reasoningEfforts.length > 0)
  })
  const busy = busyAction !== undefined
  const canSave = !busy
    && name.trim().length > 0
    && baseUrl.trim().length > 0
    && modelsValid
  const canTest = !busy
    && baseUrl.trim().length > 0
    && modelsValid
    && (providerConfigured || apiKey.trim().length > 0)

  async function save(): Promise<void> {
    setBusyAction('save')
    setError(undefined)
    try {
      const { providerId, models, selectedModelId } = draftProvider()

      let snapshot = await window.barn.models.saveCustomProvider({
        id: providerId,
        name: name.trim(),
        baseUrl: baseUrl.trim(),
        api,
        models,
      })
      if (apiKey.trim().length > 0) {
        snapshot = await window.barn.models.saveCredential({ providerId, apiKey })
      }
      const defaultStillExists = initialDefaultModelId === undefined
        || models.some((model) => model.id === initialDefaultModelId)
      if (makeDefault || !defaultStillExists) {
        const selectedModel = models.find((model) => model.id === selectedModelId)
        snapshot = await window.barn.models.setDefault({
          providerId,
          modelId: selectedModelId,
          reasoningEffort: resolveReasoningEffort(undefined, selectedModel?.reasoningEfforts ?? []),
        })
      }
      onSaved(snapshot, providerId)
    } catch (reason) {
      setError(errorMessage(reason, t))
    } finally {
      setBusyAction(undefined)
    }
  }

  async function testConnection(): Promise<void> {
    setBusyAction('test')
    setError(undefined)
    setTestResult(undefined)
    try {
      const { providerId, models, selectedModelId } = draftProvider()
      const result = await window.barn.models.testCustomProvider({
        provider: {
          id: providerId,
          name: name.trim() || providerId,
          baseUrl: baseUrl.trim(),
          api,
          models,
        },
        ...(apiKey.trim().length > 0 ? { apiKey } : {}),
        modelId: selectedModelId,
      })
      setTestResult(result)
    } catch (reason) {
      setError(errorMessage(reason, t))
    } finally {
      setBusyAction(undefined)
    }
  }

  function draftProvider(): {
    providerId: string
    models: CustomModelConfig[]
    selectedModelId: string
  } {
    const providerId = mode === 'edit' ? initialProvider?.id : (id.trim() || slugify(name))
    if (providerId === undefined) throw new Error(t('settings.providerIdRequired'))
    const models: CustomModelConfig[] = draftModels.map((model) => ({
      id: model.id.trim(),
      name: model.name.trim() || model.id.trim(),
      contextWindow: Number(model.contextWindow),
      maxTokens: Number(model.maxTokens),
      reasoning: model.reasoning,
      reasoningEfforts: model.reasoning ? model.reasoningEfforts : [],
      input: model.input,
    }))
    const selectedModelId = models.some((model) => model.id === defaultModelId)
      ? defaultModelId
      : models[0]?.id
    if (selectedModelId === undefined) throw new Error(t('settings.atLeastOneModel'))
    return { providerId, models, selectedModelId }
  }

  function applyArkPreset(): void {
    setId(ARK_PRESET.id)
    setName(ARK_PRESET.name)
    setBaseUrl(ARK_PRESET.baseUrl)
    setApi(ARK_PRESET.api)
    const model = toEditableModel({
      id: ARK_PRESET.modelId,
      name: ARK_PRESET.modelName,
      contextWindow: Number(ARK_PRESET.contextWindow),
      maxTokens: Number(ARK_PRESET.maxTokens),
      reasoning: false,
      reasoningEfforts: [],
      input: ['text'],
    })
    setDraftModels([model])
    setDefaultModelId(model.id)
  }

  function addModel(): void {
    const model = toEditableModel({
      id: '',
      name: '',
      contextWindow: 128_000,
      maxTokens: 32_000,
      reasoning: false,
      reasoningEfforts: [],
      input: ['text'],
    })
    setDraftModels((current) => [...current, model])
    if (defaultModelId.length === 0) setDefaultModelId(model.id)
  }

  function updateModel(key: string, patch: Partial<EditableModel>): void {
    const previous = draftModels.find((model) => model.key === key)
    setDraftModels((current) => current.map((model) => model.key === key
      ? { ...model, ...patch }
      : model))
    if (patch.id !== undefined && previous?.id === defaultModelId) {
      setDefaultModelId(patch.id)
    }
  }

  function removeModel(key: string): void {
    if (draftModels.length <= 1) return
    const removed = draftModels.find((model) => model.key === key)
    const next = draftModels.filter((model) => model.key !== key)
    setDraftModels(next)
    if (removed?.id === defaultModelId) setDefaultModelId(next[0]?.id ?? '')
  }

  function toggleReasoningEffort(key: string, effort: ReasoningEffort): void {
    setDraftModels((current) => current.map((model) => {
      if (model.key !== key) return model
      const reasoningEfforts = model.reasoningEfforts.includes(effort)
        ? model.reasoningEfforts.filter((entry) => entry !== effort)
        : [...model.reasoningEfforts, effort]
      return { ...model, reasoningEfforts }
    }))
  }

  function toggleInput(key: string, value: ModelInput): void {
    setDraftModels((current) => current.map((model) => {
      if (model.key !== key) return model
      const input = model.input.includes(value)
        ? model.input.length === 1 ? model.input : model.input.filter((entry) => entry !== value)
        : [...model.input, value]
      return { ...model, input }
    }))
  }

  return (
    <div className="custom-provider-form">
      <div className="custom-provider-scroll">
        <Button className="back-button" type="button" onClick={onCancel}>
          <ChevronLeft size={15} />
          {t('settings.providers')}
        </Button>
        <div className="form-heading">
          <span>{mode === 'edit' ? t('settings.providerConfiguration') : t('settings.providerSetup')}</span>
          <h3>{mode === 'edit' ? t('settings.editProviderTitle', { name: initialProvider?.name ?? t('settings.customProvider') }) : t('settings.addProviderTitle')}</h3>
        </div>
        {mode === 'create' && (
          <Button className="preset-card ark" type="button" onClick={applyArkPreset}>
            <span>{t('settings.quickSetup')}</span>
            <strong>Volcengine Ark</strong>
            <small>Responses API · DeepSeek V4.1 Flash</small>
          </Button>
        )}
        <div className="form-grid">
          <label>
            <span>{t('settings.providerId')}</span>
            <Input
              value={id}
              readOnly={mode === 'edit'}
              onChange={(event) => setId(event.target.value)}
              placeholder="acme-gateway"
              density="compact"
            />
          </label>
          <label>
            <span>{t('settings.displayName')}</span>
            <Input value={name} onChange={(event) => setName(event.target.value)} placeholder="Acme Gateway" density="compact" />
          </label>
          <label className="span-two">
            <span>{t('settings.baseUrl')}</span>
            <Input type="url" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://gateway.example/v1" density="compact" />
          </label>
          <label className="span-two">
            <span>{t('settings.protocol')}</span>
            <Select value={api} className="model-select-root" onValueChange={(value) => setApi(value as CustomProviderApi)}>
              <SelectTrigger className="settings-select beui-select-trigger" ariaLabel={t('settings.protocol')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="openai-completions">OpenAI Chat Completions</SelectItem>
                <SelectItem value="openai-responses">OpenAI Responses</SelectItem>
                <SelectItem value="anthropic-messages">Anthropic Messages</SelectItem>
              </SelectContent>
            </Select>
          </label>
          <label className="span-two">
            <span>{t('settings.apiKey')}</span>
            <Input
              type="password"
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              placeholder={providerConfigured ? t('settings.leaveBlankForStoredKey') : t('settings.pasteProviderKey')}
              autoComplete="off"
              density="compact"
            />
          </label>
        </div>
        <div className="model-editor-heading">
          <div>
            <span>{t('settings.modelConfiguration')}</span>
            <strong>{t('common.models', { count: draftModels.length })}</strong>
          </div>
          <Button className="secondary-button compact" type="button" onClick={addModel}>
            <Plus size={13} />
            {t('settings.addModel')}
          </Button>
        </div>

        <div className="model-editor-list">
          {draftModels.map((model, index) => (
            <section className="model-editor-card" key={model.key}>
              <div className="model-editor-card-header">
                <span>{t('settings.modelNumber', { number: index + 1 })}</span>
                <TooltipButton
                  className="icon-button danger"
                  label={t('settings.removeModel')}
                  disabled={draftModels.length <= 1}
                  onClick={() => removeModel(model.key)}
                >
                  <Trash2 size={14} />
                </TooltipButton>
              </div>
              <div className="model-editor-grid">
                <label>
                  <span>{t('settings.modelId')}</span>
                  <Input value={model.id} onChange={(event) => updateModel(model.key, { id: event.target.value })} placeholder="model-id" density="compact" />
                </label>
                <label>
                  <span>{t('settings.modelName')}</span>
                  <Input value={model.name} onChange={(event) => updateModel(model.key, { name: event.target.value })} placeholder={t('settings.modelName')} density="compact" />
                </label>
                <label>
                  <span>{t('settings.contextWindow')}</span>
                  <Input inputMode="numeric" value={model.contextWindow} onChange={(event) => updateModel(model.key, { contextWindow: event.target.value })} density="compact" />
                </label>
                <label>
                  <span>{t('settings.maxOutput')}</span>
                  <Input inputMode="numeric" value={model.maxTokens} onChange={(event) => updateModel(model.key, { maxTokens: event.target.value })} density="compact" />
                </label>
                <div className="option-row span-two">
                  <label className="check-row">
                    <input
                      type="checkbox"
                      checked={model.reasoning}
                      onChange={(event) => updateModel(model.key, {
                        reasoning: event.target.checked,
                        reasoningEfforts: event.target.checked
                          ? model.reasoningEfforts.length > 0
                            ? model.reasoningEfforts
                            : ['low', 'medium', 'high']
                          : [],
                      })}
                    />
                    {t('settings.reasoningModel')}
                  </label>
                  <label className="check-row">
                    <input type="checkbox" checked={model.input.includes('image')} onChange={() => toggleInput(model.key, 'image')} />
                    {t('settings.imageInput')}
                  </label>
                </div>
                {model.reasoning && (
                  <div className="effort-config span-two">
                    <span>{t('settings.supportedEfforts')}</span>
                    <div className="effort-config-options">
                      {REASONING_EFFORTS.map((effort) => {
                        const active = model.reasoningEfforts.includes(effort)
                        return (
                          <Button
                            className={active ? 'effort-config-option active' : 'effort-config-option'}
                            type="button"
                            key={effort}
                            aria-pressed={active}
                            onClick={() => toggleReasoningEffort(model.key, effort)}
                          >
                            <span />
                            {t(`settings.efforts.${effort}`)}
                          </Button>
                        )
                      })}
                    </div>
                  </div>
                )}
              </div>
            </section>
          ))}
        </div>

        <div className="form-grid">
          <label className="span-two">
            <span>{t('settings.defaultModel')}</span>
            <Select value={defaultModelId} className="model-select-root" onValueChange={setDefaultModelId}>
              <SelectTrigger className="settings-select beui-select-trigger" ariaLabel={t('settings.defaultModel')}>
                <SelectValue placeholder={t('settings.chooseModel')} />
              </SelectTrigger>
              <SelectContent>
                {draftModels.map((model) => (
                  <SelectItem value={model.id} key={model.key} disabled={model.id.trim().length === 0}>
                    {model.name || model.id || t('settings.unnamedModel')}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
          <div className="span-two option-row">
            <label className="check-row">
              <input type="checkbox" checked={makeDefault} onChange={(event) => setMakeDefault(event.target.checked)} />
              {t('settings.useAsDefault')}
            </label>
          </div>
        </div>
        {testResult !== undefined && (
          <div className="custom-provider-result">
            <Alert variant={testResult.ok ? 'success' : 'destructive'}>
              <AlertIcon />
              <AlertContent>
                <AlertTitle>
                  {testResult.ok
                    ? t('settings.connectionSucceeded', { latency: testResult.latencyMs })
                    : t(`settings.connectionErrorKinds.${testResult.errorKind ?? 'provider'}`)}
                </AlertTitle>
                <AlertDescription>
                  {t('settings.connectionTarget', {
                    protocol: protocolLabel(testResult.protocol ?? api),
                    baseUrl: testResult.baseUrl ?? baseUrl.trim(),
                    modelId: testResult.modelId ?? defaultModelId,
                  })}
                </AlertDescription>
              </AlertContent>
            </Alert>
          </div>
        )}
      </div>
      <div className="form-actions">
        <div className="form-actions-content">
          <Button className="secondary-button" type="button" onClick={onCancel}>{t('common.cancel')}</Button>
          <Button
            className="secondary-button"
            type="button"
            disabled={!canTest}
            state={busyAction === 'test' ? 'loading' : 'idle'}
            loadingText={t('settings.testingConnection')}
            icon={<PlugZap size={14} aria-hidden="true" />}
            onClick={() => void testConnection()}
          >{t('settings.testConnection')}</Button>
          <Button
            className="primary-button"
            type="button"
            disabled={!canSave}
            state={busyAction === 'save' ? 'loading' : 'idle'}
            loadingText={t('settings.configuring')}
            onClick={() => void save()}
          >
            {mode === 'edit' ? t('settings.saveChanges') : t('settings.save')}
          </Button>
        </div>
      </div>
    </div>
  )
}

function toEditableModel(model: CustomModelConfig): EditableModel {
  return {
    key: `${model.id}:${Math.random().toString(36).slice(2)}`,
    id: model.id,
    name: model.name,
    contextWindow: String(model.contextWindow),
    maxTokens: String(model.maxTokens),
    reasoning: model.reasoning,
    reasoningEfforts: [...model.reasoningEfforts],
    input: [...model.input],
  }
}

function formatContext(tokens: number): string {
  if (tokens >= 1_000_000) return `${Math.round(tokens / 100_000) / 10}M`
  return `${Math.round(tokens / 1_000)}K`
}

function errorMessage(reason: unknown, t: ReturnType<typeof useTranslation>['t']): string {
  const translate = t as (key: string) => string
  return reason instanceof Error ? reason.message : translate('settings.modelOperationFailed')
}

function slugify(value: string): string {
  return value.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'custom-provider'
}

function protocolLabel(api: CustomProviderApi): string {
  if (api === 'openai-completions') return 'OpenAI Chat Completions'
  if (api === 'openai-responses') return 'OpenAI Responses'
  return 'Anthropic Messages'
}

function providerConfigFrom(
  providerId: string,
  snapshot: ModelConfigSnapshot | undefined,
  models: ModelDescriptor[],
): CustomProviderConfig | undefined {
  const provider = snapshot?.providers.find((entry) => entry.id === providerId)
  if (provider === undefined || models.length === 0) return undefined
  const first = models[0]
  if (first === undefined) return undefined
  return {
    id: provider.id,
    name: provider.name,
    baseUrl: provider.baseUrl ?? '',
    api: first.api as CustomProviderApi,
    models: models.map((model) => ({
      id: model.id,
      name: model.name,
      contextWindow: model.contextWindow,
      maxTokens: model.maxTokens,
      reasoning: model.reasoning,
      reasoningEfforts: model.reasoningEfforts,
      input: model.input,
    })),
  }
}
