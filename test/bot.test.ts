import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { botPurpose, botSetupSteps, buildBotSoul, suggestedBotName, updateBotHomeSoul } from '../src/bot.ts'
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

test('the bot delegates review and research to workers by default', () => {
  const text = soul()
  assert.match(text, /you delegate by default/)
  assert.match(text, /pull\s+request reviews/)
  assert.match(text, /no "quick lookup" exception/)
  assert.match(text, /worker-start --item <n>/)
  assert.match(text, /## Never\n\n- Change anything \(comments, labels, pull requests, posts anywhere but here\) until my owner says I can\. I start by reading and reporting only\.\n$/)
})

test('a linked bot gets the new SOUL.md, with the old one kept', async () => {
  const home = await mkdtemp(join(tmpdir(), 'bot-home-'))
  await writeFile(join(home, 'SOUL.md'), 'old')
  assert.equal(await updateBotHomeSoul(home, 'new'), true)
  assert.equal(await readFile(join(home, 'SOUL.md'), 'utf8'), 'new')
  assert.equal(await readFile(join(home, 'SOUL.md.bak'), 'utf8'), 'old')
  assert.equal(await updateBotHomeSoul(home, 'new'), false)
})
