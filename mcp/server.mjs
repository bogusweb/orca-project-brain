#!/usr/bin/env node
// The `projects` MCP server: one tool, `project_context`, that reads the project's
// instructions and reads and writes its memory. Orca starts it for each agent; it finds the
// project from its working directory (or the `path` an agent passes) through
// ~/.orca-projects/workspaces.json, which the plugin's worker keeps current.
// Plain JavaScript, no dependencies: newline-delimited JSON-RPC over stdio.

import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { deleteNote, LIMITS, MemoryError, readIndex, readNote, saveNote } from './memory.mjs'

export const SERVER_NAME = 'projects'
export const SERVER_VERSION = '0.1.0'
const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05']

export const INSTRUCTIONS = [
  'This server holds the Orca project you are working in: its goal, instructions and memory.',
  "Before you start work, call `project_context` with action 'read' unless your first prompt",
  'already holds a <project-context> block. Follow the project instructions.',
  "Save a fact a later session would otherwise have to ask again with action 'memory_save':",
  'one note per subject; update an existing note (pass its name) rather than adding a second one.',
  'Do not save what the repository already records, or secrets.'
].join(' ')

export const TOOL = {
  name: 'project_context',
  title: 'Project context',
  description:
    "Read the project's goal, instructions and memory, and save or delete memory notes. " +
    "Actions: 'read' (goal, full instructions, memory index, files), 'memory_read' (the index, or one note by name), " +
    "'memory_save' (title, description, content; name to replace a note), 'memory_delete' (name).",
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['read', 'memory_read', 'memory_save', 'memory_delete'] },
      name: { type: 'string', description: 'Note name as the index lists it, e.g. "deploy-steps".' },
      title: { type: 'string', maxLength: LIMITS.title },
      description: {
        type: 'string',
        maxLength: LIMITS.description,
        description: 'One sentence on when a later session should read the note.'
      },
      content: { type: 'string', description: `Note body in Markdown, at most ${LIMITS.contentBytes / 1024} KB.` },
      path: {
        type: 'string',
        description: 'Absolute path of your working directory, only if the server says it cannot find the project.'
      }
    },
    required: ['action'],
    additionalProperties: false
  }
}

const normalize = (path) => {
  const unified = String(path).replace(/[\\/]+/g, '/').replace(/\/+$/, '')
  return /^[a-z]:\//i.test(unified) ? unified.toLowerCase() : unified
}

export const homeRoot = () => process.env.PROJECT_BRAIN_HOME || join(homedir(), '.orca-projects')

const readOrNull = async (path) => {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (error && error.code === 'ENOENT') return null
    throw error
  }
}

/** The registry entry whose worktree contains `cwd`, the deepest one when worktrees nest. */
export const findProject = async (root, cwd) => {
  let rows = []
  try {
    const parsed = JSON.parse((await readOrNull(join(root, 'workspaces.json'))) ?? '{}')
    rows = Array.isArray(parsed.workspaces) ? parsed.workspaces : []
  } catch {
    rows = []
  }
  const target = normalize(cwd)
  let best
  for (const row of rows) {
    if (typeof row?.path !== 'string' || typeof row.projectId !== 'string') continue
    const base = normalize(row.path)
    const inside = target === base || target.startsWith(`${base}/`)
    if (inside && (!best || base.length > normalize(best.path).length)) best = row
  }
  return best
}

/**
 * `aliases.json`: folders outside any worktree that belong to a project, such as an Orca bot's
 * home. The server learns one when an agent there names the project by `path`; afterwards that
 * folder finds the project by itself, and the worker shows the project for it in the panel.
 */
export const ALIASES_FILE = 'aliases.json'

const readAliases = async (root) => {
  try {
    const parsed = JSON.parse((await readOrNull(join(root, ALIASES_FILE))) ?? '{}')
    return Array.isArray(parsed.aliases)
      ? parsed.aliases.filter((row) => typeof row?.path === 'string' && typeof row.projectId === 'string')
      : []
  } catch {
    return []
  }
}

/** The project of `cwd`: its worktree in workspaces.json, else an alias folder holding it. */
export const resolveProject = async (root, cwd) => {
  const direct = await findProject(root, cwd)
  if (direct) return direct
  const target = normalize(cwd)
  const alias = (await readAliases(root)).find((row) => {
    const base = normalize(row.path)
    return target === base || target.startsWith(`${base}/`)
  })
  if (!alias) return undefined
  let rows = []
  try {
    const parsed = JSON.parse((await readOrNull(join(root, 'workspaces.json'))) ?? '{}')
    rows = Array.isArray(parsed.workspaces) ? parsed.workspaces : []
  } catch {
    rows = []
  }
  return rows.find((row) => row?.projectId === alias.projectId)
}

/** Remembers `cwd` as a folder of the project; never the home folder or the file-system root. */
export const rememberAlias = async (root, cwd, projectId) => {
  const target = normalize(cwd)
  if (!target || target === '/' || /^[a-z]:$/i.test(target) || target === normalize(homedir())) return false
  const aliases = await readAliases(root)
  const known = aliases.find((row) => normalize(row.path) === target)
  if (known?.projectId === projectId) return false
  const next = [...aliases.filter((row) => normalize(row.path) !== target), { path: cwd, projectId }]
  await mkdir(root, { recursive: true })
  const file = join(root, ALIASES_FILE)
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temporary, `${JSON.stringify({ version: 1, aliases: next }, null, 2)}\n`, 'utf8')
  await rename(temporary, file)
  return true
}

class ToolError extends Error {}

const text = (value) => ({ content: [{ type: 'text', text: value }] })

const readProject = async (dir, entry) => {
  const instructions = (await readOrNull(join(dir, 'INSTRUCTIONS.md'))) ?? ''
  const index = await readIndex(join(dir, 'memory'))
  let files = []
  try {
    files = (await readdir(join(dir, 'files'))).filter((name) => !name.startsWith('.'))
  } catch {
    files = []
  }
  return [
    `# Project: ${entry.projectName ?? entry.projectId}`,
    entry.goal ? `Goal: ${entry.goal}` : null,
    `## Instructions\n\n${instructions.replace(/<!--[\s\S]*?-->/g, '').trim() || '_None yet._'}`,
    `## Memory\n\n${index.replace(/^# Project memory\s*/, '').trim()}`,
    `## Files\n\nFolder: ${join(dir, 'files')}\n${files.length ? files.map((f) => `- ${f}`).join('\n') : '_Empty._'}`
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** Runs one tool call; `cwd` is where the server was started. */
export const callTool = async (args, { root = homeRoot(), cwd = process.cwd() } = {}) => {
  const input = args && typeof args === 'object' ? args : {}
  const entry = await resolveProject(root, input.path || cwd)
  if (entry && input.path && cwd) {
    const base = normalize(entry.path)
    const here = normalize(cwd)
    if (here !== base && !here.startsWith(`${base}/`) && !(await findProject(root, cwd))) {
      await rememberAlias(root, cwd, entry.projectId).catch(() => false)
    }
  }
  if (!entry) {
    throw new ToolError(
      `No Orca project is registered for ${input.path || cwd}. If that is not your working directory, ` +
        'call again with `path` set to it. Otherwise Projects is not set up for this workspace.'
    )
  }
  if (entry.enabled === false) {
    throw new ToolError('Projects is turned off in this project. The person can turn it on in Orca.')
  }
  const dir = join(root, entry.projectId)
  const memoryDir = join(dir, 'memory')
  try {
    switch (input.action) {
      case 'read':
        return text(await readProject(dir, entry))
      case 'memory_read':
        if (!input.name) return text(await readIndex(memoryDir))
        {
          const note = await readNote(memoryDir, input.name)
          return text(`# ${note.title}\n\n_${note.description}_ (updated ${note.updated || 'unknown'})\n\n${note.content}`)
        }
      case 'memory_save': {
        const saved = await saveNote(memoryDir, input)
        return text(`${saved.created ? 'Saved' : 'Updated'} note "${saved.name}".`)
      }
      case 'memory_delete': {
        if (!input.name) throw new ToolError('Pass the `name` of the note to delete.')
        const deleted = await deleteNote(memoryDir, input.name)
        return text(`Deleted note "${deleted.name}".`)
      }
      default:
        throw new ToolError("`action` must be 'read', 'memory_read', 'memory_save' or 'memory_delete'.")
    }
  } catch (error) {
    if (error instanceof MemoryError) throw new ToolError(error.message)
    throw error
  }
}

/** Answers one JSON-RPC message; returns null for notifications. */
export const handleMessage = async (message, context = {}) => {
  const { id, method, params } = message ?? {}
  const reply = (result) => (id === undefined ? null : { jsonrpc: '2.0', id, result })
  const fail = (code, msg) => (id === undefined ? null : { jsonrpc: '2.0', id, error: { code, message: msg } })

  switch (method) {
    case 'initialize': {
      const asked = params?.protocolVersion
      return reply({
        protocolVersion: SUPPORTED_PROTOCOLS.includes(asked) ? asked : SUPPORTED_PROTOCOLS[0],
        capabilities: { tools: {} },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        instructions: INSTRUCTIONS
      })
    }
    case 'ping':
      return reply({})
    case 'tools/list':
      return reply({ tools: [TOOL] })
    case 'tools/call': {
      if (params?.name !== TOOL.name) return fail(-32602, `Unknown tool: ${params?.name}`)
      try {
        return reply(await callTool(params.arguments, context))
      } catch (error) {
        const msg = error instanceof ToolError ? error.message : `Failed: ${error?.message ?? error}`
        return reply({ content: [{ type: 'text', text: msg }], isError: true })
      }
    }
    default:
      if (typeof method === 'string' && method.startsWith('notifications/')) return null
      return fail(-32601, `Method not found: ${method}`)
  }
}

export const serve = (input = process.stdin, output = process.stdout, context = {}) => {
  const lines = createInterface({ input, crlfDelay: Infinity })
  lines.on('line', async (line) => {
    if (!line.trim()) return
    let message
    try {
      message = JSON.parse(line)
    } catch {
      output.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`)
      return
    }
    const answer = await handleMessage(message, context)
    if (answer) output.write(`${JSON.stringify(answer)}\n`)
  })
  return lines
}

const startedDirectly = () => {
  const entry = process.argv[1] ? normalize(process.argv[1]) : ''
  return entry.endsWith('/server.mjs') || process.env.PROJECT_BRAIN_SERVE === '1'
}

if (startedDirectly()) serve()
