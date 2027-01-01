import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assert, test } from 'orca/testing'
import {
  applyAccountConfig,
  claudeBaseUrl,
  codexBaseUrl,
  disableAccountConfig,
  mergeClaudeSettings,
  mergeCodexConfig,
} from './config-targets'

test('normalizes proxy addresses for Claude Code and Codex', () => {
  assert.equal(claudeBaseUrl('https://apinebula.ai/v1/'), 'https://apinebula.ai')
  assert.equal(claudeBaseUrl('https://apinebula.ai/'), 'https://apinebula.ai')
  assert.equal(codexBaseUrl('https://apinebula.ai'), 'https://apinebula.ai/v1')
  assert.equal(codexBaseUrl('https://apinebula.ai/v1/'), 'https://apinebula.ai/v1')
})

test('merges Claude Code settings without losing hooks or unrelated env', () => {
  const existing = JSON.stringify(
    {
      env: {
        ANTHROPIC_BASE_URL: 'https://old.example.com',
        ANTHROPIC_AUTH_TOKEN: 'old-key',
        ANTHROPIC_DEFAULT_SONNET_MODEL: 'old-sonnet',
        ANTHROPIC_DEFAULT_SONNET_MODEL_NAME: 'old-sonnet',
        ANTHROPIC_DEFAULT_OPUS_MODEL: 'old-opus',
        KEEP_ME: '1',
      },
      hooks: { Stop: [{ command: 'notify' }] },
      permissions: { deny: ['Grep'] },
    },
    null,
    2
  )
  const out = JSON.parse(
    mergeClaudeSettings(
      existing,
      { baseUrl: 'https://apinebula.ai/v1/', claudeModels: ['claude-opus-5-6', 'claude-sonnet-5'] },
      'sk-new-key'
    )
  )
  assert.equal(out.env.ANTHROPIC_BASE_URL, 'https://apinebula.ai')
  assert.equal(out.env.ANTHROPIC_AUTH_TOKEN, 'sk-new-key')
  assert.equal(out.env.ANTHROPIC_DEFAULT_SONNET_MODEL, undefined)
  assert.equal(out.env.ANTHROPIC_DEFAULT_SONNET_MODEL_NAME, undefined)
  assert.equal(out.env.ANTHROPIC_DEFAULT_OPUS_MODEL, undefined)
  assert.deepEqual(out.modelPicker, {
    replaceBuiltInOptions: true,
    options: [
      { model: 'claude-opus-5-6', label: 'Opus 5.6' },
      { model: 'claude-sonnet-5', label: 'Sonnet 5' },
    ],
  })
  assert.equal(out.env.KEEP_ME, '1')
  assert.deepEqual(out.hooks, { Stop: [{ command: 'notify' }] })
  assert.deepEqual(out.permissions, { deny: ['Grep'] })
})

test('creates Claude Code settings from nothing and rejects invalid JSON', () => {
  const out = JSON.parse(
    mergeClaudeSettings(null, { baseUrl: 'https://apinebula.ai' }, 'sk-new-key')
  )
  assert.deepEqual(out, {
    env: {
      ANTHROPIC_BASE_URL: 'https://apinebula.ai',
      ANTHROPIC_AUTH_TOKEN: 'sk-new-key',
    },
  })
  assert.throws(
    () => mergeClaudeSettings('{ broken', { baseUrl: 'https://apinebula.ai' }, 'sk-new-key'),
    /不是有效的 JSON/
  )
})

test('updates the Codex custom provider and keeps other sections intact', () => {
  const existing = [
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
    'extra = "keep"',
    '',
    '[desktop]',
    'appearanceTheme = "dark"',
    '',
  ].join('\n')
  const out = mergeCodexConfig(
    existing,
    {
      name: 'APINebula',
      baseUrl: 'https://apinebula.ai',
      codexModel: 'gpt-6.2-astra',
      codexReviewModel: 'gpt-5.6-sol',
    },
    'codex-token'
  )
  assert.match(out, /^model = "gpt-6\.2-astra"$/m)
  assert.match(out, /^review_model = "gpt-5\.6-sol"$/m)
  assert.match(out, /^model_provider = "custom"$/m)
  assert.match(out, /^\[mcp_servers\.foo\]\ncommand = "bar"$/m)
  assert.match(out, /^\[desktop\]\nappearanceTheme = "dark"$/m)
  assert.match(out, /^extra = "keep"$/m)
  assert.match(out, /^name = "APINebula"$/m)
  assert.match(out, /^base_url = "https:\/\/apinebula\.ai\/v1"$/m)
  assert.match(out, /^wire_api = "responses"$/m)
  assert.match(out, /^requires_openai_auth = true$/m)
  assert.match(out, /^experimental_bearer_token = "codex-token"$/m)
  assert.equal(out.split('[model_providers.custom]').length - 1, 1)
})

test('disable clears API Pet proxy fields even when an older proxy config was present', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'api-pet-targets-'))
  try {
    const claudeDir = path.join(home, '.claude')
    fs.mkdirSync(claudeDir, { recursive: true })
    const file = path.join(claudeDir, 'settings.json')
    fs.writeFileSync(
      file,
      JSON.stringify(
        {
          env: {
            ANTHROPIC_BASE_URL: 'https://old-proxy.example.com',
            ANTHROPIC_AUTH_TOKEN: 'old-key',
            ANTHROPIC_DEFAULT_SONNET_MODEL: 'old-sonnet',
            KEEP: '1',
          },
          hooks: { Stop: [] },
        },
        null,
        2
      ) + '\n'
    )
    await applyAccountConfig(
      { id: 'a', name: 'A', provider: 'custom', baseUrl: 'https://apinebula.ai', currency: 'USD', threshold: null, monitored: false, target: 'claude' },
      'sk-test-key',
      home
    )
    await disableAccountConfig({ target: 'claude' }, home)
    const out = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.equal(out.env.ANTHROPIC_BASE_URL, undefined)
    assert.equal(out.env.ANTHROPIC_AUTH_TOKEN, undefined)
    assert.equal(out.env.ANTHROPIC_DEFAULT_SONNET_MODEL, undefined)
    assert.equal(out.env.ANTHROPIC_DEFAULT_SONNET_MODEL_NAME, undefined)
    assert.equal(out.env.KEEP, '1')
    assert.deepEqual(out.hooks, { Stop: [] })
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('disable Codex removes the custom provider and restores official provider', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'api-pet-targets-'))
  try {
    const file = path.join(home, '.codex', 'config.toml')
    await applyAccountConfig(
      { id: 'a', name: 'A', provider: 'custom', baseUrl: 'https://apinebula.ai', currency: 'USD', threshold: null, monitored: false, target: 'codex', codexModel: 'gpt-6.2-astra', codexReviewModel: 'gpt-5.6-sol' },
      'codex-token',
      home
    )
    await disableAccountConfig(
      { target: 'codex', codexModel: 'gpt-6.2-astra', codexReviewModel: 'gpt-5.6-sol' },
      home
    )
    const text = fs.readFileSync(file, 'utf8')
    assert.match(text, /^model_provider = "openai"$/m)
    assert.equal(text.includes('experimental_bearer_token'), false)
    assert.equal(text.includes('[model_providers.custom]'), false)
    assert.equal(/^model = /m.test(text), false)
    assert.equal(/^review_model = /m.test(text), false)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('disable keeps unrelated Codex sections intact', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'api-pet-targets-'))
  try {
    const dir = path.join(home, '.codex')
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'config.toml')
    fs.writeFileSync(
      file,
      'model = "gpt-6.2-astra"\nmodel_provider = "custom"\n\n[mcp_servers.foo]\ncommand = "bar"\n\n[model_providers.custom]\nname = "APINebula"\nbase_url = "https://apinebula.ai/v1"\nwire_api = "responses"\nrequires_openai_auth = true\nexperimental_bearer_token = "tok"\n'
    )
    await disableAccountConfig({ target: 'codex', codexModel: 'gpt-6.2-astra' }, home)
    const text = fs.readFileSync(file, 'utf8')
    assert.match(text, /^model_provider = "openai"$/m)
    assert.match(text, /^\[mcp_servers\.foo\]\ncommand = "bar"$/m)
    assert.equal(text.includes('experimental_bearer_token'), false)
    assert.equal(text.includes('[model_providers.custom]'), false)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('adds the Codex custom provider section when it is missing', () => {
  const out = mergeCodexConfig(
    'model = "keep-model"\n\n[mcp_servers.foo]\ncommand = "bar"\n',
    { name: 'Relay', baseUrl: 'https://relay.example.com/v1' },
    'codex-token'
  )
  assert.match(out, /^model = "keep-model"$/m)
  assert.match(out, /^model_provider = "custom"$/m)
  assert.match(out, /^\[model_providers\.custom\]$/m)
  assert.match(out, /^name = "Relay"$/m)
  assert.match(out, /^base_url = "https:\/\/relay\.example\.com\/v1"$/m)
  assert.match(out, /^experimental_bearer_token = "codex-token"$/m)
  assert.match(out, /^\[mcp_servers\.foo\]\ncommand = "bar"$/m)
})
