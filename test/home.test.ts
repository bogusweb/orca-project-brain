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
  readOriginSlug,
  readRepositoryConfig,
  repositoryHomeId,
  resolveProjectHomeId,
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

const gitRepo = async (config: string): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'pb-git-'))
  await mkdir(join(root, '.git'))
  await writeFile(join(root, '.git', 'config'), config)
  return root
}

test('readOriginSlug prefers origin, reads any URL form and follows a worktree .git file', async () => {
  const root = await gitRepo(
    '[core]\n\tbare = false\n[remote "upstream"]\n\turl = https://github.com/other/fork.git\n' +
      '[remote "origin"]\n\turl = git@github.com:Acme/Brain.git\n[branch "main"]\n\tremote = origin\n'
  )
  assert.equal(await readOriginSlug(root), 'acme/brain')
  assert.equal(await readOriginSlug(await gitRepo('[remote "fork"]\n\turl = ssh://git@host:22/team/app\n')), 'team/app')
  assert.equal(await readOriginSlug(await gitRepo('[core]\n\tbare = false\n')), null)
  assert.equal(await readOriginSlug(await mkdtemp(join(tmpdir(), 'pb-nogit-'))), null)

  const worktree = await mkdtemp(join(tmpdir(), 'pb-wt-'))
  await mkdir(join(root, '.git', 'worktrees', 'wt'), { recursive: true })
  await writeFile(join(root, '.git', 'worktrees', 'wt', 'commondir'), '../..\n')
  await writeFile(join(worktree, '.git'), `gitdir: ${join(root, '.git', 'worktrees', 'wt')}\n`)
  assert.equal(await readOriginSlug(worktree), 'acme/brain')
})

test('a repository keeps one home when Orca adds it again under a new id', async () => {
  const home = await mkdtemp(join(tmpdir(), 'pb-home-'))
  const repo = await gitRepo('[remote "origin"]\n\turl = https://github.com/acme/brain.git\n')
  const keyed = repositoryHomeId('acme/brain')
  assert.match(keyed, /^brain-[0-9a-f]{8}$/)

  // A home made under Orca's id moves to the repository's home, with its notes.
  const first = { id: 'orca-1', name: 'Brain', path: repo }
  const legacy = projectPaths(home, projectIdFor(first))
  await ensureProjectHome(legacy)
  await writeFile(join(legacy.memoryDir, 'note.md'), 'kept')
  assert.equal(await resolveProjectHomeId(home, first), keyed)
  assert.equal(await readFile(join(projectPaths(home, keyed).memoryDir, 'note.md'), 'utf8'), 'kept')

  // The repository added again, or cloned elsewhere, finds the same home; a second old home stays.
  const again = { id: 'orca-2', name: 'Brain again', path: repo }
  await ensureProjectHome(projectPaths(home, projectIdFor(again)))
  assert.equal(await resolveProjectHomeId(home, again), keyed)
  assert.ok(await readFile(projectPaths(home, projectIdFor(again)).instructions, 'utf8'))

  // Without a remote Orca's id still names the home.
  const plain = { id: 'orca-3', name: 'Notes', path: await mkdtemp(join(tmpdir(), 'pb-plain-')) }
  assert.equal(await resolveProjectHomeId(home, plain), projectIdFor(plain))
})
