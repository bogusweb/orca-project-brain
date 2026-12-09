import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveConfig } from '../src/config.ts'
import { buildCoordinatorPrompt, fitLaunchPrompt, LAUNCH_PROMPT_LIMIT, modelFlags, readCoordinatorSkill, withModelFlags } from '../src/coordinator.ts'

test('the prompt holds the role, worker defaults and the request, and fits the launch limit', async () => {
  const config = resolveConfig({ local: { enabled: true, threads: { agent: 'codex', model: 'gpt-5' } } })
  const prompt = buildCoordinatorPrompt({ skill: await readCoordinatorSkill(), config, task: 'Add login' })
  assert.ok(prompt.length <= LAUNCH_PROMPT_LIMIT)
  assert.ok(!prompt.includes('<project-context>'), 'the launch hook adds the block')
  const order = ['## Your role', 'orchestration', '--agent codex', '--worktree new-child', '--model gpt-5', 'Add login']
  const at = order.map((part) => prompt.indexOf(part))
  assert.ok(at.every((p) => p >= 0), prompt)
  assert.deepEqual([...at].sort((a, b) => a - b), at)
})

test('without a request the coordinator asks what to do', () => {
  const prompt = buildCoordinatorPrompt({ skill: 'role', config: resolveConfig({}) })
  assert.match(prompt, /ask what to work on/)
  assert.match(prompt, /--agent claude/)
})

test('model flags per agent, inserted after the executable', () => {
  assert.deepEqual(modelFlags('claude', { model: 'opus', effort: 'high' }), ['--model', 'opus', '--effort', 'high'])
  assert.deepEqual(modelFlags('codex', { model: 'gpt-5', effort: 'high' }), ['-m', 'gpt-5', '-c', 'model_reasoning_effort=high'])
  assert.deepEqual(modelFlags('droid', { model: 'x' }), [])
  assert.equal(withModelFlags('claude --verbose', 'claude', { model: 'opus' }), 'claude --model opus --verbose')
  assert.equal(withModelFlags('"/a b/claude"', 'claude', { model: 'o p' }), `"/a b/claude" --model 'o p'`)
  assert.equal(withModelFlags('claude', 'claude', {}), 'claude')
})

test('a prompt over the launch limit goes to a file, and the launch prompt points at it', async () => {
  const written: string[] = []
  const write = async (text: string) => {
    written.push(text)
    return '/home/p/coordinator-prompt.md'
  }
  assert.equal(await fitLaunchPrompt('short', write), 'short')
  assert.equal(written.length, 0)
  const long = 'x'.repeat(LAUNCH_PROMPT_LIMIT + 1)
  const prompt = await fitLaunchPrompt(long, write)
  assert.ok(prompt.length <= LAUNCH_PROMPT_LIMIT)
  assert.match(prompt, /\/home\/p\/coordinator-prompt\.md/)
  assert.equal(written[0], `${long}\n`)
})
