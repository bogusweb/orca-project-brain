import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chatLaunchArgs, launchAgent, orcaCliCandidates, parseInstalledAgents } from '../src/orca-cli.ts'

test('the CLI is looked up next to the app first, then on PATH', () => {
  const list = orcaCliCandidates('/Applications/Orca.app/Contents/MacOS/Orca', { PATH: '/usr/bin' }, 'darwin')
  assert.equal(list[0], '/Applications/Orca.app/Contents/Resources/bin/orca')
  assert.ok(list.includes('/usr/bin/orca'))
  assert.ok(list.includes('/usr/local/bin/orca'))
})

test('installed agents come from orca agent installed --json', () => {
  const agents = parseInstalledAgents(
    JSON.stringify({ ok: true, agents: [{ id: 'claude', name: 'Claude', default: true }, { id: 'codex', name: 'Codex' }, { name: 'no id' }] })
  )
  assert.deepEqual(agents, [
    { id: 'claude', name: 'Claude', default: true },
    { id: 'codex', name: 'Codex', default: false }
  ])
})

test('the launch leaves the surface to Orca, passes model and effort, and reports how it opened', async () => {
  const args = chatLaunchArgs({ agent: 'claude', workspacePath: '/repo', prompt: 'hi', model: 'opus', effort: 'high' })
  assert.deepEqual(args, ['agent', 'launch', '--agent', 'claude', '--worktree', 'path:/repo', '--prompt', 'hi', '--model', 'opus', '--effort', 'high', '--focus', '--json'])
  assert.ok(!args.includes('--surface'))
  assert.ok(!chatLaunchArgs({ agent: 'codex', workspacePath: '/r', prompt: 'p', effort: 'high' }).includes('--effort'), 'effort needs a model')
  const seen: string[][] = []
  const result = await launchAgent(async (a) => {
    seen.push([...a])
    return JSON.stringify({ ok: true, outcome: { kind: 'chat' } })
  }, { agent: 'claude', workspacePath: '/repo', prompt: 'hi' })
  assert.equal(result.surface, 'chat')
  assert.equal(seen.length, 1)
})
