// Pure formatting for the left status bar item and the low-balance threshold (ported from
// API-Pet's tray-status.js and threshold.js, with the status bar's 64/256 character limits).
import type { Account, BalanceOk, QueryError, Settings } from './protocol'

// The global value is the floor for every account; an account threshold can only raise it.
export function effectiveThreshold(
  account: Pick<Account, 'threshold'> | undefined,
  settings: Pick<Settings, 'threshold'>
): number {
  const globalValue = Number(settings?.threshold)
  const personal =
    account?.threshold === null || account?.threshold === undefined
      ? NaN
      : Number(account.threshold)
  const valid = [globalValue, personal].filter((v) => Number.isFinite(v) && v >= 0)
  return valid.length ? Math.max(...valid) : 0
}

export function currencySymbol(currency: string | undefined): string {
  return currency === 'CNY' ? '¥' : '$'
}

export function truncate(text: string, max: number): string {
  return text.length > max ? text.slice(0, Math.max(0, max - 1)) + '…' : text
}

export function displayName(account: Pick<Account, 'name'>): string {
  return (
    String(account.name ?? '')
      .replace(/[\s\x00-\x1f\x7f]+/g, ' ')
      .trim() || '未命名账号'
  )
}

function targetName(account: Pick<Account, 'target'>): string {
  return account.target === 'claude' ? 'Claude' : account.target === 'codex' ? 'Codex' : ''
}

export type AccountStatus = {
  title: string
  description: string
  balanceText: string
  hasBalance: boolean
  failed: boolean
  querying: boolean
  low: boolean
}

export function describeAccount(
  account: Account,
  result: BalanceOk | undefined,
  error: QueryError | undefined,
  queryingId: string | null,
  showName: boolean,
  settings: Pick<Settings, 'threshold'>
): AccountStatus {
  const name = displayName(account)
  const label = targetName(account)
  const hasBalance = result?.kind === 'ok' && Number.isFinite(result.balance)
  const balance = hasBalance
    ? `${currencySymbol(account.currency)}${Math.trunc(result.balance)}`
    : '—'
  const failed = Boolean(error)
  const querying = queryingId === account.id
  const low = hasBalance && Number(result.balance) <= effectiveThreshold(account, settings)

  let status = '待查询'
  if (querying) status = '查询中'
  else if (failed) status = '查询失败'
  else if (hasBalance) status = '已连接'

  const value = hasBalance && (failed || querying) ? `上次 ${balance}` : balance
  const title = `${showName ? name + '：' : ''}${failed ? '⚠ ' : ''}${balance}`
  return {
    title,
    description: `${label ? label + ' ' : ''}${name} · ${status} · ${value}`,
    balanceText: balance,
    hasBalance,
    failed,
    querying,
    low,
  }
}

export type StatusBarTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'

export type StatusBarView = {
  text: string
  tooltip: string
  tone: StatusBarTone
  visible: boolean
}

export function describeStatusBar(
  accounts: Account[],
  last: Record<string, BalanceOk>,
  errors: Record<string, QueryError>,
  queryingId: string | null,
  settings: Settings
): StatusBarView {
  const monitored = accounts.filter((account) => account.monitored)
  if (monitored.length === 0) {
    return { text: '余量哨兵', tooltip: '未选择监控账户', tone: 'neutral', visible: false }
  }

  const showNames = settings.showAccountNames !== false
  const statuses = monitored.map((account) =>
    describeAccount(account, last[account.id], errors[account.id], queryingId, showNames, settings)
  )
  // Orca only accepts plain text here. Share a label across adjacent accounts in display order.
  function formatGroups(withNames: boolean): string {
    const groups: string[] = []
    let previous = ''
    statuses.forEach((status, index) => {
      const label = targetName(monitored[index])
      const value = withNames ? status.title : (status.failed ? '⚠ ' : '') + status.balanceText
      if (label && label === previous) groups[groups.length - 1] += ` / ${value}`
      else groups.push(label ? `${label} ${value}` : value)
      previous = label
    })
    return groups.join(' · ')
  }
  const full = formatGroups(showNames)
  const text = full.length > 64 ? truncate(formatGroups(false), 64) : full

  // Keep the default grey-white colour: red and warning tones made balances harder to read.
  const tone: StatusBarTone = 'neutral'

  const tooltip = truncate(
    statuses.map((status) => status.description).join('\n'),
    256
  )
  return { text, tooltip, tone, visible: true }
}
