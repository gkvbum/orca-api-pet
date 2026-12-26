// `orca plugin test .` runs this in Node with the same runtime and checks Orca uses.
import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { AccountInput, AccountView, AppState, BalanceOk } from './protocol'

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

test('shows the empty state and imports accounts from API Pet', async () => {
  const host = mockHost({
    requests: {
      'state.get': makeState(),
      'accounts.importFromApiPet': {
        imported: 2,
        skipped: 0,
        total: 2,
        path: '/tmp/state.json',
        message: '已从 API Pet 导入 2 个账户，请在下方为它们填写 API Key。',
      },
    },
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ label: '还没有账户' }))
  assert.ok(view.find({ text: '余量哨兵' }))
  assert.ok(view.find({ text: '监控 0/0' }))
  assert.equal(view.find({ label: '刷新全部' })?.props.disabled, true)

  await view.press({ label: '从 API Pet 导入' })
  assert.ok(view.find({ text: /已从 API Pet 导入 2 个账户/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('overview reflects the schedule, monitored subset and active proxy after refresh', async () => {
  const state = makeState({
    accounts: [makeAccount({ target: 'codex' }), makeAccount({ id: 'b', monitored: false })],
    active: { claude: null, codex: 'acc-1' },
    settings: { ...makeState().settings, refreshMinutes: 15, threshold: 50 },
  })
  const host = mockHost({
    requests: {
      'state.get': state,
      'refresh.all': { ...state, settings: { ...state.settings, autoRefresh: false } },
    },
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: '监控 1/2' }))
  assert.ok(view.find({ text: '使用中 · 主力' }))
  assert.ok(view.find({ text: '已开启' }))
  assert.ok(view.find({ text: '未设置' }))
  assert.ok(view.find({ text: '全局预警线 50' }))
  assert.ok(view.find({ text: '每 15 分钟自动刷新' }))
  await view.press({ label: '刷新全部' })
  assert.ok(view.find({ text: '手动刷新' }))
  assert.equal(view.find({ text: /分钟自动刷新/ }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('failed initial load can be retried from the overview', async () => {
  let calls = 0
  const host = mockHost({
    requests: {
      'state.get': () => {
        if (++calls === 1) throw new Error('暂时不可用')
        return makeState()
      },
    },
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: /加载失败/ }))
  await view.press({ text: '重试' })
  assert.ok(view.find({ label: '还没有账户' }))
  assert.equal(view.find({ text: /加载失败/ }), null)
  assert.equal(calls, 2)
  await view.unmount()
})

test('adds an account through the form', async () => {
  let saved: AccountInput | null = null
  const host = mockHost({
    requests: {
      'state.get': () => makeState(),
      'account.save': (input) => {
        saved = input as AccountInput
        return makeState({
          accounts: [
            makeAccount({
              id: 'new-1',
              name: input.name,
              baseUrl: input.baseUrl,
              currency: input.currency ?? 'CNY',
              monitored: input.monitored !== false,
              hasKey: true,
            }),
          ],
        })
      },
    },
  })
  const view = await mount(panel, { host })
  await view.press({ text: '添加' })
  await view.type({ label: '账户名称' }, '主力')
  await view.type({ label: 'API 地址' }, 'https://relay.example.com', { replace: true })
  await view.type({ label: 'API Key' }, 'sk-test-key')
  await view.press({ text: '保存' })

  assert.deepEqual(saved, {
    name: '主力',
    provider: 'openai',
    baseUrl: 'https://relay.example.com',
    currency: 'CNY',
    threshold: null,
    monitored: true,
    target: null,
    apiKey: 'sk-test-key',
  })
  assert.ok(view.find({ text: '主力' }))
  assert.ok(view.find({ text: /待查询/ }))
  assert.equal(view.find({ label: '还没有账户' }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows a failure, then the refreshed balance', async () => {
  const account = makeAccount()
  const failed = makeState({
    accounts: [account],
    errors: {
      'acc-1': { error: 'HTTP 500：boom', time: '2026-12-26T00:00:00.000Z' },
    },
  })
  const refreshed = makeState({ accounts: [account], last: { 'acc-1': okResult } })
  const host = mockHost({
    requests: {
      'state.get': failed,
      'refresh.one': refreshed,
    },
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: /最近查询失败/ }))
  assert.ok(view.find({ text: /HTTP 500：boom/ }))

  await view.press({ label: '查询' })
  assert.ok(view.find({ text: '¥12.34' }))
  assert.ok(view.find({ text: '可用余额' }))
  assert.ok(view.find({ text: /已连接/ }))
  assert.equal(view.find({ text: /最近查询失败/ }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('adds an account configured for Claude Code and shows the applied notice', async () => {
  const saves: AccountInput[] = []
  const host = mockHost({
    requests: {
      'state.get': () => makeState(),
      'account.save': (input) => {
        saves.push(input)
        return makeState({
          accounts: [
            makeAccount({
              id: 'new-1',
              name: input.name,
              baseUrl: input.baseUrl,
              target: input.target,
              claudeModels: input.claudeModels,
              hasKey: true,
            }),
          ],
          active: { claude: 'new-1', codex: null },
        })
      },
    },
  })
  const view = await mount(panel, { host })
  await view.press({ text: '添加' })
  await view.type({ label: '账户名称' }, 'APINebula')
  await view.type({ label: 'API 地址' }, 'https://apinebula.ai', { replace: true })
  await view.type({ label: 'API Key' }, 'sk-claude-key')
  await view.select({ label: 'AI 类型' }, 'claude')
  await view.select({ label: 'Sonnet 模型' }, 'claude-opus-5-6')
  await view.press({ text: '保存并应用' })

  assert.equal(saves[0]?.target, 'claude')
  assert.deepEqual(saves[0]?.claudeModels, { sonnet: 'claude-opus-5-6' })
  assert.ok(view.find({ text: /已保存并写入 Claude Code 配置/ }))
  assert.ok(view.find({ text: /Claude Code APINebula/ }))
  assert.equal(view.find({ label: '代理' })?.props.checked, true)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('leaves every model on the default (all) option when none is picked', async () => {
  const savedInputs: AccountInput[] = []
  const host = mockHost({
    requests: {
      'state.get': () => makeState(),
      'account.save': (input) => {
        savedInputs.push(input as AccountInput)
        return makeState({
          accounts: [
            makeAccount({
              id: 'new-1',
              name: input.name,
              baseUrl: input.baseUrl,
              target: input.target,
              hasKey: true,
            }),
          ],
          active: { claude: 'new-1', codex: 'new-1' },
        })
      },
    },
  })
  const view = await mount(panel, { host })
  await view.press({ text: '添加' })
  await view.type({ label: '账户名称' }, '默认模型')
  await view.type({ label: 'API Key' }, 'sk-default-key')
  await view.select({ label: 'AI 类型' }, 'claude')
  assert.ok(view.find({ label: 'Sonnet 模型' }))
  await view.press({ text: '保存并应用' })

  await view.press({ label: '编辑' })
  await view.select({ label: 'AI 类型' }, 'codex')
  assert.ok(view.find({ label: 'Codex 模型' }))
  await view.press({ text: '保存并应用' })

  assert.deepEqual(savedInputs[0]?.claudeModels, {})
  assert.equal(savedInputs[1]?.codexModel, '')
  assert.equal(savedInputs[1]?.codexReviewModel, '')
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('asks for confirmation before enabling a proxy switch and calls config.apply', async () => {
  let appliedId = ''
  const first = makeAccount({ id: 'a1', name: '主账号', target: 'codex', codexModel: 'gpt-6.2-astra' })
  const second = makeAccount({ id: 'a2', name: '备用', target: 'codex' })
  const host = mockHost({
    requests: {
      'state.get': makeState({ accounts: [first, second], active: { claude: null, codex: null } }),
      'config.apply': ({ id }) => {
        appliedId = id
        return makeState({ accounts: [first, second], active: { claude: null, codex: id } })
      },
    },
  })
  const view = await mount(panel, { host })
  const switches = view.findAll({ label: '代理' })
  assert.equal(switches.length, 2)
  await view.toggle(switches[0])
  assert.equal(appliedId, '')
  assert.ok(view.find({ text: /确认开启 Codex 代理/ }))
  await view.press({ text: '确认开启' })
  assert.equal(appliedId, 'a1')
  assert.ok(view.find({ text: /已开启并写入 Codex 代理配置/ }))
  assert.equal(view.find({ label: '代理' })?.props.checked, true)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('turns an active proxy off without confirmation and calls config.disable', async () => {
  let disabledId = ''
  const first = makeAccount({ id: 'a1', name: '主账号', target: 'codex' })
  const host = mockHost({
    requests: {
      'state.get': makeState({ accounts: [first], active: { claude: null, codex: 'a1' } }),
      'config.disable': ({ id }) => {
        disabledId = id
        return makeState({ accounts: [first], active: { claude: null, codex: null } })
      },
    },
  })
  const view = await mount(panel, { host })
  const toggle = view.findAll({ label: '代理' })[0]
  await view.toggle(toggle)
  assert.equal(disabledId, 'a1')
  assert.ok(view.find({ text: /已关闭 Codex 代理/ }))
  assert.equal(view.find({ label: '代理' })?.props.checked, false)
  assert.equal(view.find({ text: /确认开启 Codex 代理/ }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('accounts without an AI type show a hint and clicking the switch explains what is missing', async () => {
  let applied = false
  const host = mockHost({
    requests: {
      'state.get': makeState({ accounts: [makeAccount()] }),
      'config.apply': () => {
        applied = true
        return makeState({ accounts: [makeAccount()] })
      },
    },
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: /在「编辑」里选择 AI 类型后可开关代理/ }))
  const toggle = view.findAll({ label: '代理' })[0]
  assert.ok(toggle)
  await view.toggle(toggle)
  assert.ok(view.find({ text: /请先在「编辑」里选择 AI 类型/ }))
  assert.equal(view.find({ text: /确认开启/ }), null)
  assert.equal(applied, false)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('an account without a key can still click the switch and is told to fill in the key', async () => {
  let applied = false
  const account = makeAccount({ id: 'a1', name: '缺 Key', target: 'codex', hasKey: false })
  const host = mockHost({
    requests: {
      'state.get': makeState({ accounts: [account] }),
      'config.apply': () => {
        applied = true
        return makeState({ accounts: [account] })
      },
    },
  })
  const view = await mount(panel, { host })
  const toggle = view.findAll({ label: '代理' })[0]
  assert.ok(toggle)
  await view.toggle(toggle)
  assert.ok(view.find({ text: /请先在「编辑」里填写 API Key/ }))
  assert.equal(view.find({ text: /确认开启/ }), null)
  assert.equal(applied, false)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('switching Codex only replaces the Codex proxy and keeps Claude Code enabled', async () => {
  const accounts = [
    makeAccount({ id: 'a1', name: '主账号', target: 'claude' }),
    makeAccount({ id: 'a2', name: '备用', target: 'codex' }),
    makeAccount({ id: 'a3', name: '原账号', target: 'codex' }),
  ]
  const host = mockHost({
    requests: {
      'state.get': makeState({ accounts, active: { claude: 'a1', codex: 'a3' } }),
      'config.apply': ({ id }) => makeState({ accounts, active: { claude: 'a1', codex: id } }),
    },
  })
  const view = await mount(panel, { host })
  await view.toggle(view.findAll({ label: '代理' })[1])
  assert.ok(view.find({ text: /不影响 Claude Code 代理/ }))
  await view.press({ text: '取消' })
  assert.equal(view.find({ text: /确认开启 Codex 代理/ }), null)
  assert.ok(view.find({ text: '使用中 · 原账号' }))
  await view.toggle(view.findAll({ label: '代理' })[1])
  await view.press({ text: '确认开启' })
  assert.deepEqual(
    view.findAll({ label: '代理' }).map((item) => item.props.checked),
    [true, true, false]
  )
  assert.ok(view.find({ text: '使用中 · 主账号' }))
  assert.ok(view.find({ text: '使用中 · 备用' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('changing the refresh interval in the edit screen saves it through settings.save', async () => {
  let savedMinutes: number | null = null
  const account = makeAccount()
  const host = mockHost({
    requests: {
      'state.get': makeState({ accounts: [account] }),
      'account.save': () => makeState({ accounts: [account] }),
      'settings.save': (input) => {
        savedMinutes = (input as { refreshMinutes?: number }).refreshMinutes ?? null
        return makeState({
          accounts: [account],
          settings: {
            refreshMinutes: savedMinutes ?? 5,
            autoRefresh: true,
            threshold: 5,
            notifications: true,
            showAccountNames: true,
          },
        })
      },
    },
  })
  const view = await mount(panel, { host })
  await view.press({ label: '编辑' })
  assert.equal(view.find({ label: '刷新间隔（分钟）' })?.props.value, '5')
  await view.type({ label: '刷新间隔（分钟）' }, '15', { replace: true })
  await view.press({ text: '保存' })
  assert.equal(savedMinutes, 15)
  assert.ok(view.find({ text: /每 15 分钟自动刷新/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows a config write error from the worker', async () => {
  const host = mockHost({
    requests: {
      'state.get': makeState({
        accounts: [makeAccount({ target: 'claude' })],
        configErrors: {
          claude: '~/.claude/settings.json 不是有效的 JSON，未修改配置',
        },
      }),
    },
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: /写入 Claude Code 配置失败/ }))
  assert.ok(view.find({ text: /不是有效的 JSON/ }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('opens the edit account screen with the selected account', async () => {
  const first = makeAccount({ id: 'a1', name: '甲' })
  const second = makeAccount({ id: 'a2', name: '乙' })
  const host = mockHost({
    requests: { 'state.get': makeState({ accounts: [first, second] }) },
  })
  const view = await mount(panel, { host })
  assert.equal(view.find({ text: '编辑账户' }), null)

  const editButtons = view.findAll({ label: '编辑' })
  assert.equal(editButtons.length, 2)
  await view.press(editButtons[1])

  assert.ok(view.find({ text: '编辑账户' }))
  assert.equal(view.find({ label: '账户名称' })?.props.value, '乙')
  assert.ok(view.find({ label: 'API Key' }))
  assert.equal(view.find({ label: '甲' }), null)
  await view.press({ text: '取消' })
  assert.equal(view.find({ text: '编辑账户' }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('edits without resending the key and deletes after confirming', async () => {
  const saves: AccountInput[] = []
  let removedId = ''
  const account = makeAccount()
  const host = mockHost({
    requests: {
      'state.get': makeState({ accounts: [account] }),
      'account.save': (input) => {
        saves.push(input)
        return makeState({ accounts: [{ ...account, name: input.name }] })
      },
      'account.remove': ({ id }) => {
        removedId = id
        return makeState({ accounts: [] })
      },
    },
  })
  const view = await mount(panel, { host })

  await view.press({ label: '编辑' })
  await view.type({ label: '账户名称' }, '新名字', { replace: true })
  await view.press({ text: '保存' })
  const savedInput = saves[0]
  assert.equal(savedInput?.id, 'acc-1')
  assert.equal(savedInput?.name, '新名字')
  assert.equal('apiKey' in (savedInput ?? {}), false)
  assert.ok(view.find({ text: '新名字' }))

  await view.press({ label: '删除' })
  assert.ok(view.find({ text: '确认删除' }))
  await view.press({ text: '确认删除' })
  assert.equal(removedId, 'acc-1')
  assert.ok(view.find({ label: '还没有账户' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('groups accounts by AI type and shows the Claude / Codex logos', async () => {
  const codexA = makeAccount({ id: 'c1', name: 'Codex 甲', target: 'codex' })
  const claudeA = makeAccount({ id: 'l1', name: 'Claude 甲', target: 'claude' })
  const balanceOnly = makeAccount({ id: 'n1', name: '仅余额', threshold: 30, currency: 'USD' })
  const codexB = makeAccount({ id: 'c2', name: 'Codex 乙', target: 'codex' })
  const host = mockHost({
    requests: {
      'state.get': makeState({ accounts: [codexA, claudeA, balanceOnly, codexB] }),
    },
  })
  const view = await mount(panel, { host })
  const tree = JSON.stringify(view.tree())
  const pos = (name: string): number => tree.indexOf(name)
  assert.ok(pos('Claude 甲') < pos('Codex 甲'))
  assert.ok(pos('Codex 甲') < pos('Codex 乙'))
  assert.ok(pos('Codex 乙') < pos('仅余额'))
  assert.match(tree, /assets\/claude\.png/)
  assert.match(tree, /assets\/codex\.png/)
  assert.match(tree, /assets\/wave\.png/)
  assert.equal(view.findAll({ label: '监控' }).length, 4)
  const dividers = view.findAll({ type: 'Separator' })
  assert.equal(dividers.filter((item) => item.props.orientation === 'vertical').length, 4)
  assert.ok(view.find({ text: '预警线 $30' }))
  assert.equal(view.findAll({ text: /^预警线 / }).length, 4)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})
