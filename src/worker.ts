// The plugin's own worker: keeps accounts in storage, API keys in Orca's encrypted secrets,
// queries balances on a timer, and drives the left status bar item.
import type { OrcaWorkerApi } from 'orca/worker'
import { randomUUID } from 'node:crypto'
import { applyAccountConfig, configPaths, disableAccountConfig } from './config-targets'
import { PRESETS, queryBalance } from './queries'
import { describeStatusBar, effectiveThreshold } from './status'
import type {
  Account,
  AccountInput,
  AccountView,
  ActiveProviders,
  AppState,
  AuthMode,
  BalanceOk,
  CodingTarget,
  CurrencyCode,
  ProviderId,
  QueryError,
  Settings,
} from './protocol'

const STATUS_BAR_ID = 'balances'
const REFRESH_COMMAND = 'apipet.refresh'
const STORAGE_ACCOUNTS = 'accounts'
const STORAGE_LAST = 'last'
const STORAGE_ERRORS = 'errors'
const STORAGE_ACTIVE = 'activeProviders'
const SECRET_PREFIX = 'apikey:'
const TARGETS: CodingTarget[] = ['claude', 'codex']
const LEGACY_CLAUDE_MODEL_TIERS = ['haiku', 'sonnet', 'opus', 'fable'] as const
const MINUTE_MS = 60000
const STARTUP_DELAY_MS = 1200
const PROVIDERS: ProviderId[] = [
  'openai',
  'apinebula',
  'deepseek',
  'openrouter',
  'siliconflow',
  'moonshot',
  'custom',
]
const AUTH_MODES: AuthMode[] = ['bearer', 'api-key', 'x-api-key', 'query']
const DEFAULT_SETTINGS: Settings = {
  refreshMinutes: 5,
  autoRefresh: true,
  threshold: 5,
  notifications: true,
  showAccountNames: true,
  showBrandLogos: true,
}

let cleanup: (() => void) | null = null

const secretKey = (id: string): string => SECRET_PREFIX + id

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function unref(handle: unknown): void {
  ;(handle as { unref?: () => void } | null)?.unref?.()
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/(sk-[A-Za-z0-9_-]{8})[A-Za-z0-9_-]+/g, '$1***').slice(0, 300)
}

function normalizeProvider(value: unknown): ProviderId {
  return PROVIDERS.includes(value as ProviderId) ? (value as ProviderId) : 'custom'
}

function normalizeAuthMode(value: unknown): AuthMode {
  return AUTH_MODES.includes(value as AuthMode) ? (value as AuthMode) : 'bearer'
}

function normalizeTarget(value: unknown): CodingTarget | null {
  return value === 'claude' || value === 'codex' ? value : null
}

function normalizeClaudeModels(raw: unknown): string[] | undefined {
  const out: string[] = []
  const add = (value: unknown): void => {
    if (typeof value !== 'string') return
    const clean = value.trim().slice(0, 120)
    if (clean && !out.includes(clean)) out.push(clean)
  }
  if (Array.isArray(raw)) {
    for (const value of raw) add(value)
  } else if (raw && typeof raw === 'object') {
    // Accounts saved before multi-select stored one model per Claude tier; keep their models as picker rows.
    const legacy = raw as Record<string, unknown>
    for (const tier of LEGACY_CLAUDE_MODEL_TIERS) add(legacy[tier])
  }
  return out.length ? out : undefined
}

function normalizeActive(raw: unknown): ActiveProviders {
  const r = asRecord(raw)
  return {
    claude: typeof r.claude === 'string' && r.claude ? r.claude : null,
    codex: typeof r.codex === 'string' && r.codex ? r.codex : null,
  }
}

function validThreshold(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : null
}

function validInterval(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 1440
}

function normalizeSettings(raw: unknown): Settings {
  const r = asRecord(raw)
  const minutes = Number(r.refreshMinutes)
  const threshold = Number(r.threshold)
  return {
    refreshMinutes: Number.isFinite(minutes)
      ? Math.min(1440, Math.max(1, Math.round(minutes)))
      : DEFAULT_SETTINGS.refreshMinutes,
    autoRefresh: r.autoRefresh !== false,
    threshold:
      Number.isFinite(threshold) && threshold >= 0
        ? threshold
        : DEFAULT_SETTINGS.threshold,
    notifications: r.notifications !== false,
    showAccountNames: r.showAccountNames !== false,
    showBrandLogos:
      typeof r.showBrandLogos === 'boolean' ? r.showBrandLogos : DEFAULT_SETTINGS.showBrandLogos,
  }
}

function normalizeAccounts(raw: unknown): Account[] {
  const list = Array.isArray(raw) ? raw : []
  const accounts: Account[] = []
  for (const item of list) {
    const r = asRecord(item)
    const id = typeof r.id === 'string' && r.id ? r.id : null
    const name = typeof r.name === 'string' ? r.name.trim() : ''
    const baseUrl = typeof r.baseUrl === 'string' ? r.baseUrl.trim() : ''
    if (!id || !name || !baseUrl) continue
    const provider = normalizeProvider(r.provider)
    const account: Account = {
      id,
      name,
      provider,
      baseUrl,
      currency: r.currency === 'CNY' ? 'CNY' : 'USD',
      threshold: validThreshold(r.threshold),
      monitored: r.monitored !== false,
      refreshMinutes: validInterval(r.refreshMinutes) ? r.refreshMinutes : null,
    }
    if (provider === 'custom' || provider === 'apinebula') {
      account.customPath = typeof r.customPath === 'string' ? r.customPath : ''
      account.jsonPath = typeof r.jsonPath === 'string' ? r.jsonPath : 'data.balance'
      account.authMode = normalizeAuthMode(r.authMode)
    }
    const target = normalizeTarget(r.target)
    account.target = target
    if (target === 'claude') {
      const models = normalizeClaudeModels(r.claudeModels)
      if (models) account.claudeModels = models
    } else if (target === 'codex') {
      const model = typeof r.codexModel === 'string' ? r.codexModel.trim().slice(0, 120) : ''
      const reviewModel =
        typeof r.codexReviewModel === 'string' ? r.codexReviewModel.trim().slice(0, 120) : ''
      if (model) account.codexModel = model
      if (reviewModel) account.codexReviewModel = reviewModel
    }
    accounts.push(account)
  }
  return accounts
}

function normalizeLast(raw: unknown): Record<string, BalanceOk> {
  const out: Record<string, BalanceOk> = {}
  for (const [id, item] of Object.entries(asRecord(raw))) {
    const r = asRecord(item)
    const balance = Number(r.balance)
    if (r.kind !== 'ok' || !Number.isFinite(balance)) continue
    out[id] = {
      kind: 'ok',
      balance,
      currency: typeof r.currency === 'string' ? r.currency : '',
      detail: typeof r.detail === 'string' ? r.detail : '',
      http: typeof r.http === 'string' ? r.http : '',
      latency: Number.isFinite(Number(r.latency)) ? Number(r.latency) : 0,
      time: typeof r.time === 'string' ? r.time : new Date().toISOString(),
    }
  }
  return out
}

function normalizeErrors(raw: unknown): Record<string, QueryError> {
  const out: Record<string, QueryError> = {}
  for (const [id, item] of Object.entries(asRecord(raw))) {
    const r = asRecord(item)
    if (typeof r.error !== 'string') continue
    out[id] = {
      error: r.error,
      time: typeof r.time === 'string' ? r.time : new Date().toISOString(),
    }
  }
  return out
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  let accounts = normalizeAccounts(await orca.storage.get(STORAGE_ACCOUNTS))
  let last = normalizeLast(await orca.storage.get(STORAGE_LAST))
  let errors = normalizeErrors(await orca.storage.get(STORAGE_ERRORS))
  let active = normalizeActive(await orca.storage.get(STORAGE_ACTIVE))
  let configErrors: Partial<Record<CodingTarget, string>> = {}
  const configFiles = configPaths()
  for (const target of TARGETS) {
    const id = active[target]
    if (id && !accounts.some((account) => account.id === id && account.target === target)) {
      active = { ...active, [target]: null }
    }
  }

  let rawSettings: unknown = {}
  try {
    rawSettings = await orca.settings.get()
  } catch {
    rawSettings = {}
  }
  let settings = normalizeSettings(rawSettings)

  let secretsProtection: AppState['secretsProtection'] = 'unavailable'
  try {
    const protection = await orca.host.call('secrets.protection')
    if (protection.status === 'os-keyring') secretsProtection = 'os-keyring'
  } catch {
    secretsProtection = 'unavailable'
  }

  const keyIds = new Set<string>()
  await Promise.all(
    accounts.map(async (account) => {
      try {
        const value = await orca.secrets.get(secretKey(account.id))
        if (value) keyIds.add(account.id)
      } catch {
        // An unreadable key must not block the other accounts.
      }
    })
  )

  let currentQuery: Account | null = null
  let activeRound: Promise<void> | null = null
  const pending = new Set<Account>()
  const lastAttempt = new Map<string, number>()
  const startupAt = Date.now() + STARTUP_DELAY_MS
  let stopped = false
  const lowNotified = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | null = null
  let settingsSub: { dispose(): void } | null = null

  function accountViews(): AccountView[] {
    return accounts.map((account) => ({ ...account, hasKey: keyIds.has(account.id) }))
  }

  function snapshot(): AppState {
    return {
      accounts: accountViews(),
      last,
      errors,
      queryingId: currentQuery?.id ?? null,
      settings,
      secretsProtection,
      active,
      configErrors,
      configPaths: configFiles,
    }
  }

  async function persistAccounts(): Promise<void> {
    await orca.storage.set(STORAGE_ACCOUNTS, accounts)
  }

  async function persistActive(): Promise<void> {
    await orca.storage.set(STORAGE_ACTIVE, active)
  }

  async function persistResults(): Promise<void> {
    await orca.storage.set(STORAGE_LAST, last)
    await orca.storage.set(STORAGE_ERRORS, errors)
  }

  async function syncStatusBar(): Promise<void> {
    const view = describeStatusBar(accounts, last, errors, currentQuery?.id ?? null, settings)
    try {
      await orca.host.call('statusBar.update', {
        id: STATUS_BAR_ID,
        text: view.text,
        tone: view.tone,
        tooltip: view.tooltip,
        visible: view.visible,
      })
    } catch (error) {
      orca.log(`statusBar.update failed: ${errorMessage(error)}`)
    }
  }

  function postState(): void {
    orca.panels.post('state.changed', snapshot())
    void syncStatusBar()
  }

  function maybeNotifyLowBalance(account: Account, result: BalanceOk | undefined): void {
    if (result?.kind !== 'ok') return
    const limit = effectiveThreshold(account, settings)
    const low = Number(result.balance) <= limit
    if (low && !lowNotified.has(account.id)) {
      lowNotified.add(account.id)
      if (settings.notifications) {
        void orca.host
          .call('notifications.show', {
            title: '子弹匣 · MagKit｜余额偏低',
            body: `${account.name} 当前余额 ${Number(result.balance).toFixed(2)} ${result.currency}，预警阈值 ${limit}`,
          })
          .catch((error: unknown) => orca.log(`notifications.show failed: ${errorMessage(error)}`))
      }
    } else if (!low) {
      lowNotified.delete(account.id)
    }
  }

  async function queryAccount(account: Account): Promise<void> {
    const { id } = account
    lastAttempt.set(id, Date.now())
    currentQuery = account
    postState()
    try {
      const secret = (await orca.secrets.get(secretKey(id))) ?? ''
      const result = await queryBalance(account, secret)
      if (!accounts.includes(account)) return
      const ok: BalanceOk = { kind: 'ok', ...result, time: new Date().toISOString() }
      last = { ...last, [id]: ok }
      if (errors[id]) {
        const nextErrors = { ...errors }
        delete nextErrors[id]
        errors = nextErrors
      }
      maybeNotifyLowBalance(account, ok)
      await persistResults()
    } catch (error) {
      if (!accounts.includes(account)) return
      errors = { ...errors, [id]: { error: errorMessage(error), time: new Date().toISOString() } }
      await persistResults()
    } finally {
      currentQuery = null
      postState()
    }
  }

  function canMonitor(account: Account): boolean {
    return account.monitored && keyIds.has(account.id)
  }

  // Manual refreshes and due accounts share one serial queue. An edit replaces
  // the account object, so queued requests for the old version can be skipped.
  function startRound(batch = accounts.filter(canMonitor)): Promise<void> {
    for (const account of batch) {
      if (account !== currentQuery) pending.add(account)
    }
    if (activeRound) return activeRound
    if (timer) clearTimeout(timer)
    activeRound = drainQueue().finally(() => {
      activeRound = null
      schedule()
    })
    return activeRound
  }

  async function drainQueue(): Promise<void> {
    for (const account of pending) {
      pending.delete(account)
      if (stopped || !accounts.includes(account)) continue
      await queryAccount(account)
    }
  }

  function dueAt(account: Account): number {
    const started = lastAttempt.get(account.id)
    if (started === undefined) return startupAt
    return started + (account.refreshMinutes ?? settings.refreshMinutes) * MINUTE_MS
  }

  // Only arm the earliest deadline. Re-evaluate the rest after each round,
  // including failed attempts, so a slow endpoint cannot drop another refresh.
  function schedule(): void {
    if (timer) clearTimeout(timer)
    timer = null
    if (stopped || activeRound || !settings.autoRefresh) return
    let next: Account | undefined
    for (const account of accounts) {
      if (canMonitor(account) && (!next || dueAt(account) < dueAt(next))) next = account
    }
    if (!next) return
    const account = next
    timer = setTimeout(() => {
      timer = null
      void startRound([account])
    }, Math.max(0, dueAt(account) - Date.now()))
    unref(timer)
  }

  async function applyAccountConfigFor(account: Account, previous?: Account): Promise<string> {
    const target = account.target
    if (!target) throw Error('该账户未选择 AI 类型')
    const secret = (await orca.secrets.get(secretKey(account.id))) ?? ''
    if (!secret) throw Error('该账户未配置 API Key')
    try {
      // Replace this target in one write. The other CLI has its own config and active id.
      const current = previous ?? accounts.find((item) => item.id === active[target])
      const file = await applyAccountConfig(account, secret, undefined, current)
      active = { ...active, [target]: account.id }
      await persistActive()
      if (configErrors[target]) {
        const next = { ...configErrors }
        delete next[target]
        configErrors = next
      }
      orca.log(`config applied: ${target} -> ${file}`)
      return file
    } catch (error) {
      configErrors = { ...configErrors, [target]: errorMessage(error) }
      throw error
    }
  }

  async function disableAccountConfigFor(account: Account): Promise<void> {
    const target = account.target
    if (!target) throw Error('该账户未选择 AI 类型')
    try {
      if (active[target] !== account.id) return
      await disableAccountConfig(account)
      active = { ...active, [target]: null }
      await persistActive()
      if (configErrors[target]) {
        const next = { ...configErrors }
        delete next[target]
        configErrors = next
      }
    } catch (error) {
      configErrors = { ...configErrors, [target]: errorMessage(error) }
      throw error
    }
  }

  async function tryApplyAccountConfig(account: Account, previous?: Account): Promise<void> {
    try {
      await applyAccountConfigFor(account, previous)
    } catch {
      // The failure is kept in configErrors and shown in the panel.
    }
  }

  async function saveAccount(input: AccountInput): Promise<void> {
    if (!input || typeof input !== 'object') throw Error('配置无效')
    const existing = input.id ? accounts.find((item) => item.id === input.id) : undefined
    const previousTarget = existing?.target ?? null
    const name = String(input.name ?? '').trim().slice(0, 80)
    const provider = normalizeProvider(input.provider)
    const baseUrl = String(input.baseUrl ?? existing?.baseUrl ?? PRESETS[provider] ?? '').trim()
    const key = String(input.apiKey ?? '').trim()
    if (!name) throw Error('请输入配置名称')
    if (!baseUrl) throw Error('请输入 API 地址')
    if (!existing && !key) throw Error('新增配置必须填写 API Key')
    if (key && secretsProtection === 'unavailable') {
      throw Error('系统安全存储当前不可用，无法保存 API Key')
    }

    const currency: CurrencyCode =
      input.currency === 'CNY' || input.currency === 'USD'
        ? input.currency
        : (existing?.currency ?? 'CNY')
    const account: Account = existing
      ? { ...existing }
      : {
          id: randomUUID(),
          name,
          provider,
          baseUrl,
          currency,
          threshold: null,
          monitored: accounts.length === 0,
        }
    account.name = name
    account.provider = provider
    account.baseUrl = baseUrl
    account.currency = currency
    account.threshold =
      input.threshold === undefined ? (existing?.threshold ?? null) : validThreshold(input.threshold)
    if (input.monitored !== undefined) account.monitored = Boolean(input.monitored)
    if (input.refreshMinutes !== undefined) {
      if (input.refreshMinutes !== null && !validInterval(input.refreshMinutes)) {
        throw Error('刷新间隔需为 1–1440 之间的整数分钟')
      }
      account.refreshMinutes = input.refreshMinutes
    }

    if (provider === 'custom' || provider === 'apinebula') {
      account.customPath = String(
        input.customPath ??
          existing?.customPath ??
          (provider === 'apinebula' ? '' : '/v1/billing/balance')
      )
      account.jsonPath = String(input.jsonPath ?? existing?.jsonPath ?? 'data.balance')
      account.authMode =
        input.authMode !== undefined
          ? normalizeAuthMode(input.authMode)
          : (existing?.authMode ?? 'bearer')
    } else {
      delete account.customPath
      delete account.jsonPath
      delete account.authMode
    }

    const target =
      input.target === undefined ? (existing?.target ?? null) : normalizeTarget(input.target)
    account.target = target
    if (target === 'claude') {
      const models =
        input.claudeModels === undefined
          ? existing?.claudeModels
          : normalizeClaudeModels(input.claudeModels)
      if (models) account.claudeModels = models
      else delete account.claudeModels
      delete account.codexModel
      delete account.codexReviewModel
    } else if (target === 'codex') {
      const model =
        input.codexModel === undefined ? existing?.codexModel : input.codexModel
      const reviewModel =
        input.codexReviewModel === undefined
          ? existing?.codexReviewModel
          : input.codexReviewModel
      const cleanModel = String(model ?? '').trim().slice(0, 120)
      const cleanReview = String(reviewModel ?? '').trim().slice(0, 120)
      if (cleanModel) account.codexModel = cleanModel
      else delete account.codexModel
      if (cleanReview) account.codexReviewModel = cleanReview
      else delete account.codexReviewModel
      delete account.claudeModels
    } else {
      delete account.claudeModels
      delete account.codexModel
      delete account.codexReviewModel
    }

    if (key) {
      await orca.secrets.set(secretKey(account.id), key)
      keyIds.add(account.id)
    }
    accounts = existing
      ? accounts.map((item) => (item.id === existing.id ? account : item))
      : [...accounts, account]
    if (
      existing &&
      previousTarget &&
      previousTarget !== account.target &&
      active[previousTarget] === account.id
    ) {
      active = { ...active, [previousTarget]: null }
    }
    if (account.target && !keyIds.has(account.id)) {
      await persistAccounts()
      throw Error('请先填写 API Key，再应用该 AI 配置')
    }
    await persistAccounts()
    await persistActive()
    const shouldApply =
      Boolean(account.target) &&
      (!existing ||
        active[account.target as CodingTarget] === account.id ||
        (previousTarget !== account.target && active[account.target as CodingTarget] === null))
    maybeNotifyLowBalance(account, last[account.id])
    if (shouldApply) {
      await tryApplyAccountConfig(account, target && active[target] === account.id ? existing : undefined)
    }
    postState()
    if (canMonitor(account)) void startRound([account])
    else schedule()
  }

  async function removeAccount(id: string): Promise<void> {
    const existing = accounts.find((item) => item.id === id)
    if (!existing) throw Error('配置不存在')
    if (existing.target && active[existing.target] === id) {
      active = { ...active, [existing.target]: null }
    }
    accounts = accounts.filter((item) => item.id !== id)
    lastAttempt.delete(id)
    schedule()
    const nextLast = { ...last }
    delete nextLast[id]
    last = nextLast
    const nextErrors = { ...errors }
    delete nextErrors[id]
    errors = nextErrors
    try {
      await orca.secrets.delete(secretKey(id))
    } catch {
      // The account is gone even when the secret could not be removed.
    }
    keyIds.delete(id)
    lowNotified.delete(id)
    await persistAccounts()
    await persistActive()
    await persistResults()
    postState()
  }

  async function setMonitored(id: string, monitored: boolean): Promise<void> {
    const existing = accounts.find((item) => item.id === id)
    if (!existing) throw Error('配置不存在')
    const updated = { ...existing, monitored: Boolean(monitored) }
    accounts = accounts.map((item) => (item.id === id ? updated : item))
    await persistAccounts()
    postState()
    if (canMonitor(updated)) void startRound([updated])
    else schedule()
  }

  // Multiple panel requests can overlap. Serialize writes to the shared activeProviders map.
  let pendingConfig = Promise.resolve()
  function updateConfig(change: () => Promise<void>): Promise<AppState> {
    const result = pendingConfig.then(async () => {
      await change()
      return snapshot()
    })
    pendingConfig = result.then(() => undefined, () => undefined)
    return result
  }

  orca.panels.handle('state.get', async () => snapshot())
  orca.panels.handle('account.save', (input) => updateConfig(() => saveAccount(input)))
  orca.panels.handle('account.remove', ({ id }) => updateConfig(() => removeAccount(id)))
  orca.panels.handle('account.setMonitored', async ({ id, monitored }) => {
    await setMonitored(id, monitored)
    return snapshot()
  })
  orca.panels.handle('settings.save', async (input) => {
    if (input && input.refreshMinutes !== undefined) {
      const minutes = Number(input.refreshMinutes)
      if (!Number.isFinite(minutes) || minutes < 1 || minutes > 1440) {
        throw Error('刷新间隔需为 1–1440 分钟')
      }
      const rounded = Math.round(minutes)
      await orca.settings.set('refreshMinutes', rounded)
      try {
        settings = normalizeSettings(await orca.settings.get())
      } catch {
        settings = { ...settings, refreshMinutes: rounded }
      }
      schedule()
      postState()
    }
    return snapshot()
  })
  function changeProxy(id: string, enable: boolean): Promise<AppState> {
    return updateConfig(async () => {
      const account = accounts.find((item) => item.id === id)
      if (!account) throw Error('配置不存在')
      try {
        if (enable) await applyAccountConfigFor(account)
        else await disableAccountConfigFor(account)
      } finally {
        postState()
      }
    })
  }

  orca.panels.handle('config.apply', ({ id }) => changeProxy(id, true))
  orca.panels.handle('config.disable', ({ id }) => changeProxy(id, false))
  orca.panels.handle('refresh.all', async () => {
    await startRound()
    return snapshot()
  })
  orca.panels.handle('refresh.one', async ({ id }) => {
    const account = accounts.find((item) => item.id === id)
    if (account && keyIds.has(id)) await startRound([account])
    return snapshot()
  })

  orca.commands.register(REFRESH_COMMAND, () => {
    void startRound()
    return '子弹匣 · MagKit 正在刷新余额…'
  })

  settingsSub = orca.settings.onDidChange(() => {
    void (async () => {
      try {
        settings = normalizeSettings(await orca.settings.get())
      } catch {
        // Keep the settings we already have.
      }
      for (const account of accounts) maybeNotifyLowBalance(account, last[account.id])
      schedule()
      postState()
    })()
  })

  await syncStatusBar()
  schedule()

  cleanup = () => {
    stopped = true
    if (timer) clearTimeout(timer)
    pending.clear()
    settingsSub?.dispose()
    settingsSub = null
  }
}

export function deactivate(): void {
  cleanup?.()
  cleanup = null
}
