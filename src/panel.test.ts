import { assert, test } from 'orca/testing'
import { accountInput, formFor, willApply } from './editor'
import { loaded, magazine, reportTime, sorted } from './cards'
import type { AccountView, AppState, BalanceOk } from './protocol'

function makeState(over: Partial<AppState> = {}): AppState {
  return {
    accounts: [],
    last: {},
    errors: {},
    queryingId: null,
    settings: {
      refreshMinutes: 5,
      autoRefresh: true,
      threshold: 5,
      notifications: true,
      showAccountNames: true,
      showBrandLogos: false,
    },
    secretsProtection: 'os-keyring',
    active: { claude: null, codex: null },
    configErrors: {},
    configPaths: { claude: '', codex: '' },
    ...over,
  }
}

function makeAccount(over: Partial<AccountView> = {}): AccountView {
  return {
    id: 'acc-1',
    name: '主力',
    provider: 'openai',
    baseUrl: 'https://relay.example.com',
    currency: 'CNY',
    threshold: null,
    monitored: true,
    hasKey: true,
    ...over,
  }
}

const okResult: BalanceOk = {
  kind: 'ok',
  balance: 12.34,
  currency: 'CNY',
  detail: 'hard_limit_usd - total_usage / 100',
  http: '200/200',
  latency: 10,
  time: '2026-12-26T00:00:00.000Z',
}

test('firing reflects the two current selections, not monitoring or the latest query', () => {
  const a = makeAccount({ id: 'a', target: 'claude', monitored: false })
  const b = makeAccount({ id: 'b', target: 'claude' })
  const c = makeAccount({ id: 'c', target: 'codex' })
  const state = makeState({
    accounts: [c, a, b],
    active: { claude: 'a', codex: 'c' },
    queryingId: 'b',
  })
  const active = () =>
    sorted(state)
      .filter((a) => loaded(a, state))
      .map((a) => a.id)
  assert.deepEqual(active(), ['a', 'c'])
  state.active.claude = 'b'
  assert.deepEqual(active(), ['b', 'c'])
  state.active.codex = null
  assert.deepEqual(active(), ['b'])
  assert.equal(loaded(makeAccount(), state), false)
})

test('failed proxy replacement leaves the previous selection firing', () => {
  const a = makeAccount({ target: 'codex' })
  const state = makeState({
    active: { claude: null, codex: a.id },
    configErrors: { codex: '写入失败' },
  })
  assert.equal(loaded(a, state), true)
  assert.equal(loaded({ ...a, id: 'other' }, state), false)
})

test('a warning slot never creates ammunition or overrides the alert threshold', () => {
  const account = makeAccount()
  const state = makeState()
  assert.equal(magazine(account, state).count, null)
  state.last[account.id] = okResult
  assert.deepEqual(magazine(account, state), { count: 0, threshold: 5, low: false, warning: 1 })
  state.settings.threshold = 50
  state.last[account.id] = { ...okResult, balance: 50 }
  assert.deepEqual(magazine({ ...account, threshold: 1 }, state), {
    count: 1,
    threshold: 50,
    low: true,
    warning: 1,
  })
  assert.equal(magazine({ ...account, threshold: 50.01 }, state).warning, 2)
  assert.equal(magazine({ ...account, threshold: 9999 }, state).warning, 10)
})

test('report times have natural Chinese units and an invalid timestamp fallback', () => {
  const time = okResult.time
  const report = (seconds: number) => reportTime(time, Date.parse(time) + seconds * 1000)
  assert.equal(report(0), '刚刚来报')
  assert.equal(report(12), '12 秒前来报')
  assert.equal(report(60), '1 分钟前来报')
  assert.equal(report(3600), '1 小时前来报')
  assert.equal(report(86400), '1 天前来报')
  assert.equal(reportTime('bad'), '上次余额')
})

test('empty form sends only the chosen settings and a trimmed API key', () => {
  const draft = formFor()
  const input = accountInput({ ...draft, name: ' 主力 ', apiKey: ' test ' })
  assert.deepEqual(input, {
    name: '主力',
    provider: 'openai',
    baseUrl: 'https://api.openai.com',
    currency: 'CNY',
    threshold: null,
    refreshMinutes: null,
    monitored: true,
    target: null,
    apiKey: 'test',
  })
})

test('only explicit intervals populate the field and clearing it restores inheritance', () => {
  assert.equal(formFor(makeAccount()).refreshMinutes, '')
  const draft = formFor(makeAccount({ refreshMinutes: 10 }))
  assert.equal(draft.refreshMinutes, '10')
  assert.equal(accountInput({ ...draft, refreshMinutes: '' }).refreshMinutes, null)
  for (const refreshMinutes of ['0', '1.2', '1441', 'bad']) {
    assert.throws(() => accountInput({ ...draft, refreshMinutes }), /刷新间隔/)
  }
})

test('saved Claude models keep their selection order and the existing key survives an edit', () => {
  const account = makeAccount({
    target: 'claude',
    claudeModels: ['claude-opus-5-6', 'user-model', 'claude-haiku-5-5'],
  })
  const draft = formFor(account)
  const input = accountInput({ ...draft, refreshMinutes: '15' })
  assert.deepEqual(input.claudeModels, account.claudeModels)
  assert.equal(input.refreshMinutes, 15)
  assert.equal(input.id, account.id)
  assert.equal('apiKey' in input, false)
})

test('Claude model selection deduplicates while preserving the pick order', () => {
  const draft = formFor(makeAccount({ target: 'claude' }))
  const input = accountInput({
    ...draft,
    claudeModels: ['claude-sonnet-5', 'claude-haiku-5-5', 'claude-sonnet-5'],
  })
  assert.deepEqual(input.claudeModels, ['claude-sonnet-5', 'claude-haiku-5-5'])
})

test('custom billing and Codex model settings round trip independently', () => {
  const account = makeAccount({
    provider: 'custom',
    target: 'codex',
    codexModel: 'm',
    codexReviewModel: 'r',
    authMode: 'x-api-key',
    jsonPath: 'data.credit',
    customPath: '/credits',
  })
  const input = accountInput(formFor(account))
  assert.equal(input.codexModel, 'm')
  assert.equal(input.codexReviewModel, 'r')
  assert.equal(input.authMode, 'x-api-key')
  assert.equal(input.jsonPath, 'data.credit')
  assert.equal(input.customPath, '/credits')
  assert.equal('claudeModels' in input, false)
})

test('saving an inactive account does not claim to switch the active proxy', () => {
  const a = makeAccount({ target: 'claude' })
  const state = makeState({ accounts: [a], active: { claude: 'other', codex: null } })
  const draft = formFor(a)
  assert.equal(willApply(draft, state), false)
  assert.equal(willApply({ ...draft, target: 'codex' }, state), true)
  assert.equal(willApply({ ...draft, id: null }, state), true)
  state.active.claude = a.id
  assert.equal(willApply(draft, state), true)
  assert.equal(willApply({ ...draft, target: 'none' }, state), false)
})
