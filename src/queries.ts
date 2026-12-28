// Balance queries ported from API-Pet's src/queries.js (same providers, endpoints, parsing and
// error messages). The worker runs it; the panel only imports PRESETS for the base-URL hint.
import type { AuthMode, ProviderId } from './protocol'

export const PRESETS: Record<ProviderId, string> = {
  openai: 'https://api.openai.com',
  apinebula: 'https://apinebula.ai',
  deepseek: 'https://api.deepseek.com',
  openrouter: 'https://openrouter.ai',
  siliconflow: 'https://api.siliconflow.cn',
  moonshot: 'https://api.moonshot.cn',
  custom: '',
}

export type QueryProfile = {
  provider: ProviderId
  baseUrl: string
  currency?: string
  customPath?: string
  jsonPath?: string
  authMode?: AuthMode | string
}

export type BalanceResult = {
  balance: number
  currency: string
  detail: string
  http: string
  latency: number
}

export type Fetcher = (
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal }
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>

const defaultFetcher: Fetcher = (url, init) => globalThis.fetch(url, init as RequestInit)

const readPath = (obj: unknown, path: string): unknown =>
  String(path || '')
    .split('.')
    .reduce<unknown>(
      (value, key) => (value == null ? undefined : (value as Record<string, unknown>)[key]),
      obj
    )

function numeric(value: unknown, name: string): number {
  if (value === undefined || value === null || value === '') throw Error(`接口未返回 ${name}`)
  const n = Number(value)
  if (!Number.isFinite(n)) throw Error(`接口中 ${name} 不是有效数字`)
  return n
}

export function parse(
  provider: ProviderId,
  data: any,
  profile: QueryProfile
): { balance: number; currency: string; detail: string } {
  let balance: number
  let currency = 'USD'
  let detail = ''
  if (provider === 'deepseek') {
    const infos = Array.isArray(data?.balance_infos) ? data.balance_infos : []
    const info =
      infos.find((v: any) => v?.currency === 'USD') || infos.find((v: any) => v?.currency === 'CNY')
    if (!info) throw Error('响应中未找到余额')
    balance = numeric(info.total_balance, 'total_balance')
    currency = info.currency
    detail = 'balance_infos.total_balance'
  } else if (provider === 'openrouter') {
    balance =
      numeric(readPath(data, 'data.total_credits'), 'total_credits') -
      numeric(readPath(data, 'data.total_usage'), 'total_usage')
    detail = 'total_credits - total_usage'
  } else if (provider === 'siliconflow') {
    balance = numeric(readPath(data, 'data.totalBalance'), 'totalBalance')
    currency = 'CNY'
    detail = 'data.totalBalance'
  } else if (provider === 'moonshot') {
    balance = numeric(readPath(data, 'data.available_balance'), 'available_balance')
    currency = 'CNY'
    detail = 'data.available_balance'
  } else if (provider === 'custom' || provider === 'apinebula') {
    detail = profile.jsonPath || 'data.balance'
    balance = numeric(readPath(data, detail), detail)
    currency = profile.currency || '自定义'
  } else {
    throw Error('未知 API 类型')
  }
  return { balance, currency, detail }
}

const timeoutMs = 20000
const retryDelayMs = 500

function isConnectionReset(error: unknown): boolean {
  // Bun can put ECONNRESET in the message, Node fetch wraps it in cause.
  const reset = /\b(?:ECONNRESET|UND_ERR_SOCKET)\b|socket connection was closed unexpectedly/i
  for (const reason of [error, error instanceof Error ? error.cause : undefined]) {
    if (typeof reason === 'string' && reset.test(reason)) return true
    if (!reason || typeof reason !== 'object') continue
    const { code, message } = reason as { code?: unknown; message?: unknown }
    if (typeof code === 'string' && reset.test(code)) return true
    if (typeof message === 'string' && reset.test(message)) return true
  }
  return false
}

async function readBalanceResponse(
  url: string,
  headers: Record<string, string>,
  fetcher: Fetcher,
  signal: AbortSignal
) {
  // Retry only the interrupted GET, within the original deadline.
  for (let attempt = 0; ; attempt++) {
    let res: Awaited<ReturnType<Fetcher>> | undefined
    try {
      res = await fetcher(url, { headers, signal })
      return { res, body: await res.text() }
    } catch (error) {
      if (signal.aborted) throw Error('连接超时，请稍后刷新')
      if (res && !res.ok) throw Error(`HTTP ${res.status}`)
      if (!isConnectionReset(error)) throw error
      if (attempt > 0) throw Error('连接中断，请稍后刷新')
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs))
      if (signal.aborted) throw Error('连接超时，请稍后刷新')
    }
  }
}

async function request(
  url: string,
  headers: Record<string, string> = {},
  fetcher: Fetcher = defaultFetcher
) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  const start = Date.now()
  try {
    const { res, body } = await readBalanceResponse(url, headers, fetcher, ctrl.signal)
    let data: unknown
    try {
      data = JSON.parse(body)
    } catch {
      data = body
    }
    if (!res.ok) {
      throw Error(
        `HTTP ${res.status}：${(typeof data === 'string' ? data : JSON.stringify(data)).slice(0, 240)}`
      )
    }
    return { data, status: res.status, latency: Date.now() - start }
  } finally {
    clearTimeout(timer)
  }
}

export async function queryBalance(
  profile: QueryProfile,
  secret: string,
  fetcher: Fetcher = defaultFetcher
): Promise<BalanceResult> {
  const provider = profile.provider
  const base = String(profile.baseUrl || PRESETS[provider] || '')
    .trim()
    .replace(/\/+$/, '')
  if (
    !/^https:\/\//i.test(base) &&
    !/^http:\/\/localhost(?::\d+)?$/i.test(base) &&
    !/^http:\/\/127\.0\.0\.1(?::\d+)?$/i.test(base)
  ) {
    throw Error('API 地址必须是 HTTPS（本机调试允许 localhost HTTP）')
  }
  if (!secret) throw Error('API Key 为空')

  if (provider === 'openai') {
    const headers = { Authorization: `Bearer ${secret}` }
    const sub = await request(base + '/v1/dashboard/billing/subscription', headers, fetcher)
    const now = new Date()
    const year = now.getFullYear()
    const month = String(now.getMonth() + 1).padStart(2, '0')
    const day = String(now.getDate()).padStart(2, '0')
    const usage = await request(
      `${base}/v1/dashboard/billing/usage?start_date=${year}-${month}-01&end_date=${year}-${month}-${day}`,
      headers,
      fetcher
    )
    const subData = sub.data as any
    const usageData = usage.data as any
    return {
      balance:
        numeric(subData?.hard_limit_usd, 'hard_limit_usd') -
        numeric(usageData?.total_usage, 'total_usage') / 100,
      currency: 'USD',
      detail: 'hard_limit_usd - total_usage / 100',
      http: `${sub.status}/${usage.status}`,
      latency: sub.latency + usage.latency,
    }
  }

  if (provider === 'apinebula' && !String(profile.customPath || '').trim()) {
    throw Error(
      'APINebula 未提供已确认的 API Key 余额查询接口，请在账户配置中填写该平台提供的余额接口路径和 JSON 路径；不能直接套用 OpenAI 旧账单接口。'
    )
  }

  const paths: Record<string, string> = {
    deepseek: '/user/balance',
    openrouter: '/api/v1/credits',
    siliconflow: '/v1/user/info',
    moonshot: '/v1/users/me/balance',
  }
  const customPath = String(profile.customPath || '/v1/billing/balance')
  let url =
    base +
    (provider === 'custom' || provider === 'apinebula'
      ? (customPath.startsWith('/') ? '' : '/') + customPath
      : paths[provider])
  if (!url || url.includes('undefined')) throw Error('未知的接口类型')

  let headers: Record<string, string> = { Authorization: `Bearer ${secret}` }
  if (provider === 'custom' || provider === 'apinebula') {
    if (profile.authMode === 'api-key') headers = { 'Api-Key': secret }
    if (profile.authMode === 'x-api-key') headers = { 'x-api-key': secret }
    if (profile.authMode === 'query') {
      const parsed = new URL(url)
      parsed.searchParams.set('api_key', secret)
      url = parsed.toString()
      headers = {}
    }
  }

  const res = await request(url, headers, fetcher)
  return { ...parse(provider, res.data, profile), http: String(res.status), latency: res.latency }
}
