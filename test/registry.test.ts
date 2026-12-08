import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { WorkspaceRegistry, isLocalWorkspace, loadRegistry, saveRegistry } from '../src/registry.ts'

const entry = (path: string, workspaceId: string, projectId = 'p') => ({
  path,
  workspaceId,
  projectId,
  projectRoot: '/repo'
})

test('finds the deepest workspace containing a path', () => {
  const registry = new WorkspaceRegistry([entry('/w/repo', 'a', 'outer'), entry('/w/repo/sub', 'b', 'inner')])
  assert.equal(registry.byPath('/w/repo/sub/src')?.projectId, 'inner')
  assert.equal(registry.byPath('/w/repo/src')?.projectId, 'outer')
  assert.equal(registry.byPath('/w/repo-other'), undefined)
})

test('Windows paths match without case or slash style', () => {
  const registry = new WorkspaceRegistry([entry('C:\\Code\\Repo', 'a')])
  assert.equal(registry.byPath('c:/code/repo/src')?.workspaceId, 'a')
})

test('removes by path and survives a round trip through disk', async () => {
  const home = await mkdtemp(join(tmpdir(), 'pb-'))
  const registry = new WorkspaceRegistry([entry('/a', '1'), entry('/b', '2')])
  assert.equal(registry.removeByPath('/a/'), true)
  await saveRegistry(home, registry)
  const loaded = await loadRegistry(home)
  assert.deepEqual(loaded.entries(), [entry('/b', '2')])
  assert.deepEqual(WorkspaceRegistry.parse('{broken').entries(), [])
})

test('only local, non-WSL workspaces are served', () => {
  assert.equal(isLocalWorkspace({ hostId: 'local', path: '/x' }), true)
  assert.equal(isLocalWorkspace({ hostId: null, path: '/x' }), true)
  assert.equal(isLocalWorkspace({ hostId: 'ssh:box', path: '/x' }), false)
  assert.equal(isLocalWorkspace({ hostId: 'local', path: '\\\\wsl$\\Ubuntu\\x' }), false)
  assert.equal(isLocalWorkspace({ hostId: null, path: '//WSL.localhost/Ubuntu/x' }), false)
})
