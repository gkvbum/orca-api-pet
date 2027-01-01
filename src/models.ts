// Claude Code model picker rows, ordered from the lowest tier to the highest.
// Fable is the flagship tier, followed by Opus, Sonnet and Haiku at the value end.
export const CLAUDE_MODEL_PRESETS: readonly string[] = [
  'claude-haiku-5-5',
  'claude-sonnet-4-6',
  'claude-sonnet-5',
  'claude-sonnet-5-5',
  'claude-sonnet-5-6',
  'claude-opus-4-6',
  'claude-opus-4-7',
  'claude-opus-4-8',
  'claude-opus-5',
  'claude-opus-5-5',
  'claude-opus-5-6',
  'claude-fable-5',
  'claude-fable-5-1',
  'claude-fable-5-2',
]

export function claudeModelLabel(model: string): string {
  const match = /^claude-([a-z]+)-(\d+(?:-\d+)*)$/.exec(model)
  if (!match) return model
  const family = match[1][0].toUpperCase() + match[1].slice(1)
  return `${family} ${match[2].replace(/-/g, '.')}`
}
