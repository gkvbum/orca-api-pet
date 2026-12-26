import type { AccountView, AppState, CodingTarget } from './protocol'
import { currencySymbol, effectiveThreshold, ROUND_VALUE, RACK_SIZE, roundCount } from './status.ts'

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string) {
  const el = document.createElement(tag)
  if (cls) el.className = cls
  if (text !== undefined) el.textContent = text
  return el
}

function image(name: string, alt = '') {
  const pic = element('img')
  pic.src = '../assets/' + name + '.png'
  pic.alt = alt
  pic.draggable = false
  return pic
}

export function reportTime(time: string, now = Date.now()) {
  const ms = Date.parse(time)
  if (!Number.isFinite(ms)) return '上次余额'
  const seconds = Math.floor((now - ms) / 1000)
  if (seconds < 1) return '刚刚来报'
  const [unit, scale] =
    seconds < 60
      ? (['秒', 1] as const)
      : seconds < 3600
        ? (['分钟', 60] as const)
        : seconds < 86400
          ? (['小时', 3600] as const)
          : (['天', 86400] as const)
  return Math.floor(seconds / scale) + ' ' + unit + '前来报'
}

export function magazine(account: AccountView, state: AppState) {
  const amount = state.last[account.id]?.balance
  const threshold = effectiveThreshold(account, state.settings)
  const count = roundCount(amount)
  const warning = Math.min(RACK_SIZE, Math.max(1, Math.ceil(threshold / ROUND_VALUE)))
  return { count, threshold, warning, low: count !== null && amount <= threshold }
}

export function loaded(account: AccountView, state: AppState) {
  return !!account.target && state.active[account.target] === account.id
}

export function sorted(state: AppState) {
  const rank = (a: AccountView) => (a.target === 'claude' ? 0 : a.target === 'codex' ? 1 : 2)
  return [...state.accounts].sort((a, b) => rank(a) - rank(b))
}

export function proxySummary(state: AppState, target: CodingTarget) {
  const account = state.accounts.find((a) => a.target === target && loaded(a, state))
  const group = element('div', 'proxy ' + target)
  group.append(image(target, target === 'claude' ? 'Claude Code' : 'Codex'))
  if (!account) {
    group.append(element('span', 'muted', '未上膛'))
  } else {
    const name = element('span', 'ellipsis', account.name)
    name.title = account.name
    group.append(element('b', '', '上膛'), name, image('ammo/round-' + target))
  }
  return group
}

function balance(account: AccountView, state: AppState) {
  const { count, warning, threshold, low } = magazine(account, state)
  const result = state.last[account.id]
  const unit = currencySymbol(account.currency)
  const stale = !!state.errors[account.id] || !account.hasKey
  const row = element('div', 'balance')
  const summary = element('div', 'summary')
  const price = element(
    'strong',
    low && !stale ? 'danger' : '',
    count === null ? '—' : unit + result.balance.toFixed(2)
  )
  if (low && !stale) price.append(element('span', 'warning', '⚠'))
  price.title = stale ? '上次余额' : low ? '余额偏低' : '可用余额'
  const time = element('small')
  if (state.queryingId === account.id) time.textContent = '查询中…'
  else if (stale)
    time.textContent = result ? '上次余额' : account.hasKey ? '查询失败' : '未配置密钥'
  else if (!result) time.textContent = '待查询'
  else {
    time.dataset.report = result.time
    time.textContent = reportTime(result.time)
  }
  if (result) time.title = new Date(result.time).toLocaleString()
  summary.append(price, time)
  row.append(summary)
  if (count !== null) {
    const rack = element('div', 'rack')
    rack.title = count + ' 发，每发 ' + unit + ROUND_VALUE + ' · 最后一颗子弹 ' + unit + threshold
    rack.setAttribute('role', 'img')
    rack.setAttribute('aria-label', rack.title + (low ? '，余额偏低' : ''))
    for (let i = 0; i < RACK_SIZE; i++) {
      const slot = element('span', i < warning ? 'alert' : '')
      if (i < count)
        slot.append(image('kit/' + (i < warning ? 'warning' : (account.target ?? 'neutral'))))
      rack.append(slot)
    }
    row.append(rack)
  }
  return row
}

function action(name: string, pic: string, tip: string, pressed?: boolean) {
  const button = element('button', 'icon ' + name)
  button.type = 'button'
  button.dataset.tip = tip
  button.dataset.action = name
  button.setAttribute('aria-label', tip)
  if (pressed !== undefined) button.setAttribute('aria-pressed', String(pressed))
  button.append(image(pic))
  return button
}

export function accountCard(account: AccountView, state: AppState) {
  const firing = loaded(account, state)
  const card = element(
    'article',
    'card ' + (account.target ?? 'neutral') + (firing ? ' firing' : '')
  )
  card.dataset.id = account.id
  const row = element('div', 'row identity')
  const title = element('div', 'title')
  const name = element('h2', 'ellipsis', account.name)
  name.title = account.name
  const address = account.baseUrl
    .replace(/^https?:\/\/(?:[^/]*@)?/i, '')
    .split(/[?#]/)[0]
    .replace(/\/$/, '')
  const url = element('small', 'ellipsis', address)
  url.title = address
  title.append(name, url)
  const logo = image(
    account.target ?? 'kit/magkit',
    account.target === 'claude'
      ? 'Claude Code'
      : account.target === 'codex'
        ? 'Codex'
        : '仅余额查询'
  )
  row.append(
    logo,
    title,
    action(
      'chamber',
      'ammo/round-' + (account.target ?? 'claude'),
      firing ? '退膛 · 关闭代理' : '上膛 · 开启代理',
      firing
    ),
    action('watch', 'kit/watch', account.monitored ? '停止放哨' : '开始放哨', account.monitored),
    action('edit', 'kit/wrench', '编辑代理')
  )
  card.append(row, balance(account, state))
  const failure = state.errors[account.id]
  if (failure) card.append(element('p', 'danger', '最近查询失败 · ' + failure.error))
  if (!account.hasKey) card.append(element('p', 'danger', '请在编辑页填写 API Key'))
  const gun = element('div', 'gun')
  gun.setAttribute('aria-hidden', 'true')
  const weapon = element('div', 'weapon')
  const flash = element('div', 'flash')
  flash.append(element('i', 'flame'), element('i', 'sparks'))
  weapon.append(image('kit/rifle'), flash)
  gun.append(weapon)
  card.append(gun)
  return card
}
