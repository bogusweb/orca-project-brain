import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { projectPaths } from '../src/home.ts'
import { BUNDLE_PROMPT } from '../src/import-prompt.ts'
import {
  archiveBundle,
  bundleMatches,
  describeImport,
  findBundles,
  importBundle,
  isAlreadyImported,
  readRemoteSlugs,
  repositorySlug
} from '../src/import.ts'
import { readZip, safeEntryName } from '../src/zip.ts'
import { makeZip } from './helpers/zip.ts'

const note = (title: string) => `---\ntitle: ${title}\ndescription: When to read ${title}.\nupdated: 2026-12-08T00:00:00.000Z\n---\nAbout ${title}.\n`

const setup = async () => {
  const root = await mkdtemp(join(tmpdir(), 'pb-imp-'))
  const home = join(root, 'home')
  const repo = join(root, 'repo')
  await mkdir(join(repo, '.git'), { recursive: true })
  await writeFile(join(repo, '.git', 'config'), '[remote "origin"]\n\turl = git@github.com:Acme/Shop.git\n')
  await mkdir(join(home, 'inbox'), { recursive: true })
  return { home, repo, paths: projectPaths(home, 'shop-1234') }
}

const writeFolderBundle = async (dir: string, bundle: object) => {
  await mkdir(join(dir, 'memory'), { recursive: true })
  await mkdir(join(dir, 'files', 'specs'), { recursive: true })
  await writeFile(join(dir, 'bundle.json'), JSON.stringify(bundle))
  await writeFile(join(dir, 'project.json'), JSON.stringify({ goal: 'Ship the shop', extra: 1 }))
  await writeFile(join(dir, 'INSTRUCTIONS.md'), '# Rules\nWrite tests.')
  await writeFile(join(dir, 'memory', 'deploy.md'), note('Deploy'))
  await writeFile(join(dir, 'memory', 'MEMORY.md'), 'stale index')
  await writeFile(join(dir, 'memory', 'Bad Name.md'), note('Bad'))
  await writeFile(join(dir, 'files', 'specs', 'plan.md'), '# Plan')
}

test('remote URLs become owner/name slugs', async () => {
  assert.equal(repositorySlug('git@github.com:Acme/Shop.git'), 'acme/shop')
  assert.equal(repositorySlug('https://github.com/acme/shop'), 'acme/shop')
  const { repo } = await setup()
  assert.deepEqual(await readRemoteSlugs(repo), ['acme/shop'])
  assert.ok(bundleMatches({ repository: 'ACME/shop' }, { projectRoot: repo, remotes: ['acme/shop'] }))
  assert.ok(bundleMatches({ path: `${repo}/` }, { projectRoot: repo, remotes: [] }))
  assert.ok(!bundleMatches({ repository: 'acme/other' }, { projectRoot: repo, remotes: ['acme/shop'] }))
})

test('a folder bundle is found, imported with a backup, and moved out of the inbox', async () => {
  const { home, repo, paths } = await setup()
  await writeFolderBundle(join(home, 'inbox', 'shop-brain'), { version: 1, repository: 'acme/shop', name: 'Shop' })
  await mkdir(paths.memoryDir, { recursive: true })
  await writeFile(paths.instructions, 'old rules')
  await writeFile(paths.config, JSON.stringify({ enabled: true, coordinator: { agent: 'codex' } }))

  const [bundle, ...rest] = await findBundles(home, { projectRoot: repo })
  assert.equal(rest.length, 0)
  assert.equal(bundle!.matches, true)
  assert.equal(bundle!.name, 'Shop')
  assert.equal(bundle!.notes, 2)
  assert.equal(bundle!.files, 1)

  const result = await importBundle(bundle!, paths, home, new Date('2026-12-08T10:00:00Z'))
  assert.deepEqual(result.notes, ['deploy'])
  assert.deepEqual(result.config, ['goal'])
  assert.match(result.skipped.join(), /Bad Name\.md/)
  assert.equal(await readFile(paths.instructions, 'utf8'), '# Rules\nWrite tests.')
  const config = JSON.parse(await readFile(paths.config, 'utf8'))
  assert.deepEqual(config, { enabled: true, coordinator: { agent: 'codex' }, goal: 'Ship the shop' })
  assert.match(await readFile(paths.memoryIndex, 'utf8'), /\[Deploy\]\(deploy\.md\)/)
  assert.equal(await readFile(join(paths.filesDir, 'specs', 'plan.md'), 'utf8'), '# Plan')
  assert.equal(await readFile(join(result.backup!, 'INSTRUCTIONS.md'), 'utf8'), 'old rules')
  assert.deepEqual(await findBundles(home, { projectRoot: repo }), [])
  assert.equal((await readdir(join(home, 'inbox', 'imported'))).length, 1)
  assert.match(describeImport('Shop', result), /Imported instructions, 1 notes, 1 files, settings into Shop/)
})

test('a zip bundle with a top folder is listed and imported', async () => {
  const { home, repo, paths } = await setup()
  await writeFile(
    join(home, 'inbox', 'shop-brain.zip'),
    makeZip({
      'shop-brain/bundle.json': JSON.stringify({ version: 1, repository: 'acme/shop' }),
      'shop-brain/INSTRUCTIONS.md': 'Zip rules',
      'shop-brain/memory/api.md': note('API'),
      'shop-brain/files/history.md': '# History',
      '__MACOSX/shop-brain/._api.md': 'junk'
    })
  )
  const bundles = await findBundles(home, { projectRoot: repo })
  assert.equal(bundles.length, 1)
  assert.equal(bundles[0]!.kind, 'zip')
  assert.equal(bundles[0]!.name, 'shop-brain')
  const result = await importBundle(bundles[0]!, paths, home)
  assert.equal(result.backup, null)
  assert.deepEqual(result.notes, ['api'])
  assert.equal(await readFile(paths.instructions, 'utf8'), 'Zip rules')
  assert.equal(await readFile(join(paths.filesDir, 'history.md'), 'utf8'), '# History')
  assert.deepEqual(await findBundles(home, { projectRoot: repo }), [])
  assert.deepEqual(await readdir(join(home, 'inbox', '.staging')), [])
})

test('bundles for this project come first; others are listed but marked', async () => {
  const { home, repo } = await setup()
  await writeFile(join(home, 'inbox', 'a-other.zip'), makeZip({ 'bundle.json': JSON.stringify({ repository: 'acme/other' }) }, { store: true }))
  await writeFile(join(home, 'inbox', 'b-shop.zip'), makeZip({ 'bundle.json': JSON.stringify({ repository: 'acme/shop' }) }))
  await writeFile(join(home, 'inbox', 'notes.txt'), 'not a bundle')
  await writeFile(join(home, 'inbox', 'broken.zip'), 'not a zip')
  await mkdir(join(home, 'inbox', 'no-bundle-json'))
  const bundles = await findBundles(home, { projectRoot: repo })
  assert.deepEqual(bundles.map((b) => [b.id, b.matches]), [['b-shop.zip', true], ['a-other.zip', false]])
})

test('zip entries that could leave the folder are dropped', () => {
  assert.equal(safeEntryName('../evil.md'), null)
  assert.equal(safeEntryName('/etc/passwd'), null)
  assert.equal(safeEntryName('a/../../b'), null)
  assert.equal(safeEntryName('ok/./file.md'), 'ok/file.md')
  const entries = readZip(makeZip({ '../evil.md': 'x', 'good.md': 'y' }))
  assert.deepEqual(entries.map((e) => e.name), ['good.md'])
  assert.equal(entries[0]!.read().toString(), 'y')
})

test('the bundle prompt describes every part of a bundle', () => {
  for (const part of ['bundle.json', 'project.json', 'INSTRUCTIONS.md', 'memory/', 'files/', 'title:', 'description:']) {
    assert.ok(BUNDLE_PROMPT.includes(part), part)
  }
})

test('a bundle whose instructions and notes are already home counts as imported', async () => {
  const { home, repo, paths } = await setup()
  await writeFolderBundle(join(home, 'inbox', 'shop-brain'), { version: 1, repository: 'acme/shop' })
  const [bundle] = await findBundles(home, { projectRoot: repo })
  assert.equal(await isAlreadyImported(bundle!, paths), false)

  await mkdir(paths.memoryDir, { recursive: true })
  await writeFile(paths.instructions, '# Rules\nWrite tests.\n')
  await writeFile(join(paths.memoryDir, 'deploy.md'), note('Deploy'))
  assert.equal(await isAlreadyImported(bundle!, paths), true)

  await writeFile(join(paths.memoryDir, 'deploy.md'), note('Deploy, changed'))
  assert.equal(await isAlreadyImported(bundle!, paths), false)
})

test('a zip bundle is compared with the home too, and archiving takes it off the list', async () => {
  const { home, repo, paths } = await setup()
  await writeFile(
    join(home, 'inbox', 'shop.zip'),
    makeZip({
      'shop/bundle.json': JSON.stringify({ version: 1, repository: 'acme/shop' }),
      'shop/memory/deploy.md': note('Deploy')
    })
  )
  await mkdir(paths.memoryDir, { recursive: true })
  await writeFile(join(paths.memoryDir, 'deploy.md'), note('Deploy'))
  const [bundle] = await findBundles(home, { projectRoot: repo })
  assert.equal(await isAlreadyImported(bundle!, paths), true)

  await archiveBundle(bundle!, home, new Date('2026-12-09T01:00:00Z'))
  assert.deepEqual(await findBundles(home, { projectRoot: repo }), [])
  assert.deepEqual(await readdir(join(home, 'inbox', 'imported')), ['2026-12-09T01-00-00-000Z-shop.zip'])
})
