import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tabForKey } from '../src/frame/tab-keys.ts'

const order = ['threads', 'context', 'memory'] as const

test('arrows move and wrap, Home/End jump, other keys do nothing', () => {
  assert.equal(tabForKey(order, 'threads', 'ArrowRight'), 'context')
  assert.equal(tabForKey(order, 'memory', 'ArrowRight'), 'threads')
  assert.equal(tabForKey(order, 'threads', 'ArrowLeft'), 'memory')
  assert.equal(tabForKey(order, 'context', 'Home'), 'threads')
  assert.equal(tabForKey(order, 'context', 'End'), 'memory')
  assert.equal(tabForKey(order, 'context', 'Enter'), undefined)
})
