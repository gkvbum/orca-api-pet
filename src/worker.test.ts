// Runs src/worker.ts's activate(orca) with the orca object Orca passes, over a mock host.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { mock } from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'
import type { Account, BalanceOk } from './protocol'

const account = (over: Partial<Account> = {}): Account => ({
  id: 'acc-1',
  name: '🐂',
  provider: 'custom',
  baseUrl: 'https://relay.example.com',
  currency: 'USD',
  threshold: null,
  monitored: true,
  customPath: '/v1/billing/balance',
  jsonPath: 'data.balance',
  authMode: 'bearer',
  ...over,
})

const ok = (balance: number): BalanceOk => ({
  kind: 'ok',
  balance,
  currency: 'USD',
  detail: 'hard_limit_usd - total_usage / 100',
  http: '200/200',
  latency: 12,
  time: '2026-12-26T00:00:00.000Z',
})

type FetchCall = { url: string; init?: { headers?: Record<string, string>; signal?: AbortSignal } }

function stubFetch(
  handler: (call: FetchCall) => { status: number; body: string }
): { calls: FetchCall[]; restore: () => void } {
  const original = globalThis.fetch
  const calls: FetchCall[] = []
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(url), init: init as FetchCall['init'] }
    calls.push(call)
    const answer = handler(call)
    return {
      ok: answer.status >= 200 && answer.status < 300,
      status: answer.status,
      text: async () => answer.body,
    }
  }) as typeof fetch
  return {
    calls,
    restore: () => {
      globalThis.fetch = original
    },
  }
}

function statusBarUpdates(host: ReturnType<typeof mockHost>): any[] {
  return host.calls
    .filter((call) => call.method === 'statusBar.update')
    .map((call) => call.params as any)
}

test('shows stored balances in the left status bar on activation', async () => {
  const host = mockHost({
    storage: { accounts: [account()], last: { 'acc-1': ok(42.9) }, errors: {} },
    secrets: { 'apikey:acc-1': 'sk-test' },
  })
  const worker = await mountWorker(main, { host })
  const updates = statusBarUpdates(host)
  assert.ok(updates.length > 0)
  const lastUpdate = updates[updates.length - 1]
  assert.equal(lastUpdate.id, 'balances')
  assert.equal(lastUpdate.text, '🐂：$42')
  assert.equal(lastUpdate.visible, true)
  assert.equal(lastUpdate.tone, 'neutral')
  assert.match(lastUpdate.tooltip, /🐂 · 已连接 · \$42/)
  await worker.deactivate()
})

test('defaults to a logo and cartridges but respects an explicit text preference', async () => {
  for (const [settings, expected] of [
    [{}, '\u{FDE20} \u{FDE22}\u{FDE22}'],
    [{ showBrandLogos: false }, 'Codex 🐂：$110'],
  ] as const) {
    const host = mockHost({
      settings,
      storage: { accounts: [account({ target: 'codex' })], last: { 'acc-1': ok(110) } },
    })
    const worker = await mountWorker(main, { host })
    try {
      assert.equal(statusBarUpdates(host).at(-1).text, expected)
    } finally {
      await worker.deactivate()
    }
  }
})

test('uses the saved logo setting while keeping failure indicators in logo mode', async () => {
  const host = mockHost({
    settings: { showBrandLogos: true },
    storage: {
      accounts: [account({ target: 'codex' })],
      last: { 'acc-1': ok(42) },
      errors: { 'acc-1': { error: 'HTTP 500', time: '2026-12-26T00:00:00.000Z' } },
    },
  })
  const worker = await mountWorker(main, { host })
  try {
    const update = statusBarUpdates(host).at(-1)
    assert.equal(update.text, '\u{FDE20} ⚠')
    assert.match(update.tooltip, /Codex 🐂 · 查询失败 · 上次 \$42/)
  } finally {
    await worker.deactivate()
  }
})

test('refresh queries the relay, stores the balance and updates the status bar', async () => {
  const fetchStub = stubFetch(() => ({
    status: 200,
    body: JSON.stringify({ data: { balance: 42.5 } }),
  }))
  try {
    const host = mockHost({
      storage: { accounts: [account()] },
      secrets: { 'apikey:acc-1': 'sk-test' },
    })
    const worker = await mountWorker(main, { host })
    const state = await worker.request('refresh.all')
    assert.equal(state.accounts[0].hasKey, true)
    assert.equal(state.last['acc-1']?.balance, 42.5)
    assert.deepEqual(state.errors, {})
    assert.equal((host.data().storage.last as any)['acc-1'].balance, 42.5)
    assert.equal(fetchStub.calls.length, 1)
    assert.equal(fetchStub.calls[0].url, 'https://relay.example.com/v1/billing/balance')
    assert.equal(fetchStub.calls[0].init?.headers?.Authorization, 'Bearer sk-test')
    assert.ok(worker.posts.some((post) => post.event === 'state.changed'))
    const updates = statusBarUpdates(host)
    assert.equal(updates[updates.length - 1].text, '🐂：$42')
    await worker.deactivate()
  } finally {
    fetchStub.restore()
  }
})

test('a reset during usage retries only that GET and clears the previous warning', async () => {
  let usageAttempts = 0
  const fetchStub = stubFetch(({ url }) => {
    if (url.endsWith('/subscription')) return { status: 200, body: '{"hard_limit_usd":15}' }
    if (!usageAttempts++) throw Error('ECONNRESET: The socket connection was closed unexpectedly')
    return { status: 200, body: '{"total_usage":416}' }
  })
  const host = mockHost({
    storage: {
      accounts: [account({ provider: 'openai' })],
      errors: { 'acc-1': { error: 'offline', time: new Date().toISOString() } },
    },
    secrets: { 'apikey:acc-1': 'test' },
    settings: { autoRefresh: false },
  })
  const worker = await mountWorker(main, { host })
  try {
    const state = await worker.request('refresh.all')
    assert.equal(fetchStub.calls.length, 3)
    assert.equal(usageAttempts, 2)
    assert.equal(state.last['acc-1'].balance, 10.84)
    assert.deepEqual(state.errors, {})
  } finally {
    await worker.deactivate()
    fetchStub.restore()
  }
})

test('persistent resets keep the balance and stop after one retry with a short message', async () => {
  const fetchStub = stubFetch(() => {
    throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } })
  })
  const host = mockHost({
    storage: { accounts: [account()], last: { 'acc-1': ok(10) } },
    secrets: { 'apikey:acc-1': 'test' },
    settings: { autoRefresh: false },
  })
  const worker = await mountWorker(main, { host })
  try {
    const state = await worker.request('refresh.all')
    assert.equal(fetchStub.calls.length, 2)
    assert.equal(state.last['acc-1'].balance, 10)
    assert.equal(state.errors['acc-1'].error, '连接中断，请稍后刷新')
  } finally {
    await worker.deactivate()
    fetchStub.restore()
  }
})

test('a failed refresh keeps the last good balance and records the error', async () => {
  const fetchStub = stubFetch(() => ({ status: 500, body: 'boom' }))
  try {
    const host = mockHost({
      storage: { accounts: [account()], last: { 'acc-1': ok(10) }, errors: {} },
      secrets: { 'apikey:acc-1': 'sk-test' },
    })
    const worker = await mountWorker(main, { host })
    const state = await worker.request('refresh.all')
    assert.equal(state.last['acc-1'].balance, 10)
    assert.match(state.errors['acc-1'].error, /HTTP 500/)
    assert.equal(fetchStub.calls.length, 1)
    const updates = statusBarUpdates(host)
    assert.equal(updates[updates.length - 1].text, '🐂：⚠ $10')
    assert.equal(updates[updates.length - 1].tone, 'neutral')
    await worker.deactivate()
  } finally {
    fetchStub.restore()
  }
})

test('saves an account, keeps its key in secrets and can remove it', async () => {
  const host = mockHost({ storage: { accounts: [] } })
  const worker = await mountWorker(main, { host })
  const saved = await worker.request('account.save', {
    name: '备用',
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com',
    apiKey: 'sk-deep-12345678',
    currency: 'CNY',
    threshold: 10,
    monitored: false,
  })
  assert.equal(saved.accounts.length, 1)
  const savedAccount = saved.accounts[0]
  assert.equal(savedAccount.hasKey, true)
  assert.equal(savedAccount.name, '备用')
  assert.equal(savedAccount.currency, 'CNY')
  assert.equal(savedAccount.threshold, 10)
  assert.deepEqual(host.data().secrets, { ['apikey:' + savedAccount.id]: 'sk-deep-12345678' })

  const removed = await worker.request('account.remove', { id: savedAccount.id })
  assert.equal(removed.accounts.length, 0)
  assert.deepEqual(host.data().secrets, {})
  await assert.rejects(() =>
    worker.request('account.save', {
      name: '',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'sk-deep-12345678',
    })
  )
  await worker.deactivate()
})

function withTempHome(run: (home: string) => Promise<void>): Promise<void> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'api-pet-config-'))
  const originalHome = process.env.HOME
  process.env.HOME = home
  return run(home).finally(() => {
    if (originalHome === undefined) delete process.env.HOME
    else process.env.HOME = originalHome
    fs.rmSync(home, { recursive: true, force: true })
  })
}

test('saving a Claude Code account writes settings.json, keeps other settings and activates it', async () => {
  await withTempHome(async (home) => {
    const claudeDir = path.join(home, '.claude')
    fs.mkdirSync(claudeDir, { recursive: true })
    fs.writeFileSync(
      path.join(claudeDir, 'settings.json'),
      JSON.stringify({ env: { KEEP: '1' }, hooks: { Stop: [{ command: 'notify' }] } })
    )
    const host = mockHost({
      storage: { accounts: [] },
      settings: { autoRefresh: false },
    })
    const worker = await mountWorker(main, { host })
    try {
      const state = await worker.request('account.save', {
        name: 'APINebula',
        provider: 'apinebula',
        baseUrl: 'https://apinebula.ai/v1/',
        apiKey: 'sk-claude-key',
        monitored: false,
        target: 'claude',
        claudeModels: ['claude-opus-5-6', 'claude-sonnet-5'],
      })
      const saved = state.accounts[0]
      assert.equal(saved.target, 'claude')
      assert.equal(state.active.claude, saved.id)
      assert.deepEqual(saved.claudeModels, ['claude-opus-5-6', 'claude-sonnet-5'])
      assert.deepEqual(state.configErrors, {})
      const body = JSON.parse(fs.readFileSync(path.join(claudeDir, 'settings.json'), 'utf8'))
      assert.equal(body.env.ANTHROPIC_BASE_URL, 'https://apinebula.ai')
      assert.equal(body.env.ANTHROPIC_AUTH_TOKEN, 'sk-claude-key')
      assert.equal(body.env.ANTHROPIC_DEFAULT_SONNET_MODEL, undefined)
      assert.deepEqual(body.modelPicker, {
        replaceBuiltInOptions: true,
        options: [
          { model: 'claude-opus-5-6', label: 'Opus 5.6' },
          { model: 'claude-sonnet-5', label: 'Sonnet 5' },
        ],
      })
      assert.equal(body.env.KEEP, '1')
      assert.deepEqual(body.hooks, { Stop: [{ command: 'notify' }] })
      assert.ok(fs.existsSync(path.join(claudeDir, 'settings.json.api-pet.bak')))
    } finally {
      await worker.deactivate()
    }
  })
})

test('switching between Claude Code accounts rewrites settings.json and tracks the active one', async () => {
  await withTempHome(async (home) => {
    const host = mockHost({
      storage: { accounts: [] },
      settings: { autoRefresh: false },
    })
    const worker = await mountWorker(main, { host })
    try {
      const first = await worker.request('account.save', {
        name: '主账号',
        provider: 'custom',
        baseUrl: 'https://a.example.com',
        apiKey: 'sk-first-key',
        monitored: false,
        target: 'claude',
      })
      const firstId = first.accounts[0].id
      const second = await worker.request('account.save', {
        name: '备用',
        provider: 'custom',
        baseUrl: 'https://b.example.com',
        apiKey: 'sk-second-key',
        monitored: false,
        target: 'claude',
      })
      const secondId = second.accounts[1].id
      assert.deepEqual(second.configErrors, {})
      assert.equal(second.active.claude, secondId)
      const file = path.join(home, '.claude', 'settings.json')
      assert.equal(
        JSON.parse(fs.readFileSync(file, 'utf8')).env.ANTHROPIC_AUTH_TOKEN,
        'sk-second-key'
      )

      const switched = await worker.request('config.apply', { id: firstId })
      assert.equal(switched.active.claude, firstId)
      assert.equal(
        JSON.parse(fs.readFileSync(file, 'utf8')).env.ANTHROPIC_AUTH_TOKEN,
        'sk-first-key'
      )

      const edited = await worker.request('account.save', {
        id: firstId,
        name: '主账号改名',
        provider: 'custom',
        baseUrl: 'https://a.example.com',
        apiKey: 'sk-first-key-v2',
        monitored: false,
        target: 'claude',
      })
      assert.equal(edited.active.claude, firstId)
      assert.equal(
        JSON.parse(fs.readFileSync(file, 'utf8')).env.ANTHROPIC_AUTH_TOKEN,
        'sk-first-key-v2'
      )

      const removed = await worker.request('account.remove', { id: firstId })
      assert.equal(removed.active.claude, null)
    } finally {
      await worker.deactivate()
    }
  })
})

test('saving a Codex account writes config.toml and preserves unrelated sections', async () => {
  await withTempHome(async (home) => {
    const codexDir = path.join(home, '.codex')
    fs.mkdirSync(codexDir, { recursive: true })
    fs.writeFileSync(
      path.join(codexDir, 'config.toml'),
      [
        'model = "old-model"',
        'model_provider = "openai"',
        '',
        '[mcp_servers.foo]',
        'command = "bar"',
        '',
        '[model_providers.custom]',
        'name = "Old"',
        'base_url = "https://old.example.com/v1"',
        'wire_api = "chat"',
        '',
      ].join('\n')
    )
    const host = mockHost({
      storage: { accounts: [] },
      settings: { autoRefresh: false },
    })
    const worker = await mountWorker(main, { host })
    try {
      const state = await worker.request('account.save', {
        name: 'APINebula',
        provider: 'custom',
        baseUrl: 'https://apinebula.ai',
        apiKey: 'codex-token',
        monitored: false,
        target: 'codex',
        codexModel: 'gpt-6.2-astra',
        codexReviewModel: 'gpt-5.6-sol',
      })
      const saved = state.accounts[0]
      assert.equal(state.active.codex, saved.id)
      assert.deepEqual(state.configErrors, {})
      const text = fs.readFileSync(path.join(codexDir, 'config.toml'), 'utf8')
      assert.match(text, /^model = "gpt-6\.2-astra"$/m)
      assert.match(text, /^review_model = "gpt-5\.6-sol"$/m)
      assert.match(text, /^model_provider = "custom"$/m)
      assert.match(text, /^base_url = "https:\/\/apinebula\.ai\/v1"$/m)
      assert.match(text, /^wire_api = "responses"$/m)
      assert.match(text, /^requires_openai_auth = true$/m)
      assert.match(text, /^experimental_bearer_token = "codex-token"$/m)
      assert.match(text, /^\[mcp_servers\.foo\]\ncommand = "bar"$/m)
      assert.ok(fs.existsSync(path.join(codexDir, 'config.toml.api-pet.bak')))
    } finally {
      await worker.deactivate()
    }
  })
})

test('each CLI has an independent active proxy and ignores stale disable requests', async () => {
  await withTempHome(async (home) => {
    const host = mockHost({
      storage: { accounts: [] },
      settings: { autoRefresh: false },
    })
    const worker = await mountWorker(main, { host })
    try {
      const claudeState = await worker.request('account.save', {
        name: 'Claude 中转',
        provider: 'custom',
        baseUrl: 'https://claude.example.com',
        apiKey: 'sk-claude-key',
        monitored: false,
        target: 'claude',
      })
      const claudeId = claudeState.accounts[0].id
      const claudeFile = path.join(home, '.claude', 'settings.json')
      const codexFile = path.join(home, '.codex', 'config.toml')
      assert.equal(claudeState.active.claude, claudeId)
      const claudeText = fs.readFileSync(claudeFile, 'utf8')

      const codexState = await worker.request('account.save', {
        name: 'Codex 中转',
        provider: 'custom',
        baseUrl: 'https://codex.example.com',
        apiKey: 'codex-token',
        monitored: false,
        target: 'codex',
        codexModel: 'first-model',
        codexReviewModel: 'review-model',
      })
      const codexId = codexState.accounts[1].id
      const both = { claude: claudeId, codex: codexId }
      assert.deepEqual(codexState.active, both)
      assert.deepEqual(host.data().storage.activeProviders, both)
      assert.deepEqual(codexState.configErrors, {})
      assert.equal(fs.readFileSync(claudeFile, 'utf8'), claudeText)
      const codexText = fs.readFileSync(codexFile, 'utf8')
      assert.match(codexText, /experimental_bearer_token = "codex-token"/)

      const off = await worker.request('config.disable', { id: claudeId })
      assert.deepEqual(off.active, { claude: null, codex: codexId })
      assert.equal(fs.readFileSync(codexFile, 'utf8'), codexText)
      const back = await worker.request('config.apply', { id: claudeId })
      assert.deepEqual(back.active, both)
      assert.equal(fs.readFileSync(codexFile, 'utf8'), codexText)

      const other = await worker.request('account.save', {
        name: '备用',
        provider: 'custom',
        baseUrl: 'https://b.example.com',
        apiKey: 'second-token',
        monitored: false,
        target: 'codex',
      })
      const otherId = other.accounts[2].id
      assert.deepEqual(other.active, { claude: claudeId, codex: otherId })
      const secondText = fs.readFileSync(codexFile, 'utf8')
      assert.match(secondText, /experimental_bearer_token = "second-token"/)
      assert.equal(/codex-token|first-model|review-model/.test(secondText), false)
      const stale = await worker.request('config.disable', { id: codexId })
      assert.deepEqual(stale.active, other.active)
      assert.equal(fs.readFileSync(codexFile, 'utf8'), secondText)
      assert.equal(fs.readFileSync(claudeFile, 'utf8'), claudeText)

      const switched = await worker.request('config.apply', { id: codexId })
      assert.deepEqual(switched.active, both)
      assert.equal(fs.readFileSync(codexFile, 'utf8'), codexText)
      const disabled = await worker.request('config.disable', { id: codexId })
      assert.deepEqual(disabled.active, { claude: claudeId, codex: null })
      assert.equal(fs.readFileSync(claudeFile, 'utf8'), claudeText)
      const direct = fs.readFileSync(codexFile, 'utf8')
      assert.equal(direct.includes('experimental_bearer_token'), false)
      assert.match(direct, /^model_provider = "openai"$/m)
      assert.equal(direct.includes('[model_providers.custom]'), false)

      await Promise.all([
        worker.request('config.apply', { id: otherId }),
        worker.request('config.apply', { id: codexId }),
      ])
      assert.deepEqual((await worker.request('state.get')).active, both)
      assert.match(fs.readFileSync(codexFile, 'utf8'), /experimental_bearer_token = "codex-token"/)
      assert.equal(fs.readFileSync(claudeFile, 'utf8'), claudeText)
    } finally {
      await worker.deactivate()
    }
  })
})

test('a failed Claude switch preserves both selections and the Codex file', async () => {
  await withTempHome(async (home) => {
    const activeProviders = { claude: 'a', codex: 'b' }
    const host = mockHost({
      storage: {
        activeProviders,
        accounts: [
          account({ id: 'a', target: 'claude' }),
          account({ id: 'b', target: 'codex' }),
          account({ id: 'c', target: 'claude' }),
        ],
      },
      secrets: { 'apikey:b': 'test-b', 'apikey:c': 'test-c' },
      settings: { autoRefresh: false },
    })
    const worker = await mountWorker(main, { host })
    try {
      await worker.request('config.apply', { id: 'b' })
      const codexFile = path.join(home, '.codex', 'config.toml')
      const before = fs.readFileSync(codexFile, 'utf8')
      fs.mkdirSync(path.join(home, '.claude'), { recursive: true })
      const claudeFile = path.join(home, '.claude', 'settings.json')
      fs.writeFileSync(claudeFile, '{broken')
      await assert.rejects(() => worker.request('config.apply', { id: 'c' }))
      const state = await worker.request('state.get')
      assert.deepEqual(state.active, activeProviders)
      assert.deepEqual(host.data().storage.activeProviders, activeProviders)
      assert.match(state.configErrors.claude ?? '', /不是有效的 JSON/)
      assert.equal(state.configErrors.codex, undefined)
      assert.equal(fs.readFileSync(codexFile, 'utf8'), before)
      assert.equal(fs.readFileSync(claudeFile, 'utf8'), '{broken')
      const next = await worker.request('config.disable', { id: 'b' })
      assert.equal(next.active.claude, 'a')
      assert.equal(next.active.codex, null)
    } finally {
      await worker.deactivate()
    }
  })
})

test('disabling the active Claude Code account clears proxy env and active', async () => {
  await withTempHome(async (home) => {
    const claudeDir = path.join(home, '.claude')
    fs.mkdirSync(claudeDir, { recursive: true })
    const file = path.join(claudeDir, 'settings.json')
    const original = JSON.stringify({ env: { KEEP: '1' } }, null, 2) + '\n'
    fs.writeFileSync(file, original)
    const host = mockHost({
      storage: { accounts: [] },
      settings: { autoRefresh: false },
    })
    const worker = await mountWorker(main, { host })
    try {
      const saved = await worker.request('account.save', {
        name: 'APINebula',
        provider: 'custom',
        baseUrl: 'https://apinebula.ai',
        apiKey: 'sk-claude-key',
        monitored: false,
        target: 'claude',
      })
      const id = saved.accounts[0].id
      assert.equal(saved.active.claude, id)
      assert.notEqual(fs.readFileSync(file, 'utf8'), original)

      const disabled = await worker.request('config.disable', { id })
      assert.equal(disabled.active.claude, null)
      const body = JSON.parse(fs.readFileSync(file, 'utf8'))
      assert.equal(body.env.ANTHROPIC_BASE_URL, undefined)
      assert.equal(body.env.ANTHROPIC_AUTH_TOKEN, undefined)
      assert.equal(body.env.KEEP, '1')
      assert.deepEqual(disabled.configErrors, {})
    } finally {
      await worker.deactivate()
    }
  })
})

test('a broken settings.json leaves the account saved and reports the config error', async () => {
  await withTempHome(async (home) => {
    const claudeDir = path.join(home, '.claude')
    fs.mkdirSync(claudeDir, { recursive: true })
    fs.writeFileSync(path.join(claudeDir, 'settings.json'), '{ broken')
    const host = mockHost({
      storage: { accounts: [] },
      settings: { autoRefresh: false },
    })
    const worker = await mountWorker(main, { host })
    try {
      const state = await worker.request('account.save', {
        name: '主账号',
        provider: 'custom',
        baseUrl: 'https://apinebula.ai',
        apiKey: 'sk-claude-key',
        monitored: false,
        target: 'claude',
      })
      assert.equal(state.accounts.length, 1)
      assert.equal(state.active.claude, null)
      assert.match(state.configErrors.claude ?? '', /不是有效的 JSON/)
      assert.equal(fs.readFileSync(path.join(claudeDir, 'settings.json'), 'utf8'), '{ broken')
    } finally {
      await worker.deactivate()
    }
  })
})

test('an account override persists, rejects invalid input and clears independently', async () => {
  const first = account({ monitored: false })
  const host = mockHost({
    storage: { accounts: [first, account({ id: 'other', refreshMinutes: 7 })] },
    settings: { refreshMinutes: 15 },
  })
  const worker = await mountWorker(main, { host })
  try {
    const save = (refreshMinutes: number | null) =>
      worker.request('account.save', { ...first, refreshMinutes })
    assert.equal((await worker.request('state.get')).accounts[0].refreshMinutes, null)
    assert.equal((await save(5)).accounts[0].refreshMinutes, 5)
    for (const invalid of [0, 1.5, 1441]) {
      await assert.rejects(() => save(invalid), /刷新间隔/)
    }
    const stored = host.data().storage.accounts as Account[]
    assert.deepEqual(stored.map((a) => a.refreshMinutes), [5, 7])
    const cleared = await save(null)
    assert.deepEqual(cleared.accounts.map((a) => a.refreshMinutes), [null, 7])
    assert.equal(host.data().settings.refreshMinutes, 15)
  } finally {
    await worker.deactivate()
  }
})

test('the worker only refreshes due accounts and reschedules inherited intervals', async () => {
  const fast = account({ refreshMinutes: 5, baseUrl: 'https://fast.example.com' })
  const other = account({ id: 'other', baseUrl: 'https://other.example.com' })
  const host = mockHost({
    storage: { accounts: [fast, other, account({ id: 'no-key' })] },
    secrets: { 'apikey:acc-1': 'test', 'apikey:other': 'test' },
    settings: { refreshMinutes: 15 },
  })
  const fetchStub = stubFetch(() => ({ status: 500, body: 'offline' }))
  const calls = () => fetchStub.calls.map((call) => new URL(call.url).hostname.split('.')[0])
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  async function advance(ms: number) {
    mock.timers.tick(ms)
    await flush()
    // A second account can be due at exactly the same instant.
    mock.timers.tick(0)
    await flush()
  }
  const minute = 60000
  try {
    const worker = await mountWorker(main, { host })
    try {
      await advance(1200)
      assert.deepEqual(calls(), ['fast', 'other'])
      await advance(5 * minute)
      assert.deepEqual(calls(), ['fast', 'other', 'fast'])
      await worker.request('settings.save', { refreshMinutes: 7 })
      await advance(2 * minute)
      await advance(3 * minute)
      assert.deepEqual(calls(), ['fast', 'other', 'fast', 'other', 'fast'])
      await worker.request('account.setMonitored', { id: fast.id, monitored: false })
      await advance(4 * minute)
      await advance(minute)
      assert.deepEqual(calls().slice(5), ['other'])
      await worker.request('account.remove', { id: other.id })
      await advance(15 * minute)
      assert.equal(calls().length, 6)
    } finally {
      await worker.deactivate()
    }
  } finally {
    mock.timers.reset()
    fetchStub.restore()
  }
})

test('manual refresh still covers all monitored accounts when scheduling is off', async () => {
  const host = mockHost({
    storage: { accounts: [account({ refreshMinutes: 1 }), account({ id: 'other' })] },
    secrets: { 'apikey:acc-1': 'test', 'apikey:other': 'test' },
    settings: { autoRefresh: false },
  })
  const fetchStub = stubFetch(() => ({ status: 200, body: '{"data":{"balance":60}}' }))
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
  try {
    const worker = await mountWorker(main, { host })
    try {
      mock.timers.tick(600000)
      await flush()
      assert.equal(fetchStub.calls.length, 0)
      await worker.request('refresh.all')
      assert.equal(fetchStub.calls.length, 2)
    } finally {
      await worker.deactivate()
    }
  } finally {
    mock.timers.reset()
    fetchStub.restore()
  }
})

test('settings.save updates the refresh interval and rejects out-of-range values', async () => {
  const host = mockHost({
    storage: { accounts: [] },
    settings: { autoRefresh: false },
  })
  const worker = await mountWorker(main, { host })
  try {
    const state = await worker.request('settings.save', { refreshMinutes: 15 })
    assert.equal(state.settings.refreshMinutes, 15)
    assert.equal(host.data().settings.refreshMinutes, 15)
    await assert.rejects(
      () => worker.request('settings.save', { refreshMinutes: 0 }),
      /刷新间隔/
    )
    await assert.rejects(
      () => worker.request('settings.save', { refreshMinutes: 5000 }),
      /刷新间隔/
    )
  } finally {
    await worker.deactivate()
  }
})

test('notifies once when the balance drops to the threshold and the command starts a round', async () => {
  const fetchStub = stubFetch(() => ({
    status: 200,
    body: JSON.stringify({ data: { balance: 3.2 } }),
  }))
  try {
    const host = mockHost({
      storage: { accounts: [account({ threshold: 20 })] },
      secrets: { 'apikey:acc-1': 'sk-test' },
      settings: { threshold: 5 },
    })
    const worker = await mountWorker(main, { host })
    const said = await worker.command('apipet.refresh')
    assert.equal(said, '子弹匣 · MagKit 正在刷新余额…')
    // Waits for the round the command started.
    const state = await worker.request('refresh.all')
    assert.equal(state.last['acc-1'].balance, 3.2)
    assert.equal(fetchStub.calls.length, 1)
    assert.equal(host.calls.filter((call) => call.method === 'notifications.show').length, 1)

    await worker.request('refresh.all')
    assert.equal(host.calls.filter((call) => call.method === 'notifications.show').length, 1)
    const updates = statusBarUpdates(host)
    assert.equal(updates[updates.length - 1].tone, 'neutral')
    await worker.deactivate()
  } finally {
    fetchStub.restore()
  }
})
