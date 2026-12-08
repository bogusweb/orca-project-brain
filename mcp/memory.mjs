// Project memory: one Markdown note per fact, plus a generated index (MEMORY.md).
// Plain JavaScript without dependencies, so the MCP server runs on any Node the agent has,
// and the worker imports the same code.
//
// A note is `memory/<slug>.md`:
//   ---
//   title: Short title
//   description: One sentence on when to read it
//   updated: 2026-12-08T12:00:00.000Z
//   ---
//   Body text.

import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const LIMITS = Object.freeze({
  notes: 200,
  title: 64,
  description: 150,
  contentBytes: 8 * 1024
})

export const INDEX_FILE = 'MEMORY.md'

export class MemoryError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

/** @param {string} text */
export const slugFor = (text) =>
  text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/ł/g, 'l')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'note'

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/

/** Accepts `name`, `name.md` or `memory/name.md`; refuses anything that could leave the folder. */
export const normalizeName = (name) => {
  const base = String(name ?? '')
    .trim()
    .replace(/^.*[\\/]/, '')
    .replace(/\.md$/i, '')
  if (!SLUG_PATTERN.test(base) || base.toUpperCase() === 'MEMORY') {
    throw new MemoryError('invalid_name', `"${name}" is not a note name. Use the names the index lists.`)
  }
  return base
}

const oneLine = (text) => String(text ?? '').replace(/\s+/g, ' ').trim()

/** @param {string} text */
export const parseNote = (text) => {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text)
  if (!match) return { title: '', description: '', updated: '', content: text.trim() }
  const fields = Object.fromEntries(
    match[1]
      .split(/\r?\n/)
      .map((line) => /^(\w+):\s*(.*)$/.exec(line))
      .filter(Boolean)
      .map((m) => [m[1], m[2].trim()])
  )
  return {
    title: fields.title ?? '',
    description: fields.description ?? '',
    updated: fields.updated ?? '',
    content: match[2].trim()
  }
}

export const formatNote = ({ title, description, updated, content }) =>
  `---\ntitle: ${oneLine(title)}\ndescription: ${oneLine(description)}\nupdated: ${updated}\n---\n${content.trim()}\n`

const writeAtomic = async (path, text) => {
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temporary, text, 'utf8')
  await rename(temporary, path)
}

const readOrNull = async (path) => {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (error && error.code === 'ENOENT') return null
    throw error
  }
}

/** Every note, sorted by title. */
export const listNotes = async (memoryDir) => {
  let files = []
  try {
    files = await readdir(memoryDir)
  } catch (error) {
    if (error && error.code === 'ENOENT') return []
    throw error
  }
  const notes = await Promise.all(
    files
      .filter((file) => file.endsWith('.md') && file !== INDEX_FILE && SLUG_PATTERN.test(file.slice(0, -3)))
      .map(async (file) => {
        const text = (await readOrNull(join(memoryDir, file))) ?? ''
        const note = parseNote(text)
        const name = file.slice(0, -3)
        return { name, ...note, title: note.title || name }
      })
  )
  return notes.sort((a, b) => a.title.localeCompare(b.title))
}

export const renderIndex = (notes) => {
  const lines = notes.map((note) =>
    `- [${note.title}](${note.name}.md)${note.description ? ` — ${note.description}` : ''}`
  )
  return `# Project memory\n\n${lines.length ? lines.join('\n') : '_No notes yet._'}\n`
}

/** Rewrites MEMORY.md from the notes on disk and returns its text. */
export const rebuildIndex = async (memoryDir) => {
  await mkdir(memoryDir, { recursive: true })
  const text = renderIndex(await listNotes(memoryDir))
  await writeAtomic(join(memoryDir, INDEX_FILE), text)
  return text
}

export const readIndex = async (memoryDir) =>
  (await readOrNull(join(memoryDir, INDEX_FILE))) ?? renderIndex(await listNotes(memoryDir))

export const readNote = async (memoryDir, name) => {
  const slug = normalizeName(name)
  const text = await readOrNull(join(memoryDir, `${slug}.md`))
  if (text === null) throw new MemoryError('not_found', `No note named "${slug}".`)
  return { name: slug, ...parseNote(text) }
}

const validate = ({ title, description, content }) => {
  const t = oneLine(title)
  const d = oneLine(description)
  const c = String(content ?? '').trim()
  if (!t) throw new MemoryError('invalid_note', 'A note needs a title.')
  if (t.length > LIMITS.title) throw new MemoryError('too_long', `Title is over ${LIMITS.title} characters.`)
  if (!d) throw new MemoryError('invalid_note', 'A note needs a one-sentence description of when to read it.')
  if (d.length > LIMITS.description) {
    throw new MemoryError('too_long', `Description is over ${LIMITS.description} characters.`)
  }
  if (!c) throw new MemoryError('invalid_note', 'A note needs content.')
  if (Buffer.byteLength(c, 'utf8') > LIMITS.contentBytes) {
    throw new MemoryError('too_long', `Content is over ${LIMITS.contentBytes / 1024} KB: split it into narrower notes.`)
  }
  return { title: t, description: d, content: c }
}

/**
 * Creates a note, or replaces the one `name` names. Without `name`, a note whose title
 * makes the same slug is updated rather than duplicated.
 */
export const saveNote = async (memoryDir, input, now = new Date()) => {
  const note = validate(input)
  await mkdir(memoryDir, { recursive: true })
  const slug = input.name ? normalizeName(input.name) : slugFor(note.title)
  const path = join(memoryDir, `${slug}.md`)
  const exists = (await readOrNull(path)) !== null
  if (!exists && (await listNotes(memoryDir)).length >= LIMITS.notes) {
    throw new MemoryError('limit', `Memory holds ${LIMITS.notes} notes: delete or merge some first.`)
  }
  await writeAtomic(path, formatNote({ ...note, updated: now.toISOString() }))
  await rebuildIndex(memoryDir)
  return { name: slug, created: !exists }
}

export const deleteNote = async (memoryDir, name) => {
  const slug = normalizeName(name)
  try {
    await unlink(join(memoryDir, `${slug}.md`))
  } catch (error) {
    if (error && error.code === 'ENOENT') throw new MemoryError('not_found', `No note named "${slug}".`)
    throw error
  }
  await rebuildIndex(memoryDir)
  return { name: slug, deleted: true }
}
