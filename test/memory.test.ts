import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
// @ts-ignore -- plain JavaScript module
import { LIMITS, deleteNote, listNotes, normalizeName, readIndex, readNote, saveNote } from '../mcp/memory.mjs'

const dir = () => mkdtemp(join(tmpdir(), 'pb-mem-'))
const note = { title: 'Deploy steps', description: 'Read before deploying.', content: 'Run make deploy.' }

test('saving writes the note and rebuilds the index', async () => {
  const memory = await dir()
  assert.deepEqual(await saveNote(memory, note), { name: 'deploy-steps', created: true })
  const index = await readFile(join(memory, 'MEMORY.md'), 'utf8')
  assert.match(index, /- \[Deploy steps\]\(deploy-steps\.md\) — Read before deploying\./)
  const read = await readNote(memory, 'deploy-steps.md')
  assert.equal(read.content, 'Run make deploy.')
  assert.match(read.updated, /^\d{4}-/)
})

test('saving the same title updates instead of duplicating', async () => {
  const memory = await dir()
  await saveNote(memory, note)
  assert.equal((await saveNote(memory, { ...note, content: 'v2' })).created, false)
  assert.equal((await listNotes(memory)).length, 1)
  assert.equal((await readNote(memory, 'deploy-steps')).content, 'v2')
})

test('limits are enforced', async () => {
  const memory = await dir()
  await assert.rejects(saveNote(memory, { ...note, title: 'x'.repeat(LIMITS.title + 1) }), { code: 'too_long' })
  await assert.rejects(saveNote(memory, { ...note, description: '' }), { code: 'invalid_note' })
  await assert.rejects(
    saveNote(memory, { ...note, content: 'ż'.repeat(LIMITS.contentBytes) }),
    { code: 'too_long' }
  )
  for (let i = 0; i < LIMITS.notes; i++) {
    await writeFile(join(memory, `n${i}.md`), `---\ntitle: n${i}\ndescription: d\nupdated: x\n---\nc\n`)
  }
  await assert.rejects(saveNote(memory, { ...note, title: 'One more' }), { code: 'limit' })
})

test('names cannot leave the folder or hit the index', () => {
  assert.equal(normalizeName('memory/abc.md'), 'abc')
  assert.equal(normalizeName('../../etc/x'), 'x')
  assert.throws(() => normalizeName('..'), { code: 'invalid_name' })
  assert.throws(() => normalizeName('MEMORY'), { code: 'invalid_name' })
  assert.throws(() => normalizeName('A B'), { code: 'invalid_name' })
})

test('deleting removes the note and its index line', async () => {
  const memory = await dir()
  await saveNote(memory, note)
  await deleteNote(memory, 'deploy-steps')
  assert.match(await readIndex(memory), /No notes yet/)
  await assert.rejects(deleteNote(memory, 'deploy-steps'), { code: 'not_found' })
})
