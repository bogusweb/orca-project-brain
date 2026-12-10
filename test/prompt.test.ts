import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  BLOCK_OPEN,
  INSTRUCTIONS_MAX_LENGTH,
  buildProjectBlock,
  prependBlock,
  instructionsText,
  stripComments,
  truncate
} from '../src/prompt.ts'

const inject = { instructions: true, memoryIndex: true }

test('the block keeps a fixed order: goal, instructions, memory, tool hint', () => {
  const block = buildProjectBlock({
    projectName: 'Brain',
    goal: 'Ship it',
    instructions: '# Rules\n<!-- hint -->\nWrite tests.',
    memoryIndex: '- [a.md](a.md) — note',
    inject
  })!
  const order = ['Project: Brain', 'Project goal: Ship it', 'Write tests.', '- [a.md]', 'project_context']
  const positions = order.map((part) => block.indexOf(part))
  assert.ok(positions.every((p) => p >= 0), block)
  assert.deepEqual([...positions].sort((a, b) => a - b), positions)
  assert.ok(!block.includes('hint'))
})

test('nothing to say means no block', () => {
  assert.equal(
    buildProjectBlock({ projectName: 'x', goal: '', instructions: '<!-- only -->', memoryIndex: '', inject }),
    null
  )
})

test('inject switches leave sections out', () => {
  const block = buildProjectBlock({
    projectName: 'x',
    goal: '',
    instructions: 'Do A',
    memoryIndex: 'index',
    inject: { instructions: false, memoryIndex: true }
  })!
  assert.ok(!block.includes('Do A'))
  assert.ok(block.includes('index'))
})

test('long instructions are cut with a pointer to the rest', () => {
  const long = 'line\n'.repeat(INSTRUCTIONS_MAX_LENGTH)
  const block = buildProjectBlock({ projectName: 'x', goal: '', instructions: long, memoryIndex: null, inject })!
  assert.ok(block.length < INSTRUCTIONS_MAX_LENGTH + 1_000)
  assert.match(block, /Truncated/)
  assert.equal(truncate('short', 10, 'x'), 'short')
})

test('a prompt gets the block once', () => {
  const once = prependBlock('do the thing', `${BLOCK_OPEN}\nctx`)
  assert.ok(once.endsWith('do the thing'))
  assert.equal(prependBlock(once, `${BLOCK_OPEN}\nctx`), once)
  assert.equal(prependBlock('plain', null), 'plain')
})

test('stripComments drops the template hint, so a file of only that is empty', () => {
  assert.equal(stripComments('# Rules\n\n<!-- hint\nover lines -->\n'), '# Rules')
  assert.equal(stripComments('<!-- only a hint -->\n'), '')
})

test('the fresh instructions template counts as empty', () => {
  const template = '# Project instructions\n\n<!-- Every agent Orca starts in this project reads this file first. -->\n'
  assert.equal(instructionsText(template), '')
  assert.equal(instructionsText(`${template}\nBe brief.`), 'Be brief.')
})
