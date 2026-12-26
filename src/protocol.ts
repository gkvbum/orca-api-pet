// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.

export type ProviderId =
  | 'openai'
  | 'apinebula'
  | 'deepseek'
  | 'openrouter'
  | 'siliconflow'
  | 'moonshot'
  | 'custom'

export type AuthMode = 'bearer' | 'api-key' | 'x-api-key' | 'query'
export type CurrencyCode = 'CNY' | 'USD'
export type CodingTarget = 'claude' | 'codex'

export type ClaudeModelMap = {
  sonnet?: string
  opus?: string
  fable?: string
  haiku?: string
}

export type Account = {
  id: string
  name: string
  provider: ProviderId
  baseUrl: string
  currency: CurrencyCode
  threshold: number | null
  monitored: boolean
  customPath?: string
  jsonPath?: string
  authMode?: AuthMode
  /** Which CLI this account configures; null/absent means balance-only. */
  target?: CodingTarget | null
  claudeModels?: ClaudeModelMap
  codexModel?: string
  codexReviewModel?: string
}

export type BalanceOk = {
  kind: 'ok'
  balance: number
  currency: string
  detail: string
  http: string
  latency: number
  time: string
}

export type QueryError = { error: string; time: string }

export type Settings = {
  refreshMinutes: number
  autoRefresh: boolean
  threshold: number
  notifications: boolean
  showAccountNames: boolean
}

export type AccountView = Account & { hasKey: boolean }

export type ActiveProviders = Record<CodingTarget, string | null>

export type AppState = {
  accounts: AccountView[]
  last: Record<string, BalanceOk>
  errors: Record<string, QueryError>
  queryingId: string | null
  settings: Settings
  secretsProtection: 'os-keyring' | 'unavailable'
  active: ActiveProviders
  configErrors: Partial<Record<CodingTarget, string>>
  configPaths: Record<CodingTarget, string>
}

export type AccountInput = {
  id?: string
  name: string
  provider: ProviderId
  baseUrl: string
  apiKey?: string
  currency?: CurrencyCode
  threshold?: number | null
  monitored?: boolean
  customPath?: string
  jsonPath?: string
  authMode?: AuthMode
  target?: CodingTarget | null
  claudeModels?: ClaudeModelMap
  codexModel?: string
  codexReviewModel?: string
}

export type ImportResult = {
  imported: number
  skipped: number
  total: number
  path: string
  message: string
}

export type ApplyResult = {
  file: string
  target: CodingTarget
}

declare module 'orca' {
  interface PluginRequests {
    /** The panel's full picture of accounts, last balances, errors and settings. */
    'state.get': { output: AppState }
    /** Creates or updates one account; a non-empty apiKey replaces the stored secret. */
    'account.save': { input: AccountInput; output: AppState }
    /** Removes an account and its stored API key. */
    'account.remove': { input: { id: string }; output: AppState }
    /** Turns monitoring for one account on or off. */
    'account.setMonitored': { input: { id: string; monitored: boolean }; output: AppState }
    /** Writes this account's key and proxy address into its Claude Code / Codex config. */
    'config.apply': { input: { id: string }; output: AppState }
    /** Clears only this target if the requested account is still active. */
    'config.disable': { input: { id: string }; output: AppState }
    /** Copies account metadata and last balances from the API Pet desktop app; never its keys. */
    'accounts.importFromApiPet': { output: ImportResult }
    /** Updates the plugin settings edited from the panel, e.g. the global refresh interval. */
    'settings.save': { input: { refreshMinutes?: number }; output: AppState }
    /** Queries every monitored account in order and answers when the round finishes. */
    'refresh.all': { output: AppState }
    /** Queries one account now. */
    'refresh.one': { input: { id: string }; output: AppState }
  }
  interface PluginPanelEvents {
    /** Posted to every open panel whenever accounts, balances or settings change. */
    'state.changed': AppState
  }
}
