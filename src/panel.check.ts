// `orca plugin check` renders the panel once per scenario, each with the worker on a fresh
// host. Seed what the worker reads so check shows more than the first state.
import { defineCheck } from 'orca/testing'

const account = {
  id: 'acc-1',
  name: '🐂',
  provider: 'openai',
  baseUrl: 'https://apinebula.ai/',
  currency: 'USD',
  threshold: 50,
  monitored: true,
  target: 'claude',
  claudeModels: { sonnet: 'claude-opus-5-6' },
}

const okResult = {
  kind: 'ok',
  balance: 88.8,
  currency: 'USD',
  detail: 'hard_limit_usd - total_usage / 100',
  http: '200/200',
  latency: 20,
  time: '2026-12-26T00:00:00.000Z',
}

export default defineCheck({
  fresh: {},
  configured: {
    storage: {
      accounts: [account],
      last: { 'acc-1': okResult },
      errors: {},
      activeProviders: { claude: 'acc-1', codex: null },
    },
    secrets: { 'apikey:acc-1': 'sk-test' },
    settings: { autoRefresh: false },
  },
  failed: {
    storage: {
      accounts: [account],
      last: { 'acc-1': okResult },
      errors: { 'acc-1': { error: 'HTTP 401：Unauthorized', time: '2026-12-26T00:00:00.000Z' } },
    },
    secrets: { 'apikey:acc-1': 'sk-test' },
    settings: { autoRefresh: false },
  },
})
