import { PRESETS } from './queries.ts'
import { CLAUDE_MODEL_PRESETS } from './models.ts'
import type {
  AccountInput,
  AccountView,
  AppState,
  AuthMode,
  CodingTarget,
  CurrencyCode,
  ProviderId,
} from './protocol'

type FormTarget = 'none' | CodingTarget

type FormState = {
  id: string | null
  name: string
  provider: ProviderId
  baseUrl: string
  apiKey: string
  currency: CurrencyCode
  threshold: string
  refreshMinutes: string
  monitored: boolean
  customPath: string
  jsonPath: string
  authMode: AuthMode
  target: FormTarget
  claudeModels: string[]
  codexModel: string
  codexReviewModel: string
}

function emptyForm(refreshMinutes: string): FormState {
  return {
    id: null,
    name: '',
    provider: 'openai',
    baseUrl: PRESETS.openai,
    apiKey: '',
    currency: 'CNY',
    threshold: '',
    refreshMinutes,
    monitored: true,
    customPath: '',
    jsonPath: 'data.balance',
    authMode: 'bearer',
    target: 'none',
    claudeModels: [],
    codexModel: '',
    codexReviewModel: '',
  }
}

const PROVIDER_OPTIONS: readonly { value: ProviderId; label: string }[] = [
  { value: 'openai', label: 'OpenAI / 兼容账单接口' },
  { value: 'apinebula', label: 'APINebula' },
  { value: 'deepseek', label: 'DeepSeek' },
  { value: 'openrouter', label: 'OpenRouter' },
  { value: 'siliconflow', label: 'SiliconFlow' },
  { value: 'moonshot', label: 'Moonshot' },
  { value: 'custom', label: '自定义 JSON 接口' },
]
const CURRENCY_OPTIONS: readonly { value: CurrencyCode; label: string }[] = [
  { value: 'CNY', label: '人民币 ¥' },
  { value: 'USD', label: '美元 $' },
]
const AUTH_OPTIONS: readonly { value: AuthMode; label: string }[] = [
  { value: 'bearer', label: 'Authorization: Bearer' },
  { value: 'api-key', label: 'Api-Key 请求头' },
  { value: 'x-api-key', label: 'x-api-key 请求头' },
  { value: 'query', label: 'URL 参数 api_key' },
]
const TARGET_OPTIONS: readonly { value: FormTarget; label: string }[] = [
  { value: 'none', label: '仅余额查询（不写配置）' },
  { value: 'claude', label: 'Claude Code' },
  { value: 'codex', label: 'Codex' },
]
const MODEL_DEFAULT_VALUE = '__default__'
const MODEL_DEFAULT_OPTION = { value: MODEL_DEFAULT_VALUE, label: '默认（全部）' }
const CODEX_MODEL_OPTIONS: readonly { value: string; label: string }[] = [
  MODEL_DEFAULT_OPTION,
  { value: 'gpt-6.3-astra', label: 'gpt-6.3-astra' },
  { value: 'gpt-6.2-astra', label: 'gpt-6.2-astra' },
  { value: 'gpt-6.2-sol', label: 'gpt-6.2-sol' },
  { value: 'gpt-6.1-sol', label: 'gpt-6.1-sol' },
  { value: 'gpt-6-sol', label: 'gpt-6-sol' },
  { value: 'gpt-6-astra', label: 'gpt-6-astra' },
  { value: 'gpt-5.6-sol', label: 'gpt-5.6-sol' },
  { value: 'codex-auto-review', label: 'codex-auto-review' },
]

// Keeps a saved model that is not in the preset list selectable instead of showing a blank box.
function modelOptions(
  options: readonly { value: string; label: string }[],
  current: string
): readonly { value: string; label: string }[] {
  const value = current.trim()
  if (!value || options.some((option) => option.value === value)) return options
  return [...options, { value, label: value }]
}

function modelValue(value: string): string {
  return value.trim() || MODEL_DEFAULT_VALUE
}

function pickedModel(value: string): string {
  return value === MODEL_DEFAULT_VALUE ? '' : value
}

function needsCustom(provider: ProviderId): boolean {
  return provider === 'custom' || provider === 'apinebula'
}

export function formFor(account?: AccountView): FormState {
  const refreshMinutes = String(account?.refreshMinutes ?? '')
  if (!account) return emptyForm(refreshMinutes)
  return {
    id: account.id,
    name: account.name,
    provider: account.provider,
    baseUrl: account.baseUrl || PRESETS[account.provider] || '',
    apiKey: '',
    currency: account.currency,
    threshold: account.threshold === null ? '' : String(account.threshold),
    refreshMinutes,
    monitored: account.monitored,
    customPath: account.customPath ?? '',
    jsonPath: account.jsonPath ?? 'data.balance',
    authMode: account.authMode ?? 'bearer',
    target: account.target ?? 'none',
    claudeModels: [...(account.claudeModels ?? [])],
    codexModel: account.codexModel ?? '',
    codexReviewModel: account.codexReviewModel ?? '',
  }
}

export function accountInput(form: FormState) {
  const thresholdText = form.threshold.trim()
  const refreshText = form.refreshMinutes.trim()
  const refreshMinutes = refreshText === '' ? null : Number(refreshText)
  if (
    refreshMinutes !== null &&
    (!Number.isInteger(refreshMinutes) || refreshMinutes < 1 || refreshMinutes > 1440)
  ) {
    throw Error('刷新间隔需为 1–1440 之间的整数分钟')
  }
  const input: AccountInput = {
    ...(form.id ? { id: form.id } : {}),
    name: form.name.trim(),
    provider: form.provider,
    baseUrl: form.baseUrl.trim(),
    currency: form.currency,
    threshold: thresholdText === '' ? null : Number(thresholdText),
    refreshMinutes,
    monitored: form.monitored,
    target: form.target === 'none' ? null : form.target,
  }
  if (form.apiKey.trim()) input.apiKey = form.apiKey.trim()
  if (needsCustom(form.provider)) {
    input.customPath = form.customPath.trim()
    input.jsonPath = form.jsonPath.trim()
    input.authMode = form.authMode
  }
  if (form.target === 'claude') {
    const seen = new Set<string>()
    input.claudeModels = form.claudeModels
      .map((model) => model.trim())
      .filter((model) => model && !seen.has(model) && seen.add(model))
  } else if (form.target === 'codex') {
    input.codexModel = form.codexModel.trim()
    input.codexReviewModel = form.codexReviewModel.trim()
  }

  return input
}

export function willApply(form: FormState, state: AppState) {
  if (form.target === 'none') return false
  const before = state.accounts.find((a) => a.id === form.id)
  const active = state.active[form.target]
  return !before || active === form.id || (before.target !== form.target && !active)
}

export function editorFor(form: HTMLFormElement, state: AppState, account?: AccountView) {
  const draft = formFor(account)
  const control = (key: keyof FormState) =>
    form.elements.namedItem(key) as HTMLInputElement | HTMLSelectElement
  function options(key: keyof FormState, items: readonly { value: string; label: string }[]) {
    const select = control(key) as HTMLSelectElement
    select.replaceChildren(...items.map((item) => new Option(item.label, item.value)))
  }
  options('provider', PROVIDER_OPTIONS)
  options('authMode', AUTH_OPTIONS)
  options('currency', CURRENCY_OPTIONS)
  options('target', TARGET_OPTIONS)
  const modelFields = ['codexModel', 'codexReviewModel'] as const
  for (const key of modelFields) {
    options(key, modelOptions(CODEX_MODEL_OPTIONS, draft[key]))
    draft[key] = modelValue(draft[key])
  }
  for (const key of Object.keys(draft) as (keyof FormState)[]) {
    if (key === 'id' || key === 'claudeModels') continue
    if (key === 'monitored') (control(key) as HTMLInputElement).checked = draft.monitored
    else control(key).value = draft[key]
  }
  const claudeBox = document.getElementById('claudeModels')!
  const claudeAll = document.getElementById('claudeAllModels') as HTMLInputElement
  const claudeOrder = document.getElementById('claudeModelOrder')!
  let claudeSelected = [...draft.claudeModels]
  const claudeChoices = () => [
    ...CLAUDE_MODEL_PRESETS,
    ...claudeSelected.filter((model) => !CLAUDE_MODEL_PRESETS.includes(model)),
  ]
  function syncClaudeChoices() {
    const all = claudeChoices()
    for (const input of claudeBox.querySelectorAll<HTMLInputElement>('input[type=checkbox]')) {
      input.checked = claudeSelected.includes(input.value)
    }
    claudeAll.checked = all.length > 0 && all.every((model) => claudeSelected.includes(model))
    claudeOrder.textContent = claudeSelected.length
      ? '聊天中的选择顺序：' + claudeSelected.join(' → ')
      : '未选择模型；聊天中将只保留默认模型'
  }
  claudeBox.replaceChildren(
    ...claudeChoices().map((model) => {
      const row = document.createElement('label')
      row.className = 'check'
      const input = document.createElement('input')
      input.type = 'checkbox'
      input.value = model
      input.onchange = () => {
        if (input.checked) {
          if (!claudeSelected.includes(model)) claudeSelected.push(model)
        } else {
          claudeSelected = claudeSelected.filter((item) => item !== model)
        }
        syncClaudeChoices()
      }
      row.append(input, document.createTextNode(model))
      return row
    })
  )
  claudeAll.onchange = () => {
    claudeSelected = claudeAll.checked ? [...claudeChoices()] : []
    syncClaudeChoices()
  }
  syncClaudeChoices()
  const keyField = control('apiKey') as HTMLInputElement
  keyField.placeholder = account?.hasKey ? '留空保留现有密钥' : 'sk-…'
  keyField.required = !account
  ;(control('threshold') as HTMLInputElement).placeholder = '全局预警线 ' + state.settings.threshold
  ;(control('refreshMinutes') as HTMLInputElement).placeholder =
    '全局默认 ' + state.settings.refreshMinutes + ' 分钟'
  const el = (id: string) => document.getElementById(id)!
  el('editor-title').textContent = account ? '编辑账户' : '添加账户'
  el('remove').hidden = !account
  function refresh() {
    const provider = control('provider').value as ProviderId
    const target = control('target').value as FormTarget
    el('custom').hidden = !needsCustom(provider)
    el('claude').hidden = target !== 'claude'
    el('codex').hidden = target !== 'codex'
    const apply = willApply({ ...draft, target }, state)
    el('save').textContent = apply ? '保存并应用' : '保存'
    el('config-hint').textContent =
      target === 'none'
        ? ''
        : apply
          ? '保存后将写入密钥和代理地址并上膛，配置文件为 ' +
            (state.configPaths[target] ||
              (target === 'claude' ? '~/.claude/settings.json' : '~/.codex/config.toml'))
          : '保存后可在账户卡片上点击子弹上膛。'
  }
  let previous = draft.provider
  control('provider').onchange = () => {
    const provider = control('provider').value as ProviderId
    const url = control('baseUrl')
    if (!url.value.trim() || url.value.trim() === PRESETS[previous])
      url.value = PRESETS[provider] || url.value
    previous = provider
    refresh()
  }
  control('target').onchange = refresh
  refresh()
  control('name').focus()
  return () => {
    const values = new FormData(form)
    const next = { ...draft, monitored: values.has('monitored') }
    values.forEach((value, key) => {
      if (key !== 'monitored' && typeof value === 'string' && Object.hasOwn(next, key))
        Object.assign(next, { [key]: value })
    })
    next.claudeModels = [...claudeSelected]
    for (const key of modelFields) next[key] = pickedModel(next[key])
    return accountInput(next)
  }
}
