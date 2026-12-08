import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseLayer, parseLayerText, resolveConfig } from '../src/config.ts'

test('everything off when no level says anything', () => {
  const config = resolveConfig({})
  assert.equal(config.enabled, false)
  assert.equal(config.enabledBy, 'default')
  assert.deepEqual(config.inject, { instructions: true, memoryIndex: true })
  assert.equal(config.threads.worktree, 'new-child')
})

test('the plugin setting enables projects nobody configured', () => {
  assert.equal(resolveConfig({ enableByDefault: true }).enabled, true)
})

test('local beats the default, the repository beats local', () => {
  assert.deepEqual(
    pick(resolveConfig({ local: { enabled: false }, enableByDefault: true })),
    { enabled: false, enabledBy: 'local' }
  )
  assert.deepEqual(
    pick(resolveConfig({ repository: { enabled: true }, local: { enabled: false } })),
    { enabled: true, enabledBy: 'repository' }
  )
})

test('the repository cannot set the coordinator model', () => {
  const config = resolveConfig({
    repository: { coordinator: { agent: 'codex', model: 'gpt-x' } },
    local: { coordinator: { model: 'opus', effort: 'high' } }
  })
  assert.deepEqual(config.coordinator, { agent: 'codex', model: 'opus', effort: 'high' })
})

test('keys merge per field across levels', () => {
  const config = resolveConfig({
    repository: { goal: 'Ship v1', inject: { memoryIndex: false } },
    local: { goal: 'local goal', threads: { agent: 'claude', worktree: 'existing' } }
  })
  assert.equal(config.goal, 'Ship v1')
  assert.deepEqual(config.inject, { instructions: true, memoryIndex: false })
  assert.deepEqual(config.threads, { agent: 'claude', worktree: 'existing' })
})

test('wrong types and unknown keys are dropped, not fatal', () => {
  assert.deepEqual(
    parseLayer({ enabled: 'yes', goal: 42, inject: { instructions: false }, extra: 1 }),
    { inject: { instructions: false } }
  )
  assert.deepEqual(parseLayer({ threads: { worktree: 'nowhere', agent: 'pi' } }), {
    threads: { agent: 'pi' }
  })
  assert.deepEqual(parseLayerText('{not json'), {})
  assert.deepEqual(parseLayerText(null), {})
})

function pick(config: { enabled: boolean; enabledBy: string }) {
  return { enabled: config.enabled, enabledBy: config.enabledBy }
}
