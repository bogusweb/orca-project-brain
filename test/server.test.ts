import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
// @ts-ignore -- plain JavaScript module
import { handleMessage } from '../mcp/server.mjs'
import { installServer } from '../src/install.ts'
import manifest from '../orca-plugin.json' with { type: 'json' }

const setup = async (enabled = true) => {
  const root = await mkdtemp(join(tmpdir(), 'pb-srv-'))
  await mkdir(join(root, 'proj-1', 'memory'), { recursive: true })
  await writeFile(join(root, 'proj-1', 'INSTRUCTIONS.md'), '# Rules\n<!-- hint -->\nUse tabs.')
  await writeFile(
    join(root, 'workspaces.json'),
    JSON.stringify({
      version: 1,
      workspaces: [
        { path: '/w/repo', projectId: 'proj-1', workspaceId: 'a', projectRoot: '/w/repo', projectName: 'Brain', goal: 'Ship', enabled }
      ]
    })
  )
  return root
}

const callTool = (root: string, args: object, cwd = '/w/repo/src') =>
  handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'project_context', arguments: args } }, { root, cwd })

test('initialize answers with tools and instructions', async () => {
  const answer = await handleMessage({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-03-26' } })
  assert.equal(answer.result.protocolVersion, '2025-03-26')
  assert.match(answer.result.instructions, /project_context/)
  const list = await handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
  assert.equal(list.result.tools[0].name, 'project_context')
  assert.equal(await handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }), null)
})

test('read, save, read note, delete through the tool', async () => {
  const root = await setup()
  const read = await callTool(root, { action: 'read' })
  assert.match(read.result.content[0].text, /Goal: Ship[\s\S]*Use tabs\./)
  assert.doesNotMatch(read.result.content[0].text, /hint/)

  const saved = await callTool(root, { action: 'memory_save', title: 'Style', description: 'Formatting rules.', content: 'Tabs.' })
  assert.equal(saved.result.isError, undefined)
  const index = await callTool(root, { action: 'memory_read' })
  assert.match(index.result.content[0].text, /\[Style\]\(style\.md\)/)
  const one = await callTool(root, { action: 'memory_read', name: 'style' })
  assert.match(one.result.content[0].text, /Tabs\./)
  const deleted = await callTool(root, { action: 'memory_delete', name: 'style' })
  assert.match(deleted.result.content[0].text, /Deleted/)
})

test('errors come back as tool errors, not crashes', async () => {
  const root = await setup()
  const outside = await callTool(root, { action: 'read' }, '/elsewhere')
  assert.equal(outside.result.isError, true)
  assert.match(outside.result.content[0].text, /path/)
  const viaPath = await callTool(root, { action: 'read', path: '/w/repo' }, '/elsewhere')
  assert.equal(viaPath.result.isError, undefined)
  const bad = await callTool(root, { action: 'memory_save', title: 'x' })
  assert.equal(bad.result.isError, true)
  const off = await callTool(await setup(false), { action: 'read' })
  assert.match(off.result.content[0].text, /turned off/)
})

test('the manifest command starts the installed server over stdio', async () => {
  const root = await setup()
  assert.deepEqual(await installServer(root), ['server.mjs', 'memory.mjs'])
  assert.deepEqual(await installServer(root), [])
  const server = manifest.contributes.mcpServers[0]
  const child = spawn(server.command, server.args, {
    cwd: tmpdir(),
    env: { ...process.env, ...server.env, PROJECT_BRAIN_HOME: root }
  })
  const answer = await new Promise<string>((resolve, reject) => {
    child.stdout.once('data', (data) => resolve(String(data)))
    child.once('error', reject)
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/list' })}\n`)
  })
  child.kill()
  assert.equal(JSON.parse(answer).result.tools[0].name, 'project_context')
})

test('a folder that names the project by path finds it alone afterwards (a bot home)', async () => {
  const root = await setup()
  const before = await callTool(root, { action: 'read' }, '/bots/coordinator')
  assert.equal(before.result.isError, true)
  const named = await callTool(root, { action: 'read', path: '/w/repo' }, '/bots/coordinator')
  assert.equal(named.result.isError, undefined)
  const after = await callTool(root, { action: 'read' }, '/bots/coordinator/sub')
  assert.equal(after.result.isError, undefined)
  assert.match(after.result.content[0].text, /# Project: Brain/)
  const aliases = JSON.parse(await readFile(join(root, 'aliases.json'), 'utf8'))
  assert.deepEqual(aliases.aliases, [{ path: '/bots/coordinator', projectId: 'proj-1' }])
  // Inside the worktree itself, or from the home folder, nothing is remembered.
  await callTool(root, { action: 'read', path: '/w/repo' }, homedir())
  assert.equal(JSON.parse(await readFile(join(root, 'aliases.json'), 'utf8')).aliases.length, 1)
})
