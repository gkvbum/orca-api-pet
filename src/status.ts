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
  if (text.length <= max) return text
  // Keep Orca's UTF-16 length limit without splitting a logo or an emoji.
  const prefix = text.slice(0, Math.max(0, max - 1))
  return prefix.replace(/[\uD800-\uDBFF]$/, '') + '…'
}

export function displayName(account: Pick<Account, 'name'>): string {
  return (
    String(account.name ?? '')
      .replace(/[\s\x00-\x1f\x7f]+/g, ' ')
      .trim() || '未命名账号'
  )
}

// Private-use glyphs in assets/sentinel-marks.woff. Tooltips always use names.
const brandLogos = { codex: '\u{FDE20}', claude: '\u{FDE21}' }
const cartridge = '\u{FDE22}'
export const ROUND_VALUE = 50
export const RACK_SIZE = 10

export function roundCount(balance: number | undefined): number | null {
  if (balance === undefined || !Number.isFinite(balance)) return null
  return Math.max(0, Math.floor(balance / ROUND_VALUE))
}

function roundMarks(count: number | null, compact: boolean): string {
  if (!count) return ''
  if (count > RACK_SIZE || (compact && count > 2)) return ` ${cartridge}×${count}`
  return ' ' + cartridge.repeat(count)
}

function targetName({ target }: Pick<Account, 'target'>, useLogo = false): string {
  if (target !== 'claude' && target !== 'codex') return ''
  if (useLogo) return brandLogos[target]
  return target === 'claude' ? 'Claude' : 'Codex'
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
    return { text: '子弹匣 · MagKit', tooltip: '未选择监控账户', tone: 'neutral', visible: false }
  }

  const showNames = settings.showAccountNames !== false
  const statuses = monitored.map((account) =>
    describeAccount(account, last[account.id], errors[account.id], queryingId, showNames, settings)
  )
  // Orca only accepts plain text here. Share a label across adjacent accounts in display order.
  function formatGroups(withNames: boolean, marks: 'full' | 'compact' | 'none'): string {
    const groups: string[] = []
    let previous = ''
    statuses.forEach((status, index) => {
      const label = targetName(monitored[index], settings.showBrandLogos)
      let value = withNames ? status.title : (status.failed ? '⚠ ' : '') + status.balanceText
      if (marks !== 'none' && status.hasBalance && !status.failed) {
        const count = roundCount(last[monitored[index].id].balance)
        value += roundMarks(count, marks === 'compact')
      }
      if (label && label === previous) groups[groups.length - 1] += ` / ${value}`
      else groups.push(label ? `${label} ${value}` : value)
      previous = label
    })
    return groups.join(' · ')
  }
  // Logo mode is compact at a glance: just brand logos and live rounds, with details in the tooltip.
  function formatLogoGroups(marks: 'full' | 'compact'): string {
    const groups: string[] = []
    let previous = ''
    statuses.forEach((status, index) => {
      const label = targetName(monitored[index], true)
      let value = ''
      if (!label) value = status.title
      else if (status.failed) value = '⚠'
      else if (status.hasBalance) {
        const count = roundCount(last[monitored[index].id].balance)
        value = roundMarks(count, marks === 'compact').trim()
      }
      if (label && label === previous) {
        if (value) groups[groups.length - 1] += ` / ${value}`
      } else groups.push(label ? (value ? `${label} ${value}` : label) : value)
      previous = label
    })
    return groups.join(' · ')
  }
  // Drop decorative marks before dropping a name or cutting off a balance.
  let text: string
  if (settings.showBrandLogos) {
    text = formatLogoGroups('full')
    if (text.length > 64) text = formatLogoGroups('compact')
    if (text.length > 64) text = truncate(text, 64)
  } else {
    text = formatGroups(showNames, 'none')
    if (text.length > 64) text = truncate(formatGroups(false, 'none'), 64)
  }

  // Keep the default grey-white colour: red and warning tones made balances harder to read.
  const tone: StatusBarTone = 'neutral'

  const tooltip = truncate(
    statuses.map((status) => status.description).join('\n'),
    256
  )
  return { text, tooltip, tone, visible: true }
}
