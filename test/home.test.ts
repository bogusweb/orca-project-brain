import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  ensureProjectHome,
  projectIdFor,
  projectPaths,
  readLocalConfig,
  readRepositoryConfig,
  updateLocalConfig
} from '../src/home.ts'

test('project ids are readable, stable and distinct', () => {
  const a = projectIdFor({ id: 'repo-1', name: 'Zażółć Gęślą' })
  assert.match(a, /^zazolc-gesla-[0-9a-f]{8}$/)
  assert.equal(projectIdFor({ id: 'repo-1', name: 'Zażółć Gęślą' }), a)
  assert.notEqual(projectIdFor({ id: 'repo-2', name: 'Zażółć Gęślą' }), a)
})

test('ensureProjectHome creates folders and never overwrites instructions', async () => {
  const paths = projectPaths(await mkdtemp(join(tmpdir(), 'pb-')), 'p')
  assert.deepEqual(await ensureProjectHome(paths), { created: true })
  await writeFile(paths.instructions, 'mine')
  assert.deepEqual(await ensureProjectHome(paths), { created: false })
  assert.equal(await readFile(paths.instructions, 'utf8'), 'mine')
})

test('updateLocalConfig keeps keys it does not change', async () => {
  const paths = projectPaths(await mkdtemp(join(tmpdir(), 'pb-')), 'p')
  await updateLocalConfig(paths, { goal: 'Keep me', enabled: false })
  await updateLocalConfig(paths, { enabled: true })
  assert.deepEqual(await readLocalConfig(paths), { enabled: true, goal: 'Keep me' })
})

test('reads the repository file from .orca/projects.json', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pb-repo-'))
  assert.deepEqual(await readRepositoryConfig(root), {})
  await mkdir(join(root, '.orca'))
  await writeFile(join(root, '.orca', 'projects.json'), '{"enabled":true}')
  assert.deepEqual(await readRepositoryConfig(root), { enabled: true })
})
