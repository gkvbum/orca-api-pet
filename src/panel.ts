import type { AccountView, AppState } from './protocol'
import { editorFor } from './editor.ts'
import { accountCard, element, loaded, proxySummary, reportTime, sorted } from './cards.ts'

const plugin = window.orca.plugin
const byId = (id: string) => document.getElementById(id)!
const add = byId('add') as HTMLButtonElement
const retry = byId('retry') as HTMLButtonElement
const editor = byId('editor') as HTMLFormElement
const dialog = document.querySelector('dialog')!
const cards = byId('cards')
const tooltip = byId('tooltip')
const notice = byId('notice')
let state: AppState
let busy = false
let draft: ReturnType<typeof editorFor> | undefined
let editing: AccountView | undefined
let previousFocus: HTMLElement | null = null

function feedback(message = '', error = false) {
  notice.textContent = message
  notice.className = error ? 'danger' : ''
  if (message) notice.scrollIntoView({ block: 'nearest' })
}

function update(next: AppState) {
  state = next
  const { accounts, settings } = next
  const alerts = byId('alerts')
  alerts.replaceChildren()
  for (const key of ['claude', 'codex'] as const) {
    if (next.configErrors[key])
      alerts.append(
        element(
          'p',
          'danger',
          '写入 ' +
            (key === 'claude' ? 'Claude Code' : 'Codex') +
            ' 配置失败 · ' +
            next.configErrors[key]
        )
      )
  }
  if (next.secretsProtection === 'unavailable')
    alerts.append(element('p', 'danger', '系统安全存储不可用，当前无法保存 API Key。'))
  const count = accounts.filter((a) => a.monitored).length
  byId('schedule').textContent = accounts.length
    ? '放哨 ' +
      count +
      '/' +
      accounts.length +
      ' · ' +
      (settings.autoRefresh ? '每 ' + settings.refreshMinutes + ' 分钟巡查' : '手动刷新')
    : ''
  const overview = byId('overview')
  overview.hidden = !editor.hidden
  add.hidden = !editor.hidden
  if (!editor.hidden) return
  retry.hidden = true
  const summary = byId('active')
  summary.hidden = !accounts.length
  summary.replaceChildren(proxySummary(next, 'claude'), proxySummary(next, 'codex'))
  const focus = (document.activeElement ?? document.body) as HTMLElement
  const id = focus.closest('article')?.dataset.id
  const action = focus.dataset.action
  tooltip.hidden = true
  // Keep unchanged cards mounted so an unrelated refresh cannot restart their recoil.
  const current = new Map(
    Array.from(cards.querySelectorAll('article'), (card) => [card.dataset.id, card])
  )
  const accountsInOrder = sorted(next)
  for (const [index, account] of accountsInOrder.entries()) {
    const old = current.get(account.id)
    const card = accountCard(account, next)
    if (old) {
      // Disabled is transient, and is reapplied by lock() below.
      card.querySelectorAll('button').forEach((button) => (button.disabled = busy))
      if (old.isEqualNode(card) && old === cards.children[index]) continue
      if (old === cards.children[index]) {
        old.replaceWith(card)
        continue
      }
    }
    cards.insertBefore(card, cards.children[index] ?? null)
  }
  while (cards.children.length > accountsInOrder.length) cards.lastElementChild!.remove()
  if (!accounts.length)
    cards.append(element('p', 'empty', '还没有账户，点击右上角弹药箱添加代理。'))
  if (action && id) previousFocus = findButton(id, action)
  lock(busy)
  if (!busy && action && id) previousFocus?.focus({ preventScroll: true })
}

function findButton(id: string, action: string) {
  const card = Array.from(cards.children).find((el) => (el as HTMLElement).dataset.id === id)
  return card?.querySelector<HTMLButtonElement>('[data-action="' + action + '"]') ?? null
}

function lock(value: boolean) {
  busy = value
  add.disabled = retry.disabled = editor.querySelector('fieldset')!.disabled = value
  cards.querySelectorAll('button').forEach((button) => (button.disabled = value))
  if (value) tooltip.hidden = true
}

async function run(task: () => Promise<void>) {
  if (busy) return
  lock(true)
  feedback()
  try {
    await task()
  } catch (error) {
    feedback(error instanceof Error ? error.message : String(error), true)
  } finally {
    lock(false)
    if (document.activeElement === document.body && editor.hidden)
      previousFocus?.focus({ preventScroll: true })
  }
}

async function load() {
  retry.hidden = true
  await run(async () => {
    feedback('正在加载账户…')
    const initial = await plugin.request('state.get')
    if (!state) update(initial)
    feedback()
  })
  retry.hidden = !!state
}

function openEditor(account?: AccountView) {
  tooltip.hidden = true
  previousFocus = account ? findButton(account.id, 'edit') : add
  feedback()
  editing = account
  add.hidden = byId('overview').hidden = true
  editor.hidden = false
  draft = editorFor(editor, state, account)
  window.scrollTo(0, 0)
}

function closeEditor() {
  editor.reset()
  draft = undefined
  editor.hidden = true
  feedback()
  update(state)
  previousFocus = editing ? (findButton(editing.id, 'edit') ?? add) : add
  editing = undefined
  if (!busy) previousFocus.focus()
}

function confirmAction(title: string, details: string, button: string, destructive = false) {
  byId('question').textContent = title
  byId('details').textContent = details
  byId('confirm').textContent = button
  byId('confirm').className = destructive ? 'danger' : 'primary'
  dialog.returnValue = 'cancel'
  tooltip.hidden = true
  return new Promise<boolean>((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), { once: true })
    dialog.showModal()
  })
}

cards.onclick = async (event) => {
  const button = (event.target as Element).closest('button')
  if (!button || busy) return
  const id = button.closest('article')!.dataset.id!
  const account = state.accounts.find((a) => a.id === id)
  if (!account) return
  const action = button.dataset.action!
  if (action === 'edit') return openEditor(account)
  if (action === 'watch') {
    await run(async () =>
      update(await plugin.request('account.setMonitored', { id, monitored: !account.monitored }))
    )
  } else {
    const target = account.target
    if (!target) return feedback('请先在「编辑」里选择 AI 类型（Claude Code 或 Codex）。', true)
    const on = loaded(account, state)
    if (!on && !account.hasKey) return feedback('请先在「编辑」里填写 API Key。', true)
    if (!on) {
      const label = target === 'claude' ? 'Claude Code' : 'Codex'
      const other = target === 'claude' ? 'Codex' : 'Claude Code'
      if (
        !(await confirmAction(
          '确认开启 ' + label + ' 代理',
          '将把「' +
            account.name +
            '」的密钥和地址写入 ' +
            (state.configPaths[target] || '对应配置文件') +
            '，仅替换同类型代理，不影响 ' +
            other +
            '。',
          '确认上膛'
        ))
      )
        return
    }
    await run(async () => {
      const next = on
        ? await plugin.request('config.disable', { id })
        : await plugin.request('config.apply', { id })
      update(next)
    })
  }
  findButton(id, action)?.focus({ preventScroll: true })
}

editor.onsubmit = (event) => {
  event.preventDefault()
  if (!draft || busy) return
  let values: ReturnType<typeof draft>
  try {
    values = draft()
  } catch (error) {
    return feedback(error instanceof Error ? error.message : String(error), true)
  }
  const { input, refreshMinutes } = values
  if (editing && !state.accounts.some((a) => a.id === editing?.id))
    return feedback('账户已删除，请关闭编辑页。', true)
  void run(async () => {
    const label = byId('save')
    const text = label.textContent
    label.textContent = '保存中…'
    try {
      const saved = await plugin.request('account.save', input)
      update(saved)
      closeEditor()
      if (refreshMinutes !== null && refreshMinutes !== saved.settings.refreshMinutes) {
        try {
          update(await plugin.request('settings.save', { refreshMinutes }))
        } catch {
          feedback('账户已保存，刷新间隔更新失败，请重新编辑。', true)
        }
      }
    } finally {
      label.textContent = text
    }
  })
}

byId('remove').onclick = async () => {
  if (!editing || busy) return
  const id = editing.id
  const warning = loaded(editing, state)
    ? '当前账户已上膛，删除不会清除 CLI 中的配置。可先退膛再删除。'
    : '此操作无法撤销。'
  if (
    await confirmAction(
      '删除「' + editing.name + '」？',
      '将删除账户及插件保存的密钥。' + warning,
      '确认删除',
      true
    )
  ) {
    await run(async () => {
      update(await plugin.request('account.remove', { id }))
      closeEditor()
    })
  }
}
add.onclick = () => openEditor()
byId('close').onclick = byId('cancel').onclick = closeEditor
retry.onclick = load

function showTip(event: Event) {
  const target = (event.target as Element).closest<HTMLElement>('[data-tip]')
  if (!target || busy || dialog.open) return
  tooltip.textContent = target.dataset.tip!
  tooltip.hidden = false
  const rect = target.getBoundingClientRect()
  const x = Math.max(
    6,
    Math.min(
      innerWidth - tooltip.offsetWidth - 6,
      rect.left + (rect.width - tooltip.offsetWidth) / 2
    )
  )
  tooltip.style.left = x + 'px'
  tooltip.style.top = (rect.top > 42 ? rect.top - tooltip.offsetHeight - 5 : rect.bottom + 5) + 'px'
}
document.addEventListener('pointerover', showTip)
document.addEventListener('focusin', (event) => {
  if ((event.target as Element).matches(':focus-visible')) showTip(event)
})
for (const event of ['pointerout', 'focusout', 'scroll', 'pointerdown']) {
  document.addEventListener(event, () => {
    tooltip.hidden = true
  })
}
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || dialog.open) return
  if (!tooltip.hidden) tooltip.hidden = true
  else if (!editor.hidden && !busy) closeEditor()
})

// The worker owns balance queries. Only the relative timestamps tick here.
const subscription = plugin.on('state.changed', update)
const timer = window.setInterval(() => {
  cards.querySelectorAll<HTMLElement>('[data-report]').forEach((el) => {
    const text = reportTime(el.dataset.report!)
    if (el.textContent !== text) el.textContent = text
  })
}, 1000)
window.addEventListener(
  'pagehide',
  () => {
    subscription.dispose()
    window.clearInterval(timer)
  },
  { once: true }
)
void load()
