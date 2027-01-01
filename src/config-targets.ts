// Writes an account's key + proxy address into Claude Code and Codex config files, merging
// into the existing files so unrelated settings (hooks, MCP servers, desktop prefs) survive.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { claudeModelLabel } from './models'
import type { Account, CodingTarget } from './protocol'

// Legacy tier env keys are cleared whenever a Claude account is applied or disabled.
const CLAUDE_MODEL_TIERS = ['sonnet', 'opus', 'fable', 'haiku'] as const

const CLAUDE_PROXY_ENV_KEYS: readonly string[] = [
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
  ...CLAUDE_MODEL_TIERS.flatMap((tier) => {
    const name = `ANTHROPIC_DEFAULT_${tier.toUpperCase()}_MODEL`
    return [name, `${name}_NAME`]
  }),
]

export function configPaths(home: string = os.homedir()): Record<CodingTarget, string> {
  return {
    claude: path.join(home, '.claude', 'settings.json'),
    codex: path.join(home, '.codex', 'config.toml'),
  }
}

export function claudeBaseUrl(baseUrl: string): string {
  return String(baseUrl ?? '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/v1$/i, '')
}

export function codexBaseUrl(baseUrl: string): string {
  const trimmed = String(baseUrl ?? '')
    .trim()
    .replace(/\/+$/, '')
  return /\/v1$/i.test(trimmed) ? trimmed : trimmed + '/v1'
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

export function mergeClaudeSettings(
  existing: string | null,
  account: Pick<Account, 'baseUrl' | 'claudeModels'>,
  key: string
): string {
  const root: Record<string, unknown> = {}
  if (existing && existing.trim()) {
    let parsed: unknown
    try {
      parsed = JSON.parse(existing)
    } catch {
      throw Error('~/.claude/settings.json 不是有效的 JSON，未修改配置')
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw Error('~/.claude/settings.json 内容不是 JSON 对象，未修改配置')
    }
    Object.assign(root, parsed as Record<string, unknown>)
  }
  const env = { ...asRecord(root.env) }
  for (const name of CLAUDE_PROXY_ENV_KEYS) delete env[name]
  env.ANTHROPIC_BASE_URL = claudeBaseUrl(account.baseUrl)
  env.ANTHROPIC_AUTH_TOKEN = key
  root.env = env
  const models = (account.claudeModels ?? [])
    .map((model) => String(model ?? '').trim())
    .filter(Boolean)
  if (models.length) {
    root.modelPicker = {
      replaceBuiltInOptions: true,
      options: models.map((model) => ({ model, label: claudeModelLabel(model) })),
    }
  } else {
    delete root.modelPicker
  }
  return JSON.stringify(root, null, 2) + '\n'
}

const SECTION_RE = /^\s*\[([^\]]+)\]\s*(?:#.*)?$/
const ARRAY_SECTION_RE = /^\s*\[\[([^\]]+)\]\]\s*(?:#.*)?$/

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const tomlString = (value: string): string => JSON.stringify(value)

function isTableHeader(line: string): boolean {
  return SECTION_RE.test(line) && !ARRAY_SECTION_RE.test(line)
}

function firstTableIndex(lines: string[]): number {
  for (let i = 0; i < lines.length; i++) {
    if (SECTION_RE.test(lines[i]) || ARRAY_SECTION_RE.test(lines[i])) return i
  }
  return lines.length
}

function setTopLevelKeys(lines: string[], entries: [string, string][]): string[] {
  let end = firstTableIndex(lines)
  const missing: string[] = []
  for (const [key, rendered] of entries) {
    const re = new RegExp(`^\\s*${escapeRegExp(key)}\\s*=`)
    let found = false
    for (let i = 0; i < end; i++) {
      if (re.test(lines[i])) {
        lines[i] = `${key} = ${rendered}`
        found = true
        break
      }
    }
    if (!found) missing.push(`${key} = ${rendered}`)
  }
  if (missing.length) {
    let insertAt = end
    while (insertAt > 0 && lines[insertAt - 1].trim() === '') insertAt--
    lines.splice(insertAt, 0, ...missing)
    end += missing.length
  }
  return lines
}

function setSectionKeys(lines: string[], section: string, entries: [string, string][]): string[] {
  let header = -1
  let end = lines.length
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(SECTION_RE)
    if (!match || ARRAY_SECTION_RE.test(lines[i])) continue
    if (header === -1) {
      if (match[1].trim() === section) header = i
    } else {
      end = i
      break
    }
  }
  if (header === -1) {
    if (lines.length && lines[lines.length - 1].trim() !== '') lines.push('')
    lines.push(`[${section}]`)
    for (const [key, rendered] of entries) lines.push(`${key} = ${rendered}`)
    return lines
  }
  const missing: string[] = []
  for (const [key, rendered] of entries) {
    const re = new RegExp(`^\\s*${escapeRegExp(key)}\\s*=`)
    let found = false
    for (let i = header + 1; i < end; i++) {
      if (re.test(lines[i])) {
        lines[i] = `${key} = ${rendered}`
        found = true
        break
      }
    }
    if (!found) missing.push(`${key} = ${rendered}`)
  }
  if (missing.length) {
    let insertAt = end
    while (insertAt > header + 1 && lines[insertAt - 1].trim() === '') insertAt--
    lines.splice(insertAt, 0, ...missing)
  }
  return lines
}

export function mergeCodexConfig(
  existing: string | null,
  account: Pick<Account, 'name' | 'baseUrl' | 'codexModel' | 'codexReviewModel'>,
  key: string,
  previous?: Pick<Account, 'codexModel' | 'codexReviewModel'>
): string {
  const lines = existing ? existing.replace(/\r\n/g, '\n').split('\n') : []
  if (lines.length && lines[lines.length - 1] === '') lines.pop()

  const topLevel: [string, string][] = [['model_provider', tomlString('custom')]]
  const model = String(account.codexModel ?? '').trim()
  const reviewModel = String(account.codexReviewModel ?? '').trim()
  if (model) topLevel.push(['model', tomlString(model)])
  else removeTopLevelKeyIfValue(lines, 'model', previous?.codexModel ?? '')
  if (reviewModel) topLevel.push(['review_model', tomlString(reviewModel)])
  else removeTopLevelKeyIfValue(lines, 'review_model', previous?.codexReviewModel ?? '')
  setTopLevelKeys(lines, topLevel)

  setSectionKeys(lines, 'model_providers.custom', [
    ['name', tomlString(account.name)],
    ['base_url', tomlString(codexBaseUrl(account.baseUrl))],
    ['wire_api', tomlString('responses')],
    ['requires_openai_auth', 'true'],
    ['experimental_bearer_token', tomlString(key)],
  ])

  return lines.join('\n').replace(/\n*$/, '\n')
}

async function writeWithBackup(file: string, text: string): Promise<void> {
  await fs.promises.mkdir(path.dirname(file), { recursive: true })
  try {
    await fs.promises.copyFile(file, `${file}.api-pet.bak`)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  await fs.promises.writeFile(file, text, { encoding: 'utf8', mode: 0o600 })
}

export async function applyAccountConfig(
  account: Account,
  key: string,
  home: string = os.homedir(),
  previous?: Account
): Promise<string> {
  if (!account.target) throw Error('该账户未选择 AI 类型')
  if (!key) throw Error('该账户未配置 API Key')
  const paths = configPaths(home)
  if (account.target === 'claude') {
    const file = paths.claude
    const existing = await readIfExists(file)
    await snapshotOriginal(file, existing !== null)
    const next = mergeClaudeSettings(existing, account, key)
    await writeWithBackup(file, next)
    return file
  }
  const file = paths.codex
  const existing = await readIfExists(file)
  await snapshotOriginal(file, existing !== null)
  const next = mergeCodexConfig(existing, account, key, previous)
  await writeWithBackup(file, next)
  return file
}

async function readIfExists(file: string): Promise<string | null> {
  try {
    return await fs.promises.readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

async function exists(file: string): Promise<boolean> {
  try {
    await fs.promises.access(file)
    return true
  } catch {
    return false
  }
}

// Saves the file as it was before API Pet ever touched it, once per config file.
async function snapshotOriginal(file: string, existed: boolean): Promise<void> {
  const backup = `${file}.api-pet-original.bak`
  const missing = `${file}.api-pet-original.missing`
  if ((await exists(backup)) || (await exists(missing))) return
  if (existed) {
    await fs.promises.copyFile(file, backup)
  } else {
    await fs.promises.mkdir(path.dirname(file), { recursive: true })
    await fs.promises.writeFile(missing, '')
  }
}

export function clearClaudeProxy(existing: string | null): string {
  if (!existing || !existing.trim()) return existing ?? ''
  let parsed: unknown
  try {
    parsed = JSON.parse(existing)
  } catch {
    throw Error('~/.claude/settings.json 不是有效的 JSON，未修改配置')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw Error('~/.claude/settings.json 内容不是 JSON 对象，未修改配置')
  }
  const root = { ...(parsed as Record<string, unknown>) }
  const env = { ...asRecord(root.env) }
  for (const key of CLAUDE_PROXY_ENV_KEYS) delete env[key]
  root.env = env
  delete root.modelPicker
  return JSON.stringify(root, null, 2) + '\n'
}

function removeSectionKeys(lines: string[], section: string, keys: string[]): string[] {
  let header = -1
  let end = lines.length
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(SECTION_RE)
    if (!match || ARRAY_SECTION_RE.test(lines[i])) continue
    if (header === -1) {
      if (match[1].trim() === section) header = i
    } else {
      end = i
      break
    }
  }
  if (header === -1) return lines
  const keyRes = keys.map((key) => new RegExp(`^\\s*${escapeRegExp(key)}\\s*=`))
  const body = lines.slice(header + 1, end).filter((line) => !keyRes.some((re) => re.test(line)))
  const hasContent = body.some((line) => line.trim() !== '' && !line.trim().startsWith('#'))
  if (hasContent) return [...lines.slice(0, header + 1), ...body, ...lines.slice(end)]
  const merged = [...lines.slice(0, header), ...lines.slice(end)]
  return merged.filter((line, index) => line.trim() !== '' || (index > 0 && merged[index - 1].trim() !== ''))
}

function removeTopLevelKeyIfValue(lines: string[], key: string, value: string): string[] {
  if (!value) return lines
  const end = firstTableIndex(lines)
  const re = new RegExp(`^\\s*${escapeRegExp(key)}\\s*=\\s*${escapeRegExp(tomlString(value))}\\s*$`)
  for (let i = 0; i < end; i++) {
    if (re.test(lines[i])) {
      lines.splice(i, 1)
      break
    }
  }
  return lines
}

export function clearCodexProxy(
  existing: string | null,
  account: Pick<Account, 'codexModel' | 'codexReviewModel'> = {}
): string {
  if (existing === null) return ''
  const lines = existing.replace(/\r\n/g, '\n').split('\n')
  if (lines.length && lines[lines.length - 1] === '') lines.pop()
  setTopLevelKeys(lines, [['model_provider', tomlString('openai')]])
  removeTopLevelKeyIfValue(lines, 'model', String(account.codexModel ?? '').trim())
  removeTopLevelKeyIfValue(lines, 'review_model', String(account.codexReviewModel ?? '').trim())
  const cleaned = removeSectionKeys(lines, 'model_providers.custom', [
    'name',
    'base_url',
    'wire_api',
    'requires_openai_auth',
    'experimental_bearer_token',
  ])
  return cleaned.join('\n').replace(/\n*$/, '\n')
}

export async function disableAccountConfig(
  account: Pick<Account, 'target' | 'codexModel' | 'codexReviewModel'>,
  home: string = os.homedir()
): Promise<string> {
  if (!account.target) throw Error('该账户未选择 AI 类型')
  const paths = configPaths(home)
  const file = account.target === 'claude' ? paths.claude : paths.codex
  const existing = await readIfExists(file)
  if (existing === null) return file
  const next =
    account.target === 'claude'
      ? clearClaudeProxy(existing)
      : clearCodexProxy(existing, account)
  await writeWithBackup(file, next)
  return file
}
