// Importing a project brain from a bundle: a folder dropped into ~/.orca-projects/inbox/ that
// holds the same files as a project home, plus a `bundle.json` saying which project it is for.
// The inbox lives outside every repository, so a bundle is never committed by mistake.
//
//   ~/.orca-projects/inbox/<any-name>/      (or <any-name>.zip with the same files, at the
//     bundle.json                            top or in one folder inside the archive)          { "version": 1, "repository": "owner/name", "path": "~/code/app" }
//     project.json         optional, merged over the local configuration
//     INSTRUCTIONS.md      optional, replaces the instructions
//     memory/<slug>.md     optional notes, same format as the plugin's own
//     files/...            optional materials
//
// Every bundle in the inbox is listed; the ones whose `repository` or `path` match the project
// come first. Importing backs the project home up to ~/.orca-projects/backups/, copies the files
// in, rebuilds MEMORY.md and moves the bundle to inbox/imported/, so it is offered once.

import { cp, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readTextOrNull, updateLocalConfig, writeTextAtomic, type ProjectPaths } from './home.ts'
// @ts-ignore -- plain JavaScript shared with the MCP server
import { normalizeName, parseNote, rebuildIndex } from '../mcp/memory.mjs'
import { readZipFile, type ZipEntry } from './zip.ts'

export const INBOX_FOLDER = 'inbox'
export const IMPORTED_FOLDER = 'imported'
export const BUNDLE_FILE = 'bundle.json'
const STAGING_FOLDER = '.staging'

export type BundleTarget = { repository?: string; path?: string; name?: string }

export type Bundle = {
  /** Folder or .zip file in the inbox. */
  source: string
  kind: 'folder' | 'zip'
  /** Its name in the inbox: what the person picks. */
  id: string
  /** True when `repository` or `path` names this project. */
  matches: boolean
  name: string
  target: BundleTarget
  notes: number
  files: number
  hasInstructions: boolean
  hasConfig: boolean
}

export type ImportResult = {
  bundle: string
  backup: string | null
  notes: string[]
  files: number
  instructions: boolean
  config: string[]
  skipped: string[]
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const normalizePath = (path: string): string =>
  path
    .replace(/^~(?=$|[\\/])/, homedir())
    .replace(/[\\/]+/g, '/')
    .replace(/\/+$/, '')

/** `owner/name` from any GitHub-style remote URL, lower case; null for anything else. */
export const repositorySlug = (url: string): string | null => {
  const match = /[/:]([^/:\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(url.trim())
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : null
}

/** Remote repositories of a checkout, read from `.git/config` without running git. */
export const readRemoteSlugs = async (projectRoot: string): Promise<string[]> => {
  const config = await readTextOrNull(join(projectRoot, '.git', 'config')).catch(() => null)
  if (!config) return []
  return [...config.matchAll(/^\s*url\s*=\s*(.+)$/gm)]
    .map((match) => repositorySlug(match[1]!))
    .filter((slug): slug is string => slug !== null)
}

export const bundleMatches = (
  target: BundleTarget,
  project: { projectRoot: string; remotes: readonly string[] }
): boolean => {
  if (target.path && normalizePath(target.path) === normalizePath(project.projectRoot)) return true
  const repository = target.repository?.toLowerCase().replace(/\.git$/, '')
  return Boolean(repository && project.remotes.includes(repository))
}

const listEntries = async (dir: string): Promise<string[]> => {
  try {
    return await readdir(dir)
  } catch {
    return []
  }
}

/** Regular files under `dir`, relative paths; symlinks and hidden entries are left out. */
const walkFiles = async (dir: string, prefix = ''): Promise<string[]> => {
  const found: string[] = []
  for (const name of await listEntries(dir)) {
    if (name.startsWith('.')) continue
    const full = join(dir, name)
    const info = await lstat(full)
    if (info.isSymbolicLink()) continue
    if (info.isDirectory()) found.push(...(await walkFiles(full, `${prefix}${name}/`)))
    else if (info.isFile()) found.push(`${prefix}${name}`)
  }
  return found
}

const noteFiles = async (bundleDir: string): Promise<string[]> =>
  (await listEntries(join(bundleDir, 'memory'))).filter(
    (name) => name.endsWith('.md') && name !== 'MEMORY.md'
  )

const exists = async (path: string): Promise<boolean> =>
  lstat(path).then(
    (info) => !info.isSymbolicLink(),
    () => false
  )

type BundleFiles = {
  bundleJson: string | null
  notes: string[]
  files: string[]
  instructions: boolean
  config: boolean
}

const parseTarget = (text: string | null): BundleTarget | null => {
  if (!text) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (!isRecord(parsed)) return null
  const target: BundleTarget = {}
  if (typeof parsed.repository === 'string') target.repository = parsed.repository.trim()
  if (typeof parsed.path === 'string') target.path = parsed.path.trim()
  if (typeof parsed.name === 'string') target.name = parsed.name.trim()
  return target
}

const folderFiles = async (dir: string): Promise<BundleFiles> => ({
  bundleJson: (await exists(join(dir, BUNDLE_FILE))) ? await readTextOrNull(join(dir, BUNDLE_FILE)) : null,
  notes: await noteFiles(dir),
  files: await walkFiles(join(dir, 'files')),
  instructions: await exists(join(dir, 'INSTRUCTIONS.md')),
  config: await exists(join(dir, 'project.json'))
})

/** The folder inside an archive that holds bundle.json: the top, or one level down. */
const zipRoot = (entries: readonly ZipEntry[]): string | null => {
  const candidates = entries
    .filter((entry) => !entry.directory && entry.name.split('/').pop() === BUNDLE_FILE)
    .map((entry) => entry.name.slice(0, -BUNDLE_FILE.length))
    .filter((prefix) => prefix.split('/').length <= 2)
    .sort((a, b) => a.length - b.length)
  return candidates[0] ?? null
}

const zipFiles = (entries: readonly ZipEntry[]): BundleFiles & { root: string } | null => {
  const root = zipRoot(entries)
  if (root === null) return null
  const inside = entries
    .filter((entry) => !entry.directory && entry.name.startsWith(root))
    .map((entry) => ({ entry, path: entry.name.slice(root.length) }))
  const at = (path: string) => inside.find((item) => item.path === path)
  const bundleEntry = at(BUNDLE_FILE)
  return {
    root,
    bundleJson: bundleEntry ? bundleEntry.entry.read().toString('utf8') : null,
    notes: inside
      .map((item) => item.path)
      .filter((path) => /^memory\/[^/]+\.md$/.test(path) && path !== 'memory/MEMORY.md')
      .map((path) => path.slice('memory/'.length)),
    files: inside
      .map((item) => item.path)
      .filter((path) => path.startsWith('files/') && !path.split('/').some((part) => part.startsWith('.')))
      .map((path) => path.slice('files/'.length)),
    instructions: Boolean(at('INSTRUCTIONS.md')),
    config: Boolean(at('project.json'))
  }
}

const toBundle = (
  source: string,
  kind: Bundle['kind'],
  id: string,
  content: BundleFiles,
  project: { projectRoot: string; remotes: readonly string[] }
): Bundle | null => {
  const target = parseTarget(content.bundleJson)
  if (!target) return null
  return {
    source,
    kind,
    id,
    matches: bundleMatches(target, project),
    name: target.name || id.replace(/\.zip$/i, ''),
    target,
    notes: content.notes.length,
    files: content.files.length,
    hasInstructions: content.instructions,
    hasConfig: content.config
  }
}

/** One inbox entry as a bundle; null when it is not one (no readable bundle.json). */
export const readBundle = async (
  homeRoot: string,
  id: string,
  project: { projectRoot: string; remotes: readonly string[] }
): Promise<Bundle | null> => {
  const source = join(homeRoot, INBOX_FOLDER, id)
  const info = await lstat(source).catch(() => null)
  if (!info || info.isSymbolicLink()) return null
  if (info.isDirectory()) return toBundle(source, 'folder', id, await folderFiles(source), project)
  if (info.isFile() && /\.zip$/i.test(id)) {
    try {
      const content = zipFiles(await readZipFile(source))
      return content ? toBundle(source, 'zip', id, content, project) : null
    } catch {
      return null
    }
  }
  return null
}

/**
 * Every bundle waiting in the inbox: the ones for this project first, then the rest, each
 * group by name. A bundle for another project can still be imported on purpose.
 */
export const findBundles = async (
  homeRoot: string,
  project: { projectRoot: string }
): Promise<Bundle[]> => {
  const ids = (await listEntries(join(homeRoot, INBOX_FOLDER))).filter(
    (name) => name !== IMPORTED_FOLDER && !name.startsWith('.')
  )
  if (ids.length === 0) return []
  const context = { projectRoot: project.projectRoot, remotes: await readRemoteSlugs(project.projectRoot) }
  const bundles = (await Promise.all(ids.map((id) => readBundle(homeRoot, id, context)))).filter(
    (bundle): bundle is Bundle => bundle !== null
  )
  return bundles.sort((a, b) => Number(b.matches) - Number(a.matches) || a.id.localeCompare(b.id))
}

/** Unpacks a zip bundle's folder into a staging folder and returns its path. */
const stageZip = async (bundle: Bundle, homeRoot: string): Promise<string> => {
  const entries = await readZipFile(bundle.source)
  const root = zipRoot(entries)
  if (root === null) throw new Error(`${bundle.id} has no ${BUNDLE_FILE}.`)
  const staging = join(homeRoot, INBOX_FOLDER, STAGING_FOLDER, bundle.id)
  await rm(staging, { recursive: true, force: true })
  for (const entry of entries) {
    if (entry.directory || !entry.name.startsWith(root)) continue
    const destination = join(staging, entry.name.slice(root.length))
    await mkdir(join(destination, '..'), { recursive: true })
    await writeFile(destination, entry.read())
  }
  return staging
}

const stamp = (now: Date): string => now.toISOString().replace(/[:.]/g, '-')

/** Configuration keys a bundle may set; anything else in its project.json is ignored. */
const CONFIG_KEYS = ['enabled', 'goal', 'inject', 'coordinator', 'threads'] as const

export const importBundle = async (
  bundle: Bundle,
  paths: ProjectPaths,
  homeRoot: string,
  now = new Date()
): Promise<ImportResult> => {
  const dir = bundle.kind === 'zip' ? await stageZip(bundle, homeRoot) : bundle.source
  try {
    return await importFolder(bundle, dir, paths, homeRoot, now)
  } finally {
    if (bundle.kind === 'zip') await rm(dir, { recursive: true, force: true })
  }
}

const importFolder = async (
  bundle: Bundle,
  dir: string,
  paths: ProjectPaths,
  homeRoot: string,
  now: Date
): Promise<ImportResult> => {
  const result: ImportResult = {
    bundle: bundle.name,
    backup: null,
    notes: [],
    files: 0,
    instructions: false,
    config: [],
    skipped: []
  }

  if (await exists(paths.dir)) {
    result.backup = join(homeRoot, 'backups', `${paths.dir.split(/[\\/]/).pop()}-${stamp(now)}`)
    await mkdir(join(homeRoot, 'backups'), { recursive: true })
    await cp(paths.dir, result.backup, { recursive: true, verbatimSymlinks: true })
  }
  await mkdir(paths.memoryDir, { recursive: true })
  await mkdir(paths.filesDir, { recursive: true })

  const configText = await readTextOrNull(join(dir, 'project.json'))
  if (configText) {
    try {
      const parsed: unknown = JSON.parse(configText)
      if (isRecord(parsed)) {
        const changes = Object.fromEntries(CONFIG_KEYS.filter((key) => key in parsed).map((key) => [key, parsed[key]]))
        if (Object.keys(changes).length > 0) {
          await updateLocalConfig(paths, changes)
          result.config = Object.keys(changes)
        }
      }
    } catch {
      result.skipped.push('project.json (not valid JSON)')
    }
  }

  const instructions = await readTextOrNull(join(dir, 'INSTRUCTIONS.md'))
  if (instructions !== null && (await exists(join(dir, 'INSTRUCTIONS.md')))) {
    await writeTextAtomic(paths.instructions, instructions)
    result.instructions = true
  }

  for (const file of await noteFiles(dir)) {
    let slug: string
    try {
      slug = normalizeName(file)
    } catch {
      result.skipped.push(`memory/${file} (not a note name)`)
      continue
    }
    const source = join(dir, 'memory', file)
    if (!(await exists(source))) continue
    const text = await readFile(source, 'utf8')
    if (!parseNote(text).content) {
      result.skipped.push(`memory/${file} (empty)`)
      continue
    }
    await writeTextAtomic(join(paths.memoryDir, `${slug}.md`), text)
    result.notes.push(slug)
  }
  await rebuildIndex(paths.memoryDir)

  for (const relative of await walkFiles(join(dir, 'files'))) {
    const destination = join(paths.filesDir, relative)
    await mkdir(join(destination, '..'), { recursive: true })
    await cp(join(dir, 'files', relative), destination)
    result.files += 1
  }

  await archiveBundle(bundle, homeRoot, now)
  return result
}

/** Moves a bundle to inbox/imported/, so the panel stops offering it. Nothing is imported. */
export const archiveBundle = async (bundle: Bundle, homeRoot: string, now = new Date()): Promise<void> => {
  const imported = join(homeRoot, INBOX_FOLDER, IMPORTED_FOLDER)
  await mkdir(imported, { recursive: true })
  await rename(bundle.source, join(imported, `${stamp(now)}-${bundle.id}`))
}

/** The texts a bundle would write: its instructions and its notes by slug. */
const bundleTexts = async (bundle: Bundle): Promise<{ instructions: string | null; notes: Map<string, string> }> => {
  const notes = new Map<string, string>()
  const addNote = (file: string, text: string) => {
    try {
      notes.set(normalizeName(file), text)
    } catch {
      // Not a note name: the import skips it too.
    }
  }
  if (bundle.kind === 'folder') {
    for (const file of await noteFiles(bundle.source)) {
      const text = await readTextOrNull(join(bundle.source, 'memory', file))
      if (text !== null) addNote(file, text)
    }
    return { instructions: await readTextOrNull(join(bundle.source, 'INSTRUCTIONS.md')), notes }
  }
  const entries = await readZipFile(bundle.source)
  const root = zipRoot(entries)
  if (root === null) return { instructions: null, notes }
  let instructions: string | null = null
  for (const entry of entries) {
    if (entry.directory || !entry.name.startsWith(root)) continue
    const path = entry.name.slice(root.length)
    if (path === 'INSTRUCTIONS.md') instructions = entry.read().toString('utf8')
    else if (/^memory\/[^/]+\.md$/.test(path) && path !== 'memory/MEMORY.md') {
      addNote(path.slice('memory/'.length), entry.read().toString('utf8'))
    }
  }
  return { instructions, notes }
}

/**
 * True when the project home already holds everything the bundle carries: the same instructions
 * and every note with the same text. Such a bundle was imported another way (or copied back into
 * the inbox), so offering it again would only ask the person to repeat what is done.
 */
export const isAlreadyImported = (bundle: Bundle, paths: ProjectPaths): Promise<boolean> =>
  compareWithHome(bundle, paths).catch(() => false)

const compareWithHome = async (bundle: Bundle, paths: ProjectPaths): Promise<boolean> => {
  const texts = await bundleTexts(bundle)
  if (!texts || (texts.instructions === null && texts.notes.size === 0)) return false
  const same = (a: string | null, b: string | null) => a !== null && b !== null && a.trim() === b.trim()
  if (texts.instructions !== null && !same(texts.instructions, await readTextOrNull(paths.instructions))) return false
  for (const [slug, text] of texts.notes) {
    if (!same(text, await readTextOrNull(join(paths.memoryDir, `${slug}.md`)))) return false
  }
  return true
}

export const describeImport = (projectName: string, result: ImportResult): string => {
  const parts = [
    result.instructions ? 'instructions' : null,
    result.notes.length ? `${result.notes.length} notes` : null,
    result.files ? `${result.files} files` : null,
    result.config.length ? 'settings' : null
  ].filter(Boolean)
  const what = parts.length ? parts.join(', ') : 'nothing new'
  const skipped = result.skipped.length ? ` Skipped: ${result.skipped.join('; ')}.` : ''
  const backup = result.backup ? ' The previous project home is in ~/.orca-projects/backups.' : ''
  return `Imported ${what} into ${projectName} from “${result.bundle}”.${backup}${skipped}`
}
