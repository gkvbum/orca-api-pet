import { assert, test } from 'orca/testing'
import { describeStatusBar, effectiveThreshold, roundCount, truncate } from './status'
import type { Account, BalanceOk, Settings } from './protocol'

const settings: Settings = {
  refreshMinutes: 5,
  autoRefresh: true,
  threshold: 5,
  notifications: true,
  showAccountNames: true,
  showBrandLogos: false,
}

const account = (over: Partial<Account> = {}): Account => ({
  id: 'acc-1',
  name: 'A',
  provider: 'openai',
  baseUrl: 'https://relay.example.com',
  currency: 'USD',
  threshold: null,
  monitored: true,
  ...over,
})

const ok = (balance: number): BalanceOk => ({
  kind: 'ok',
  balance,
  currency: 'USD',
  detail: 'data.balance',
  http: '200',
  latency: 5,
  time: '2026-12-26T00:00:00.000Z',
})

test('the account threshold can only raise the global one', () => {
  assert.equal(effectiveThreshold({ threshold: null }, settings), 5)
  assert.equal(effectiveThreshold({ threshold: 20 }, settings), 20)
  assert.equal(effectiveThreshold({ threshold: 2 }, settings), 5)
  assert.equal(effectiveThreshold({ threshold: NaN }, settings), 5)
  assert.equal(effectiveThreshold(undefined, { threshold: 0 }), 0)
})

test('hides when no account is monitored', () => {
  const view = describeStatusBar([account({ monitored: false })], {}, {}, null, settings)
  assert.equal(view.visible, false)
  assert.equal(view.tooltip, '未选择监控账户')
})

test('joins monitored account balances with names and shows status in the tooltip', () => {
  const accounts = [
    account({ id: 'a', name: '🐂' }),
    account({ id: 'b', name: '🐎', currency: 'CNY' }),
    account({ id: 'c', name: '🐅', monitored: false }),
  ]
  const view = describeStatusBar(
    accounts,
    { a: ok(91.9), b: ok(35.2) },
    {},
    null,
    settings
  )
  assert.equal(view.visible, true)
  assert.equal(view.text, '🐂：$91 · 🐎：¥35')
  assert.equal(view.tooltip, '🐂 · 已连接 · $91\n🐎 · 已连接 · ¥35')
  assert.equal(view.tone, 'neutral')
})

test('drops names and then truncates when the status bar text exceeds 64 characters', () => {
  const longNames = [
    account({
      id: 'a',
      name: '一个非常非常长的账户名称甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉',
      currency: 'USD',
    }),
    account({
      id: 'b',
      name: '另一个非常非常长的账户名称甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉',
      currency: 'USD',
    }),
  ]
  const named = describeStatusBar(
    longNames,
    { a: ok(123), b: ok(456) },
    {},
    null,
    settings
  )
  assert.equal(named.text, '$123 · $456')

  const many = Array.from({ length: 12 }, (_, i) =>
    account({ id: `m${i}`, name: `M${i}`, currency: 'USD' })
  )
  const last = Object.fromEntries(many.map((item, i) => [item.id, ok(100000 + i)]))
  const view = describeStatusBar(many, last, {}, null, settings)
  assert.equal(view.text.length, 64)
  assert.ok(view.text.endsWith('…'))
  assert.ok(view.tooltip.length <= 256)
})

test('can hide account names', () => {
  const view = describeStatusBar(
    [account({ id: 'a', name: '🐂' })],
    { a: ok(91) },
    {},
    null,
    { ...settings, showAccountNames: false }
  )
  assert.equal(view.text, '$91')
})

test('uses brand names once per consecutive group when account names are hidden', () => {
  const view = describeStatusBar(
    [
      account({ id: 'a', target: 'codex' }),
      account({ id: 'b', target: 'claude' }),
      account({ id: 'c', target: 'claude' }),
    ],
    { a: ok(1), b: ok(2), c: ok(3) },
    {},
    null,
    { ...settings, showAccountNames: false }
  )
  assert.equal(view.text, 'Codex $1 · Claude $2 / $3')
  assert.match(view.tooltip, /Claude A · 已连接 · \$3/)
})

test('uses a single logo per adjacent group and keeps brand names in the tooltip', () => {
  const accounts = [
    account({ id: 'a', target: 'codex' }),
    account({ id: 'b', target: 'claude' }),
    account({ id: 'c', target: 'claude' }),
    account({ id: 'd', target: null }),
  ]
  const view = describeStatusBar(
    accounts,
    { a: ok(1), b: ok(2), c: ok(3), d: ok(4) },
    {},
    null,
    { ...settings, showAccountNames: false, showBrandLogos: true }
  )
  assert.equal(view.text, '\u{FDE20} $1 · \u{FDE21} $2 / $3 · $4')
  assert.match(view.tooltip, /Codex A · 已连接 · \$1/)
  assert.match(view.tooltip, /Claude A · 已连接 · \$3/)
})

test('counts complete rounds without turning missing or invalid data into an empty rack', () => {
  assert.equal(roundCount(undefined), null)
  assert.equal(roundCount(Infinity), null)
  assert.equal(roundCount(NaN), null)
  assert.equal(roundCount(-1), 0)
  assert.equal(roundCount(49.99), 0)
  assert.equal(roundCount(50), 1)
  assert.equal(roundCount(500), 10)
  assert.equal(roundCount(550), 11)
})

test('renders rounds in logo mode and prioritizes balances and errors over decoration', () => {
  const glyph = '\u{FDE22}'
  const options = { ...settings, showAccountNames: false, showBrandLogos: true }
  const accounts = [account({ id: 'a' }), account({ id: 'b', currency: 'CNY' })]
  const last = { a: ok(500), b: ok(50) }
  const full = describeStatusBar(accounts, last, {}, null, options)
  assert.equal(full.text, `$500 ${glyph.repeat(10)} · ¥50 ${glyph}`)
  const errors = { a: { error: 'HTTP 500', time: last.a.time } }
  assert.equal(describeStatusBar(accounts, last, errors, null, options).text, `⚠ $500 · ¥50 ${glyph}`)
  const large = describeStatusBar(accounts, { a: ok(550), b: ok(49.99) }, {}, null, options)
  assert.equal(large.text, `$550 ${glyph}×11 · ¥49`)
  const three = Array.from({ length: 3 }, () => accounts[0])
  const compact = describeStatusBar(three, last, {}, null, options)
  assert.equal(compact.text, Array(3).fill(`$500 ${glyph}×10`).join(' · '))
  const six = describeStatusBar([...three, ...three], last, {}, null, options)
  assert.equal(six.text, Array(6).fill('$500').join(' · '))
})

test('never cuts a logo in half at the status bar limit', () => {
  const prefix = 'x'.repeat(62)
  assert.equal(truncate(prefix + '\u{FDE21} $7', 64), prefix + '…')
  assert.equal(truncate(prefix + '\u{FDE20}', 64), prefix + '\u{FDE20}')
})

test('keeps a neutral balance with CLI labels and status details', () => {
  const proxies = describeStatusBar(
    [account({ id: 'a', target: 'claude' }), account({ id: 'b', name: 'B', target: 'codex' })],
    { a: ok(10), b: ok(15) },
    {},
    null,
    settings
  )
  assert.equal(proxies.text, 'Claude A：$10 · Codex B：$15')
  const failed = describeStatusBar(
    [account({ id: 'a' })],
    { a: ok(10) },
    { a: { error: 'HTTP 500', time: '2026-12-26T00:00:00.000Z' } },
    null,
    settings
  )
  assert.equal(failed.text, 'A：⚠ $10')
  assert.equal(failed.tone, 'neutral')
  assert.equal(failed.tooltip, 'A · 查询失败 · 上次 $10')

  const low = describeStatusBar([account({ id: 'a', threshold: 20 })], { a: ok(3) }, {}, null, settings)
  assert.equal(low.tone, 'neutral')
  assert.equal(low.text, 'A：$3')

  const querying = describeStatusBar([account({ id: 'a' })], { a: ok(10) }, {}, 'a', settings)
  assert.equal(querying.tone, 'neutral')
  assert.equal(querying.tooltip, 'A · 查询中 · 上次 $10')
})
