import assert from 'node:assert/strict'
import { test } from 'node:test'
import { botPurpose, botSetupSteps, buildBotSoul, suggestedBotName } from '../src/bot.ts'
import { resolveConfig } from '../src/config.ts'

const soul = (local: Parameters<typeof resolveConfig>[0]['local'] = {}) =>
  buildBotSoul({
    projectName: 'Store',
    goal: 'Ship checkout',
    projectRoot: '/Users/p/store',
    homeRoot: '/Users/p/.orca-projects',
    config: resolveConfig({ local: { enabled: true, ...local } }),
    coordinatorAgent: 'claude'
  })

test('the purpose comes first, so Orca shows it as what the bot is for', () => {
  assert.ok(soul().startsWith(`${botPurpose('Store', 'Ship checkout')}\n\n`))
  assert.match(botPurpose('Store', ''), /plans the work/)
})

test('every chat reads the project by its repository path, with a way to add the tool', () => {
  const text = soul()
  assert.ok(text.includes('{"action": "read", "path": "/Users/p/store"}'))
  assert.ok(text.includes('orca bot tools add "node /Users/p/.orca-projects/bin/server.mjs" --name projects'))
  assert.match(text, /memory_save/)
})

test('worker defaults follow the project configuration', () => {
  assert.match(soul(), /`--agent claude`.*--worktree new-child --repo id:<repoId>/s)
  const custom = soul({ threads: { agent: 'codex', model: 'gpt-5', worktree: 'existing' } })
  assert.match(custom, /`--agent codex`, `--model gpt-5`/)
  assert.match(custom, /without `--repo`/)
})

test('a name Orca accepts and three steps ending with the first message', () => {
  assert.equal(suggestedBotName('acme/web!'), 'acme web coordinator')
  const steps = botSetupSteps({ botName: 'Store coordinator', soulPath: '/x/SOUL.md', projectName: 'Store' })
  assert.equal(steps.length, 3)
  assert.match(steps[1]!, /Bound project to Store/)
  assert.match(steps[2]!, /Set yourself up from \/x\/SOUL\.md/)
})

test('the repository is read back from a SOUL.md the plugin wrote', async () => {
  const { projectRootInSoul } = await import('../src/bot.ts')
  assert.equal(projectRootInSoul(soul()), '/Users/p/store')
  assert.equal(projectRootInSoul('no call here'), undefined)
})
