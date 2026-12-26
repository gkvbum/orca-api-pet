// No build step: Orca strips the types and compiles the JSX when the panel loads.
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  EmptyState,
  Grid,
  Heading,
  IconButton,
  Image,
  Input,
  plugin,
  read,
  RelativeTime,
  Row,
  Select,
  Separator,
  set,
  Stack,
  Switch,
  Text,
  update,
  type PanelContext,
} from 'orca'
import { PRESETS } from './queries'
import type {
  AccountView,
  AccountInput,
  AppState,
  AuthMode,
  BalanceOk,
  CodingTarget,
  CurrencyCode,
  ProviderId,
} from './protocol'
import { currencySymbol, effectiveThreshold } from './status'

type FormTarget = 'none' | CodingTarget

type FormState = {
  id: string | null
  name: string
  provider: ProviderId
  baseUrl: string
  apiKey: string
  currency: CurrencyCode
  threshold: string
  refreshMinutes: string
  monitored: boolean
  customPath: string
  jsonPath: string
  authMode: AuthMode
  target: FormTarget
  claudeSonnet: string
  claudeOpus: string
  claudeFable: string
  claudeHaiku: string
  codexModel: string
  codexReviewModel: string
}

type Notice = { tone: 'success' | 'warning' | 'danger'; text: string }

function emptyForm(refreshMinutes: string): FormState {
  return {
    id: null,
    name: '',
    provider: 'openai',
    baseUrl: PRESETS.openai,
    apiKey: '',
    currency: 'CNY',
    threshold: '',
    refreshMinutes,
    monitored: true,
    customPath: '',
    jsonPath: 'data.balance',
    authMode: 'bearer',
    target: 'none',
    claudeSonnet: '',
    claudeOpus: '',
    claudeFable: '',
    claudeHaiku: '',
    codexModel: '',
    codexReviewModel: '',
  }
}

const stateAtom = atom<AppState | null>(null)
const formAtom = atom<FormState>(emptyForm(''))
const formOpenAtom = atom(false)
const busyAtom = atom(false)
const noticeAtom = atom<Notice | null>(null)
const confirmDeleteAtom = atom<string | null>(null)
const pendingEnableAtom = atom<string | null>(null)

const PROVIDER_OPTIONS: readonly { value: ProviderId; label: string }[] = [
  { value: 'openai', label: 'OpenAI / 兼容账单接口' },
  { value: 'apinebula', label: 'APINebula' },
  { value: 'deepseek', label: 'DeepSeek' },
  { value: 'openrouter', label: 'OpenRouter' },
  { value: 'siliconflow', label: 'SiliconFlow' },
  { value: 'moonshot', label: 'Moonshot' },
  { value: 'custom', label: '自定义 JSON 接口' },
]
const CURRENCY_OPTIONS: readonly { value: CurrencyCode; label: string }[] = [
  { value: 'CNY', label: '人民币 ¥' },
  { value: 'USD', label: '美元 $' },
]
const AUTH_OPTIONS: readonly { value: AuthMode; label: string }[] = [
  { value: 'bearer', label: 'Authorization: Bearer' },
  { value: 'api-key', label: 'Api-Key 请求头' },
  { value: 'x-api-key', label: 'x-api-key 请求头' },
  { value: 'query', label: 'URL 参数 api_key' },
]
const TARGET_OPTIONS: readonly { value: FormTarget; label: string }[] = [
  { value: 'none', label: '仅余额查询（不写配置）' },
  { value: 'claude', label: 'Claude Code' },
  { value: 'codex', label: 'Codex' },
]
const MODEL_DEFAULT_VALUE = '__default__'
const MODEL_DEFAULT_OPTION = { value: MODEL_DEFAULT_VALUE, label: '默认（全部）' }
const CLAUDE_MODEL_OPTIONS: readonly { value: string; label: string }[] = [
  MODEL_DEFAULT_OPTION,
  { value: 'claude-opus-5-6', label: 'claude-opus-5-6' },
  { value: 'claude-sonnet-5-6', label: 'claude-sonnet-5-6' },
  { value: 'claude-fable-5-2', label: 'claude-fable-5-2' },
  { value: 'claude-haiku-5-5', label: 'claude-haiku-5-5' },
]
const CODEX_MODEL_OPTIONS: readonly { value: string; label: string }[] = [
  MODEL_DEFAULT_OPTION,
  { value: 'gpt-6.3-astra', label: 'gpt-6.3-astra' },
  { value: 'gpt-6.2-astra', label: 'gpt-6.2-astra' },
  { value: 'gpt-6.2-sol', label: 'gpt-6.2-sol' },
  { value: 'gpt-5.6-sol', label: 'gpt-5.6-sol' },
]

// Keeps a saved model that is not in the preset list selectable instead of showing a blank box.
function modelOptions(
  options: readonly { value: string; label: string }[],
  current: string
): readonly { value: string; label: string }[] {
  const value = current.trim()
  if (!value || options.some((option) => option.value === value)) return options
  return [...options, { value, label: value }]
}

function modelValue(value: string): string {
  return value.trim() || MODEL_DEFAULT_VALUE
}

function pickedModel(value: string): string {
  return value === MODEL_DEFAULT_VALUE ? '' : value
}

function needsCustom(provider: ProviderId): boolean {
  return provider === 'custom' || provider === 'apinebula'
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function relativeAt(time: string | undefined): number | null {
  if (!time) return null
  const ms = Date.parse(time)
  return Number.isFinite(ms) ? ms : null
}

function formatBalance(account: AccountView, result: BalanceOk | undefined): string {
  if (result?.kind !== 'ok' || !Number.isFinite(result.balance)) return '—'
  return `${currencySymbol(account.currency)}${Number(result.balance).toFixed(2)}`
}

function statusBadge(
  account: AccountView,
  state: AppState
): { tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger'; text: string } {
  if (state.queryingId === account.id) return { tone: 'accent', text: '查询中' }
  if (state.errors[account.id]) return { tone: 'danger', text: '查询失败' }
  if (!account.hasKey) return { tone: 'warning', text: '未配置 Key' }
  const result = state.last[account.id]
  if (result?.kind === 'ok') {
    const low = Number(result.balance) <= effectiveThreshold(account, state.settings)
    return low
      ? { tone: 'warning', text: '余额偏低' }
      : { tone: 'success', text: '已连接' }
  }
  return { tone: 'neutral', text: '待查询' }
}

function settingsRefreshText(): string {
  const state = read(stateAtom)
  return String(state?.settings.refreshMinutes ?? 5)
}

async function refreshAll(): Promise<void> {
  set(busyAtom, true)
  set(noticeAtom, null)
  try {
    set(stateAtom, await plugin.request('refresh.all', undefined, { timeoutMs: 120000 }))
  } catch (error) {
    set(noticeAtom, { tone: 'danger', text: `刷新失败：${messageOf(error)}` })
  } finally {
    set(busyAtom, false)
  }
}

async function refreshOne(id: string): Promise<void> {
  set(busyAtom, true)
  set(noticeAtom, null)
  try {
    set(stateAtom, await plugin.request('refresh.one', { id }, { timeoutMs: 60000 }))
  } catch (error) {
    set(noticeAtom, { tone: 'danger', text: `查询失败：${messageOf(error)}` })
  } finally {
    set(busyAtom, false)
  }
}

async function importApiPet(): Promise<void> {
  set(busyAtom, true)
  set(noticeAtom, null)
  try {
    const result = await plugin.request('accounts.importFromApiPet')
    set(noticeAtom, {
      tone: result.imported > 0 ? 'success' : 'warning',
      text: result.message,
    })
    set(stateAtom, await plugin.request('state.get'))
  } catch (error) {
    set(noticeAtom, { tone: 'danger', text: `导入失败：${messageOf(error)}` })
  } finally {
    set(busyAtom, false)
  }
}

function startAdd(): void {
  set(formAtom, emptyForm(settingsRefreshText()))
  set(formOpenAtom, true)
  set(confirmDeleteAtom, null)
}

function startEdit(account: AccountView): void {
  set(formAtom, {
    id: account.id,
    name: account.name,
    provider: account.provider,
    baseUrl: account.baseUrl || PRESETS[account.provider] || '',
    apiKey: '',
    currency: account.currency,
    threshold: account.threshold === null ? '' : String(account.threshold),
    refreshMinutes: settingsRefreshText(),
    monitored: account.monitored,
    customPath: account.customPath ?? '',
    jsonPath: account.jsonPath ?? 'data.balance',
    authMode: account.authMode ?? 'bearer',
    target: account.target ?? 'none',
    claudeSonnet: account.claudeModels?.sonnet ?? '',
    claudeOpus: account.claudeModels?.opus ?? '',
    claudeFable: account.claudeModels?.fable ?? '',
    claudeHaiku: account.claudeModels?.haiku ?? '',
    codexModel: account.codexModel ?? '',
    codexReviewModel: account.codexReviewModel ?? '',
  })
  set(formOpenAtom, true)
  set(confirmDeleteAtom, null)
}

function cancelForm(): void {
  set(formOpenAtom, false)
}

function patchForm(patch: Partial<FormState>): void {
  update(formAtom, (form) => ({ ...form, ...patch }))
}

function changeProvider(provider: ProviderId): void {
  update(formAtom, (form) => {
    const previousPreset = PRESETS[form.provider]
    const nextPreset = PRESETS[provider]
    const baseUrl =
      !form.baseUrl.trim() || form.baseUrl.trim() === previousPreset
        ? nextPreset || form.baseUrl
        : form.baseUrl
    return { ...form, provider, baseUrl }
  })
}

async function saveForm(): Promise<void> {
  const form = read(formAtom)
  const thresholdText = form.threshold.trim()
  const refreshText = form.refreshMinutes.trim()
  const refreshMinutes = refreshText === '' ? null : Number(refreshText)
  if (
    refreshMinutes !== null &&
    (!Number.isInteger(refreshMinutes) || refreshMinutes < 1 || refreshMinutes > 1440)
  ) {
    set(noticeAtom, { tone: 'danger', text: '刷新间隔需为 1–1440 之间的整数分钟' })
    return
  }
  const input: AccountInput = {
    ...(form.id ? { id: form.id } : {}),
    name: form.name.trim(),
    provider: form.provider,
    baseUrl: form.baseUrl.trim(),
    currency: form.currency,
    threshold: thresholdText === '' ? null : Number(thresholdText),
    monitored: form.monitored,
    target: form.target === 'none' ? null : form.target,
  }
  if (form.apiKey.trim()) input.apiKey = form.apiKey.trim()
  if (needsCustom(form.provider)) {
    input.customPath = form.customPath.trim()
    input.jsonPath = form.jsonPath.trim()
    input.authMode = form.authMode
  }
  if (form.target === 'claude') {
    const models: NonNullable<AccountInput['claudeModels']> = {}
    if (form.claudeSonnet.trim()) models.sonnet = form.claudeSonnet.trim()
    if (form.claudeOpus.trim()) models.opus = form.claudeOpus.trim()
    if (form.claudeFable.trim()) models.fable = form.claudeFable.trim()
    if (form.claudeHaiku.trim()) models.haiku = form.claudeHaiku.trim()
    input.claudeModels = models
  } else if (form.target === 'codex') {
    input.codexModel = form.codexModel.trim()
    input.codexReviewModel = form.codexReviewModel.trim()
  }
  set(busyAtom, true)
  set(noticeAtom, null)
  try {
    const saved = await plugin.request('account.save', input)
    let next = saved
    if (refreshMinutes !== null && refreshMinutes !== saved.settings.refreshMinutes) {
      next = await plugin.request('settings.save', { refreshMinutes })
    }
    set(stateAtom, next)
    set(formOpenAtom, false)
    if (input.target) {
      const label = input.target === 'claude' ? 'Claude Code' : 'Codex'
      const failure = next.configErrors[input.target]
      set(
        noticeAtom,
        failure
          ? { tone: 'warning', text: `账户已保存，但写入 ${label} 配置失败：${failure}` }
          : {
              tone: 'success',
              text: `已保存并写入 ${label} 配置。`,
            }
      )
    }
  } catch (error) {
    set(noticeAtom, { tone: 'danger', text: messageOf(error) })
  } finally {
    set(busyAtom, false)
  }
}

async function applyAccount(id: string): Promise<void> {
  set(busyAtom, true)
  set(noticeAtom, null)
  try {
    const next = await plugin.request('config.apply', { id })
    set(stateAtom, next)
    const account = next.accounts.find((item) => item.id === id)
    const label = account?.target === 'claude' ? 'Claude Code' : 'Codex'
    set(noticeAtom, {
      tone: 'success',
      text: `已开启并写入 ${label} 代理配置。`,
    })
  } catch (error) {
    try {
      set(stateAtom, await plugin.request('state.get'))
    } catch {
      // Keep the state we already have.
    }
    set(noticeAtom, { tone: 'danger', text: `开启失败：${messageOf(error)}` })
  } finally {
    set(busyAtom, false)
  }
}

async function disableAccount(id: string, label: string): Promise<void> {
  set(busyAtom, true)
  set(noticeAtom, null)
  try {
    const next = await plugin.request('config.disable', { id })
    set(stateAtom, next)
    set(noticeAtom, { tone: 'success', text: `已关闭 ${label} 代理，代理配置已清除。` })
  } catch (error) {
    try {
      set(stateAtom, await plugin.request('state.get'))
    } catch {
      // Keep the state we already have.
    }
    set(noticeAtom, { tone: 'danger', text: `关闭失败：${messageOf(error)}` })
  } finally {
    set(busyAtom, false)
  }
}

function toggleProxy(account: AccountView, checked: boolean, label: string): void {
  set(pendingEnableAtom, null)
  if (checked) {
    set(noticeAtom, null)
    set(pendingEnableAtom, account.id)
    return
  }
  void disableAccount(account.id, label)
}

// The switch is always clickable: say what is missing instead of disabling it.
function handleProxyToggle(account: AccountView, checked: boolean, label: string | null): void {
  if (!label) {
    if (checked) {
      set(noticeAtom, {
        tone: 'warning',
        text: '请先在「编辑」里选择 AI 类型（Claude Code 或 Codex）。',
      })
    }
    return
  }
  if (checked && !account.hasKey) {
    set(noticeAtom, { tone: 'warning', text: '请先在「编辑」里填写 API Key。' })
    return
  }
  toggleProxy(account, checked, label)
}

async function removeAccount(id: string): Promise<void> {
  set(busyAtom, true)
  set(noticeAtom, null)
  try {
    set(stateAtom, await plugin.request('account.remove', { id }))
    set(confirmDeleteAtom, null)
    if (read(formAtom).id === id) set(formOpenAtom, false)
  } catch (error) {
    set(noticeAtom, { tone: 'danger', text: messageOf(error) })
  } finally {
    set(busyAtom, false)
  }
}

async function toggleMonitored(id: string, monitored: boolean): Promise<void> {
  set(noticeAtom, null)
  try {
    set(stateAtom, await plugin.request('account.setMonitored', { id, monitored }))
  } catch (error) {
    set(noticeAtom, { tone: 'danger', text: messageOf(error) })
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('state.changed', (payload) => {
      set(stateAtom, payload)
    })
  )
  void loadAccounts()
}

async function loadAccounts(): Promise<void> {
  set(noticeAtom, null)
  try {
    const state = await plugin.request('state.get')
    if (!read(stateAtom)) set(stateAtom, state)
  } catch (error) {
    if (!read(stateAtom)) {
      set(noticeAtom, { tone: 'danger', text: `加载失败：${messageOf(error)}` })
    }
  }
}

function renderAlerts(state: AppState, notice: Notice | null) {
  return (
    <>
      {state.configErrors &&
        (Object.entries(state.configErrors) as [CodingTarget, string | undefined][]).map(
          ([target, error]) =>
            error ? (
              <Callout
                key={target}
                tone="danger"
                title={`写入 ${target === 'claude' ? 'Claude Code' : 'Codex'} 配置失败`}
              >
                <Text size="sm">{error}</Text>
              </Callout>
            ) : null
        )}

      {state.secretsProtection === 'unavailable' && (
        <Callout tone="warning" title="系统安全存储不可用">
          当前无法保存 API Key；已有的账户仍可显示上次余额。
        </Callout>
      )}

      {notice && (
        <Callout tone={notice.tone}>
          <Text size="sm">{notice.text}</Text>
        </Callout>
      )}
    </>
  )
}

function renderAccountEditor(state: AppState, form: FormState, busy: boolean) {
  const editing = form.id !== null
  const existing = editing ? state.accounts.find((item) => item.id === form.id) : undefined
  const hasSavedKey = Boolean(existing?.hasKey)
  const targetPath = form.target === 'claude' ? '~/.claude/settings.json' : '~/.codex/config.toml'
  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Heading>{editing ? '编辑账户' : '添加账户'}</Heading>
        <IconButton
          icon="close"
          label="关闭"
          tooltip="关闭"
          size="xs"
          variant="ghost"
          onPress={cancelForm}
          disabled={busy}
        />
      </Row>
      <Separator />

      <Stack gap="sm">
        <Heading level={2}>账户与接口</Heading>
        <Grid columns={2} minItemWidth="lg" gap="sm">
          <Input
            label="账户名称"
            value={form.name}
            placeholder="例如：主力账号"
            maxLength={80}
            onChange={(value) => patchForm({ name: value })}
          />
          <Select
            label="接口类型"
            value={form.provider}
            options={PROVIDER_OPTIONS}
            onChange={(value) => changeProvider(value as ProviderId)}
          />
          <Input
            label="API 地址"
            value={form.baseUrl}
            placeholder={PRESETS[form.provider] || 'https://...'}
            onChange={(value) => patchForm({ baseUrl: value })}
          />
          <Input
            label="API Key"
            type="password"
            value={form.apiKey}
            placeholder={editing ? '留空则保留现有密钥' : 'sk-...'}
            onChange={(value) => patchForm({ apiKey: value })}
          />
          {needsCustom(form.provider) && (
            <>
              <Input
                label="余额接口路径"
                value={form.customPath}
                placeholder="/v1/billing/balance"
                onChange={(value) => patchForm({ customPath: value })}
              />
              <Input
                label="JSON 路径"
                value={form.jsonPath}
                placeholder="data.balance"
                onChange={(value) => patchForm({ jsonPath: value })}
              />
              <Select
                label="鉴权方式"
                value={form.authMode}
                options={AUTH_OPTIONS}
                onChange={(value) => patchForm({ authMode: value as AuthMode })}
              />
            </>
          )}
        </Grid>
        {editing && hasSavedKey && (
          <Text tone="success" size="xs">
            API Key 已保存，留空则保留现有密钥。
          </Text>
        )}
      </Stack>

      <Separator />

      <Stack gap="sm">
        <Heading level={2}>模型配置</Heading>
        <Grid columns={3} minItemWidth="md" gap="sm">
          <Select
            label="AI 类型"
            value={form.target}
            options={TARGET_OPTIONS}
            onChange={(value) => patchForm({ target: value as FormTarget })}
          />
          {form.target === 'claude' && (
            <>
              <Select
                label="Sonnet 模型"
                value={modelValue(form.claudeSonnet)}
                options={modelOptions(CLAUDE_MODEL_OPTIONS, form.claudeSonnet)}
                onChange={(value) => patchForm({ claudeSonnet: pickedModel(value) })}
              />
              <Select
                label="Opus 模型"
                value={modelValue(form.claudeOpus)}
                options={modelOptions(CLAUDE_MODEL_OPTIONS, form.claudeOpus)}
                onChange={(value) => patchForm({ claudeOpus: pickedModel(value) })}
              />
              <Select
                label="Fable 模型"
                value={modelValue(form.claudeFable)}
                options={modelOptions(CLAUDE_MODEL_OPTIONS, form.claudeFable)}
                onChange={(value) => patchForm({ claudeFable: pickedModel(value) })}
              />
              <Select
                label="Haiku 模型"
                value={modelValue(form.claudeHaiku)}
                options={modelOptions(CLAUDE_MODEL_OPTIONS, form.claudeHaiku)}
                onChange={(value) => patchForm({ claudeHaiku: pickedModel(value) })}
              />
            </>
          )}
          {form.target === 'codex' && (
            <>
              <Select
                label="Codex 模型"
                value={modelValue(form.codexModel)}
                options={modelOptions(CODEX_MODEL_OPTIONS, form.codexModel)}
                onChange={(value) => patchForm({ codexModel: pickedModel(value) })}
              />
              <Select
                label="Codex 审查模型"
                value={modelValue(form.codexReviewModel)}
                options={modelOptions(CODEX_MODEL_OPTIONS, form.codexReviewModel)}
                onChange={(value) => patchForm({ codexReviewModel: pickedModel(value) })}
              />
            </>
          )}
        </Grid>
        {form.target !== 'none' && (
          <Callout tone="accent" icon="info">
            <Text size="xs">
              保存后，密钥和代理地址将写入 {targetPath} 并设为当前配置。
            </Text>
          </Callout>
        )}
      </Stack>

      <Separator />

      <Stack gap="sm">
        <Heading level={2}>余额与监控</Heading>
        <Grid columns={2} minItemWidth="lg" gap="sm">
          <Select
            label="展示币种"
            value={form.currency}
            options={CURRENCY_OPTIONS}
            onChange={(value) => patchForm({ currency: value as CurrencyCode })}
          />
          <Input
            label="预警阈值"
            value={form.threshold}
            placeholder="留空跟随全局阈值"
            onChange={(value) => patchForm({ threshold: value })}
          />
          <Input
            label="刷新间隔（分钟）"
            value={form.refreshMinutes}
            placeholder="1–1440"
            onChange={(value) => patchForm({ refreshMinutes: value })}
          />
        </Grid>
        <Text muted size="xs">
          刷新间隔为全局设置：每隔这么多分钟自动查询一次所有已监控账户的余额（1–1440）。
        </Text>
        <Stack gap="xs">
          <Switch
            label="监控此账户"
            checked={form.monitored}
            onChange={(checked) => patchForm({ monitored: checked })}
          />
          <Text muted size="xs">
            在 Orca 左下角状态栏显示余额，并定时刷新。
          </Text>
        </Stack>
      </Stack>

      <Separator />

      <Row justify="end" gap="xs" wrap>
        <Button size="sm" variant="outline" onPress={cancelForm} disabled={busy}>
          取消
        </Button>
        <Button size="sm" variant="solid" tone="accent" icon="check" onPress={saveForm} disabled={busy}>
          {busy ? '保存中…' : form.target !== 'none' ? '保存并应用' : '保存'}
        </Button>
      </Row>
    </Stack>
  )
}

function renderAccountCard(
  account: AccountView,
  state: AppState,
  busy: boolean,
  confirmDelete: string | null,
  pendingEnable: string | null
) {
  const result = state.last[account.id]
  const failure = state.errors[account.id]
  const badge = statusBadge(account, state)
  const threshold = effectiveThreshold(account, state.settings)
  const updatedAt = relativeAt(result?.time)
  const failedAt = relativeAt(failure?.time)
  const targetLabel =
    account.target === 'claude' ? 'Claude Code' : account.target === 'codex' ? 'Codex' : null
  const isActive = Boolean(account.target && state.active?.[account.target] === account.id)
  const title = targetLabel ? `${targetLabel} ${account.name}` : account.name

  return (
    <Box
      key={account.id}
      direction="column"
      gap="xs"
      paddingX="md"
      paddingY="sm"
      border
      radius="lg"
      background="card"
    >
      <Box direction="row" align="center" gap="xs">
        {account.target && (
          <Box width={32} shrink={false}>
            <Image
              src={`assets/${account.target}.png`}
              alt={targetLabel ?? ''}
              size="full"
              fit="contain"
              rounded
            />
          </Box>
        )}
        <Box grow minWidth={0} gap="none">
          <Text weight="semibold" truncate>{title}</Text>
          <Text muted size="xs" truncate>{account.baseUrl}</Text>
        </Box>
        <Box direction="row" shrink={false} align="center" gap="none">
          <IconButton
            size="xs"
            variant="ghost"
            icon="refresh"
            label="查询"
            tooltip={account.hasKey ? '查询余额' : '请先填写 API Key'}
            disabled={busy || state.queryingId !== null || !account.hasKey}
            onPress={() => refreshOne(account.id)}
          />
          <IconButton
            size="xs"
            variant="ghost"
            icon="edit"
            label="编辑"
            disabled={busy}
            onPress={() => startEdit(account)}
          />
          <IconButton
            icon="delete"
            label="删除"
            size="xs"
            variant="ghost"
            disabled={busy || confirmDelete === account.id}
            onPress={() => set(confirmDeleteAtom, account.id)}
          />
        </Box>
      </Box>
      {confirmDelete === account.id && (
        <Row gap="xs" justify="end">
          <Button size="xs" tone="danger" disabled={busy} onPress={() => removeAccount(account.id)}>
            确认删除
          </Button>
          <Button size="xs" variant="ghost" disabled={busy} onPress={() => set(confirmDeleteAtom, null)}>
            取消
          </Button>
        </Row>
      )}

      <Box direction="row" align="center" gap="xs">
        <Box grow minWidth={128} gap="none">
          <Row align="center" gap="sm" wrap>
            <Text size="xs" muted>可用余额</Text>
            <Text
              size="xs"
              weight="medium"
              tone={badge.tone === 'neutral' ? undefined : badge.tone}
              muted={badge.tone === 'neutral'}
            >
              {`● ${badge.text}`}
            </Text>
          </Row>
          <Row align="center" gap="sm" wrap>
            <Heading>{formatBalance(account, result)}</Heading>
            {result?.kind === 'ok' && updatedAt !== null && (
              <Text size="xs" muted>
                <RelativeTime at={updatedAt} format="long" muted />
              </Text>
            )}
          </Row>
        </Box>
        <Box width="57%" maxWidth={250} minWidth={0}>
          <Image src="assets/wave.png" alt="" size="full" fit="contain" />
        </Box>
      </Box>

      {failure && (
        <Text tone="danger" size="xs">
          最近查询失败{failedAt !== null ? '（' : ''}
          {failedAt !== null && <RelativeTime at={failedAt} format="short" />}
          {failedAt !== null ? '）' : ''}：{failure.error}
        </Text>
      )}
      {!account.hasKey && (
        <Text tone="warning" size="xs">
          未配置 API Key，点击「编辑」填写后才能刷新余额。
        </Text>
      )}

      {pendingEnable === account.id && targetLabel && (
        <Callout tone="warning" title={`确认开启 ${targetLabel} 代理`}>
          <Stack gap="xs">
            <Text size="xs">
              将把「{account.name}」的 Key 和代理地址写入{' '}
              {account.target && state.configPaths?.[account.target]
                ? state.configPaths[account.target]
                : '对应配置文件'}
              。仅切换 {targetLabel} 账户，不影响 {account.target === 'claude' ? 'Codex' : 'Claude Code'} 代理。
            </Text>
            <Row gap="xs">
              <Button
                size="xs"
                disabled={busy}
                onPress={() => {
                  set(pendingEnableAtom, null)
                  void applyAccount(account.id)
                }}
              >
                确认开启
              </Button>
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                onPress={() => set(pendingEnableAtom, null)}
              >
                取消
              </Button>
            </Row>
          </Stack>
        </Callout>
      )}

      <Separator />
      <Box direction="row" align="stretch" gap="lg" paddingY="xs">
        <Box grow minWidth={0} width={0} gap="none">
          <Switch
            label="代理"
            checked={isActive}
            onChange={(checked) => handleProxyToggle(account, checked, targetLabel)}
          />
          <Text size="xs" muted>
            {isActive ? '已开启' : targetLabel ? '已关闭' : '未选择类型'}
          </Text>
        </Box>
        <Separator orientation="vertical" />
        <Box grow minWidth={0} width={0} gap="none">
          <Switch
            label="监控"
            checked={account.monitored}
            disabled={busy}
            onChange={(checked) => toggleMonitored(account.id, checked)}
          />
          <Text size="xs" muted>
            {`预警线 ${currencySymbol(account.currency)}${threshold}`}
          </Text>
        </Box>
      </Box>
      {!targetLabel && (
        <Text muted size="xs">在「编辑」里选择 AI 类型后可开关代理</Text>
      )}
    </Box>
  )
}

function renderProxyStatus(state: AppState, target: CodingTarget) {
  const label = target === 'claude' ? 'Claude' : 'Codex'
  const active = state.accounts.find(
    (account) => account.target === target && account.id === state.active?.[target]
  )
  const failed = Boolean(state.configErrors?.[target])
  return (
    <Box direction="row" minWidth={0} align="center" gap="xs">
      <Box shrink={false}>
        <Text weight="medium" size="xs">{label}</Text>
      </Box>
      <Box grow minWidth={0}>
        <Text
          size="xs"
          truncate
          muted={!active && !failed}
          tone={failed ? 'danger' : active ? 'success' : undefined}
        >
          {failed ? '配置失败' : active ? `使用中 · ${active.name}` : '未设置'}
        </Text>
      </Box>
    </Box>
  )
}

function renderOverview(state: AppState, busy: boolean) {
  const { accounts, settings, queryingId } = state
  const monitored = accounts.filter((account) => account.monitored)
  const canRefresh = monitored.some((account) => account.hasKey)
  return (
    <Stack gap="xs">
      <Row justify="between" align="center" gap="xs" wrap>
        <Row align="center" gap="sm">
          <Heading>余量哨兵</Heading>
          <Badge tone={monitored.length ? 'accent' : 'neutral'}>
            {`监控 ${monitored.length}/${accounts.length}`}
          </Badge>
        </Row>
        <Row align="center" gap="none">
          <IconButton
            icon="download"
            label="从 API Pet 导入"
            size="xs"
            variant="ghost"
            onPress={importApiPet}
            disabled={busy}
          />
          <IconButton
            icon="refresh"
            label={queryingId ? '查询中…' : '刷新全部'}
            size="xs"
            variant="ghost"
            onPress={refreshAll}
            tooltip={canRefresh ? '刷新已监控账户' : '请先开启监控并配置 API Key'}
            disabled={busy || queryingId !== null || !canRefresh}
          />
          <Button icon="add" size="xs" tone="accent" tooltip="添加账户" onPress={startAdd} disabled={busy}>
            添加
          </Button>
        </Row>
      </Row>
      <Row align="center" gap="md" wrap>
        <Text size="xs" muted>
          {settings.autoRefresh ? `每 ${settings.refreshMinutes} 分钟自动刷新` : '手动刷新'}
        </Text>
        <Text size="xs" muted>{`全局预警线 ${settings.threshold}`}</Text>
      </Row>
      {accounts.length > 0 && (
        <Box paddingX="sm" paddingY="xs" radius="md" background="muted">
          <Box columns={2} gap="sm">
            {renderProxyStatus(state, 'claude')}
            {renderProxyStatus(state, 'codex')}
          </Box>
        </Box>
      )}
    </Stack>
  )
}

export default function Panel() {
  const state = read(stateAtom)
  const formOpen = read(formOpenAtom)
  const form = read(formAtom)
  const busy = read(busyAtom)
  const notice = read(noticeAtom)
  const confirmDelete = read(confirmDeleteAtom)
  const pendingEnable = read(pendingEnableAtom)

  if (!state) {
    return (
      <Stack gap="sm">
        <Heading>余量哨兵</Heading>
        {notice ? (
          <Callout tone="danger">
            <Stack gap="xs">
              <Text size="sm">{notice.text}</Text>
              <Button size="xs" icon="refresh" onPress={loadAccounts}>重试</Button>
            </Stack>
          </Callout>
        ) : (
          <Text muted size="sm">正在加载账户…</Text>
        )}
      </Stack>
    )
  }

  if (formOpen) {
    return (
      <Stack gap="sm">
        {renderAlerts(state, notice)}
        {renderAccountEditor(state, form, busy)}
      </Stack>
    )
  }

  const accounts = state.accounts
  const targetRank = (target: CodingTarget | null | undefined): number =>
    target === 'claude' ? 0 : target === 'codex' ? 1 : 2
  const sortedAccounts = [...accounts].sort(
    (a, b) => targetRank(a.target) - targetRank(b.target)
  )
  return (
    <Stack gap="sm">
      {renderOverview(state, busy)}

      {renderAlerts(state, notice)}

      {accounts.length === 0 ? (
        <EmptyState
          title="还没有账户"
          description="点击「添加」填写名称、API 地址和 Key，或从已安装的 API Pet 导入账户信息和上次余额。"
          icon="gauge"
        />
      ) : (
        sortedAccounts.map((account) =>
          renderAccountCard(account, state, busy, confirmDelete, pendingEnable)
        )
      )}

      <Text muted size="xs">预警与通知可在 Orca 设置 → 插件 → 余量哨兵中调整。</Text>
    </Stack>
  )
}
