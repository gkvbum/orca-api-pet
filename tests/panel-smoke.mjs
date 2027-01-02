// Run with Playwright and TypeScript available in the test environment.
import { chromium } from 'playwright'
import ts from 'typescript'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

const root = process.cwd()
const browser = await chromium.launch()
try {
  const page = await browser.newPage({
    viewport: { width: 378, height: 690 },
    deviceScaleFactor: 2,
  })
  page.setDefaultTimeout(3500)
  const errors = []
  page.on('pageerror', (e) => {
    errors.push(e.message)
    console.error(e)
  })
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== 'https://magkit.test') return route.abort()
    const file = path.join(root, url.pathname)
    if (file.endsWith('.ts')) {
      const body = ts.transpileModule(await readFile(file, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText
      return route.fulfill({ body, contentType: 'text/javascript' })
    }
    return route.fulfill({ path: file })
  })
  await page.addInitScript(() => {
    let send,
      first = true
    const account = {
      provider: 'openai',
      target: 'claude',
      currency: 'USD',
      hasKey: true,
      threshold: 5,
      monitored: true,
    }
    const result = (balance, seconds) => ({
      kind: 'ok',
      balance,
      time: new Date(Date.now() - seconds * 1000).toISOString(),
    })
    const data = (window.model = {
      accounts: [
        { ...account, id: 'a', name: '琥珀', baseUrl: 'https://amber.example.com' },
        {
          ...account,
          id: 'b',
          name: '夜航',
          baseUrl: 'https://night.example.com',
          monitored: false,
          threshold: 30,
        },
        {
          ...account,
          id: 'c',
          name: '星云',
          baseUrl: 'https://nova.example.com',
          target: 'codex',
          threshold: 100,
        },
      ],
      active: { claude: 'a', codex: 'c' },
      last: { a: result(365.2, 12), b: result(28.6, 480), c: result(500, 32) },
      errors: {},
      configErrors: {},
      configPaths: {},
      secretsProtection: 'os-keyring',
      queryingId: null,
      settings: { autoRefresh: true, refreshMinutes: 15, threshold: 5 },
    })
    window.calls = []
    window.orca = {
      plugin: {
        on(name, fn) {
          send = window.send = () => fn(structuredClone(data))
          return { dispose() {} }
        },
        async request(method, input) {
          window.calls.push([method, input])
          if (first) {
            first = false
            throw Error('加载失败')
          }
          if (window.fail) {
            window.fail = false
            throw Error('保存失败')
          }
          const acc = data.accounts.find((a) => a.id === input?.id)
          if (method === 'account.setMonitored') acc.monitored = input.monitored
          if (method === 'config.disable') data.active[acc.target] = null
          if (method === 'config.apply') data.active[acc.target] = acc.id
          if (method === 'account.remove')
            data.accounts = data.accounts.filter((a) => a.id !== acc.id)
          if (method === 'account.save') {
            if (acc) Object.assign(acc, input)
            else data.accounts.push({ ...input, id: 'new', hasKey: true })
          }
          if (method === 'settings.save') Object.assign(data.settings, input)
          return structuredClone(data)
        },
      },
    }
  })
  await page.goto('https://magkit.test/src/panel.html')
  const click = (s) => page.locator(s).click()
  const fire = () => page.locator('.firing').evaluateAll((els) => els.map((el) => el.dataset.id))
  await click('#retry')
  await page.waitForSelector('.firing')
  assert.equal(await page.innerText('#schedule'), '已监控 2/3 个账户')
  assert.deepEqual(await fire(), ['a', 'c'])
  assert.equal(await page.locator('.alert').count(), 4)
  assert.equal(await page.locator('article[data-id=b] .rack img').count(), 0)
  assert.deepEqual(
    await page.locator('.rack img').evaluateAll((rounds) => [
      ...new Set(rounds.map((img) => img.getAttribute('src'))),
    ]),
    ['../assets/kit/round.png']
  )
  const marker = (slot) =>
    page.locator(slot).evaluate((el) => getComputedStyle(el, '::after').backgroundColor)
  const markers = await Promise.all([
    marker('[data-id=a] .rack .alert'),
    marker('[data-id=a] .rack span:nth-child(2)'),
    marker('[data-id=c] .rack span:nth-child(3)'),
  ])
  assert.equal(new Set(markers).size, 3)
  assert.equal(
    await page.locator('img').evaluateAll((els) => els.every((el) => el.naturalWidth > 0)),
    true
  )
  const anim = () => page.evaluate(() => document.getAnimations().map((a) => a.currentTime))
  const start = await anim()
  assert.equal(start.length, 6)
  await page.waitForTimeout(850)
  assert.ok((await anim()).every((v, i) => v > start[i] + 700))
  assert.equal(await page.evaluate(() => calls.length), 2)
  await page.evaluate(() => {
    model.errors.a = { error: 'HTTP 401' }
    send()
  })
  assert.equal(await page.locator('[data-id=a] .summary small').innerText(), '上次余额')
  assert.ok(await page.locator('[data-id=a] p').isVisible())
  assert.deepEqual(await fire(), ['a', 'c'])
  await page.evaluate(() => {
    model.errors = {}
    send()
  })
  if (process.env.SHOTS) {
    await page.evaluate(() =>
      document.getAnimations().forEach((a) => {
        a.pause()
        a.currentTime = 32
      })
    )
    await page.screenshot({ path: path.join(process.env.SHOTS, 'MagKit-live.png') })
  }
  await page.evaluate(() => {
    model.accounts[2].name = '星云 · 亚太开发组专属长上下文高速线路'
    send()
  })
  for (const width of [270, 296, 360, 480]) {
    await page.setViewportSize({ width, height: 690 })
    const [over, visible, wrapped] = await page.evaluate(() => {
      const [a, b] = document.querySelectorAll('.proxy')
      return [
        document.body.scrollWidth > innerWidth,
        b.lastChild.getBoundingClientRect().right <= innerWidth - 6,
        b.offsetTop > a.offsetTop,
      ]
    })
    assert.ok(!over && visible && wrapped, 'long name overflow at ' + width)
    if (width === 296 && process.env.SHOTS)
      await page.screenshot({ path: path.join(process.env.SHOTS, 'MagKit-compact.png') })
  }
  await page.setViewportSize({ width: 296, height: 690 })
  await page.hover('#add')
  assert.equal(await page.locator('#tooltip').innerText(), '添加代理')
  await click('[data-id=b] .chamber')
  await page.keyboard.press('Escape')
  assert.deepEqual(await fire(), ['a', 'c'])
  await page.evaluate(() => (window.fail = true))
  await click('[data-id=b] .chamber')
  await click('#confirm')
  await page.waitForSelector('#notice.danger')
  assert.deepEqual(await fire(), ['a', 'c'])
  await click('[data-id=b] .chamber')
  await click('#confirm')
  await page.waitForSelector('[data-id=b].firing')
  assert.deepEqual(await fire(), ['b', 'c'])
  await click('[data-id=b] .watch')
  assert.equal(await page.innerText('#schedule'), '已监控 3/3 个账户')
  assert.equal(await page.getAttribute('[data-id=b] .watch', 'aria-pressed'), 'true')
  assert.deepEqual(await fire(), ['b', 'c'])
  await click('[data-id=b] .chamber')
  assert.deepEqual(await fire(), ['c'])
  await click('[data-id=a] .edit')
  assert.equal(await page.inputValue('[name=name]'), '琥珀')
  assert.equal(await page.inputValue('[name=refreshMinutes]'), '')
  assert.equal(await page.getAttribute('[name=refreshMinutes]', 'placeholder'), '全局默认 15 分钟')
  await page.fill('[name=name]', '琥珀测试')
  await page.fill('[name=refreshMinutes]', '10')
  await page.evaluate(() => {
    window.fail = true
    send()
  })
  await click('#save')
  assert.equal(await page.innerText('#notice'), '保存失败')
  await click('#save')
  assert.equal(await page.evaluate(() => model.settings.refreshMinutes), 15)
  assert.equal(await page.evaluate(() => model.accounts[0].refreshMinutes), 10)
  assert.equal(await page.evaluate(() => calls.some(([name]) => name === 'settings.save')), false)
  assert.equal(
    await page.evaluate(() =>
      calls.filter((c) => c[0] === 'account.save').some((c) => 'apiKey' in c[1])
    ),
    false
  )
  await click('[data-id=a] .edit')
  assert.equal(await page.inputValue('[name=refreshMinutes]'), '10')
  await page.fill('[name=refreshMinutes]', '')
  await click('#save')
  assert.equal(await page.evaluate(() => model.accounts[0].refreshMinutes), null)
  await click('[data-id=a] .edit')
  await click('#remove')
  await click('#confirm')
  await page.waitForSelector('[data-id=a]', { state: 'detached' })
  await click('#add')
  await page.fill('[name=name]', '演示')
  await page.fill('[name=apiKey]', 'sample')
  await page.selectOption('[name=target]', 'codex')
  await page.selectOption('[name=provider]', 'custom')
  await page.fill('[name=jsonPath]', 'data.credit')
  await click('#save')
  await page.waitForSelector('[data-id=new]')
  assert.equal(await page.evaluate(() => model.accounts.at(-1).jsonPath), 'data.credit')
  assert.equal(await page.evaluate(() => model.accounts.at(-1).codexModel), '')
  await page.evaluate(() => {
    model.accounts.at(-1).hasKey = false
    send()
  })
  await click('[data-id=new] .chamber')
  assert.ok((await page.innerText('#notice')).includes('API Key'))
  await page.evaluate(() => {
    model.accounts.at(-1).target = null
    send()
  })
  await click('[data-id=new] .chamber')
  assert.ok((await page.innerText('#notice')).includes('AI 类型'))
  await page.emulateMedia({ reducedMotion: 'reduce' })
  assert.equal((await anim()).length, 0)
  await page.evaluate(() => {
    model.accounts = []
    send()
  })
  assert.ok((await page.innerText('#cards')).includes('还没有账户'))
  assert.equal(await page.isVisible('#schedule'), false)
  assert.deepEqual(errors, [])
  console.log('Panel smoke checks passed')
} finally {
  await browser.close()
}
