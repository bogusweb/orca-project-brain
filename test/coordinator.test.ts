import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveConfig } from '../src/config.ts'
import { buildCoordinatorPrompt, modelFlags, readCoordinatorSkill, withModelFlags } from '../src/coordinator.ts'

test('the prompt holds the block, the role, worker defaults and the request', async () => {
  const config = resolveConfig({ local: { enabled: true, threads: { agent: 'codex', model: 'gpt-5' } } })
  const prompt = buildCoordinatorPrompt({ skill: await readCoordinatorSkill(), block: '<project-context>x</project-context>', config, task: 'Add login' })
  const order = ['<project-context>', '## Your role', 'orchestration', '--agent codex', '--worktree new-child', '--model gpt-5', 'Add login']
  const at = order.map((part) => prompt.indexOf(part))
  assert.ok(at.every((p) => p >= 0), prompt)
  assert.deepEqual([...at].sort((a, b) => a - b), at)
})

test('without a request the coordinator asks what to do', () => {
  const prompt = buildCoordinatorPrompt({ skill: 'role', block: null, config: resolveConfig({}) })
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
