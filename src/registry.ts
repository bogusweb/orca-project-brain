// `workspaces.json`: which project home each worktree belongs to. The worker keeps it current;
// the MCP server, started by the agent in a worktree, reads it to find its project by cwd.

import { join } from 'node:path'
import { readTextOrNull, writeTextAtomic } from './home.ts'

export type WorkspaceEntry = {
  /** Absolute worktree path, as Orca lists it. */
  path: string
  /** Folder name of the project home. */
  projectId: string
  /** Orca's id for the workspace (`workspace.list`). */
  workspaceId: string
  /** Main checkout of the project, where `.orca/projects.json` is read from. */
  projectRoot: string
  /** Copied from the resolved configuration for the MCP server, which reads no config files. */
  projectName?: string
  enabled?: boolean
  goal?: string
}

export type RegistryFile = {
  version: 1
  workspaces: WorkspaceEntry[]
}

export const REGISTRY_FILE_NAME = 'workspaces.json'

const normalize = (path: string): string => {
  const unified = path.replace(/[\\/]+/g, '/').replace(/\/+$/, '')
  // Windows paths compare without case.
  return /^[a-z]:\//i.test(unified) ? unified.toLowerCase() : unified
}

const isInside = (child: string, parent: string): boolean =>
  child === parent || child.startsWith(`${parent}/`)

export class WorkspaceRegistry {
  #byWorkspaceId = new Map<string, WorkspaceEntry>()

  constructor(entries: readonly WorkspaceEntry[] = []) {
    for (const entry of entries) this.upsert(entry)
  }

  upsert(entry: WorkspaceEntry): void {
    this.#byWorkspaceId.set(entry.workspaceId, entry)
  }

  removeByWorkspaceId(workspaceId: string): boolean {
    return this.#byWorkspaceId.delete(workspaceId)
  }

  removeByPath(path: string): boolean {
    const target = normalize(path)
    for (const [id, entry] of this.#byWorkspaceId) {
      if (normalize(entry.path) === target) return this.#byWorkspaceId.delete(id)
    }
    return false
  }

  byWorkspaceId(workspaceId: string): WorkspaceEntry | undefined {
    return this.#byWorkspaceId.get(workspaceId)
  }

  /** The workspace whose path contains `cwd`, the deepest one when worktrees nest. */
  byPath(cwd: string): WorkspaceEntry | undefined {
    const target = normalize(cwd)
    let best: WorkspaceEntry | undefined
    for (const entry of this.#byWorkspaceId.values()) {
      const root = normalize(entry.path)
      if (isInside(target, root) && (!best || root.length > normalize(best.path).length)) {
        best = entry
      }
    }
    return best
  }

  entries(): WorkspaceEntry[] {
    return [...this.#byWorkspaceId.values()].sort((a, b) => a.path.localeCompare(b.path))
  }

  toJSON(): RegistryFile {
    return { version: 1, workspaces: this.entries() }
  }

  static parse(text: string | null): WorkspaceRegistry {
    if (!text) return new WorkspaceRegistry()
    try {
      const parsed = JSON.parse(text) as Partial<RegistryFile>
      const rows = Array.isArray(parsed.workspaces) ? parsed.workspaces : []
      return new WorkspaceRegistry(
        rows.filter(
          (row): row is WorkspaceEntry =>
            typeof row?.path === 'string' &&
            typeof row.projectId === 'string' &&
            typeof row.workspaceId === 'string' &&
            typeof row.projectRoot === 'string'
        )
      )
    } catch {
      return new WorkspaceRegistry()
    }
  }
}

export const registryPath = (homeRoot: string): string => join(homeRoot, REGISTRY_FILE_NAME)

export const loadRegistry = async (homeRoot: string): Promise<WorkspaceRegistry> =>
  WorkspaceRegistry.parse(await readTextOrNull(registryPath(homeRoot)))

export const saveRegistry = async (homeRoot: string, registry: WorkspaceRegistry): Promise<void> =>
  writeTextAtomic(registryPath(homeRoot), `${JSON.stringify(registry, null, 2)}\n`)

/** Desktop workers serve local workspaces only: SSH, `runtime:` and WSL paths are left alone. */
/** Orca keeps each bot in its own folder under `~/.orca/bots/`. */
export const isBotHome = (path: string): boolean => /[\\/]\.orca[\\/]bots[\\/][^\\/]+[\\/]?$/.test(path)

export const isLocalWorkspace = (row: { hostId: string | null; path: string }): boolean => {
  if (row.hostId !== null && row.hostId !== 'local') return false
  const lower = row.path.toLowerCase().replace(/\\/g, '/')
  return !(lower.startsWith('//wsl.localhost/') || lower.startsWith('//wsl$/'))
}

/**
 * `aliases.json`, written by the MCP server: folders outside every worktree that belong to a
 * project, such as the home of the project's Orca bot.
 */
export const ALIASES_FILE_NAME = 'aliases.json'

export type ProjectAliases = { projectFor(path: string): string | undefined }

export const parseAliases = (text: string | null): ProjectAliases => {
  let rows: { path: string; projectId: string }[] = []
  try {
    const parsed = JSON.parse(text ?? '{}') as { aliases?: unknown }
    rows = (Array.isArray(parsed.aliases) ? parsed.aliases : []).filter(
      (row): row is { path: string; projectId: string } =>
        typeof row?.path === 'string' && typeof row.projectId === 'string'
    )
  } catch {
    rows = []
  }
  return {
    projectFor(path: string) {
      const target = normalize(path)
      return rows.find((row) => isInside(target, normalize(row.path)))?.projectId
    }
  }
}

export const loadAliases = async (homeRoot: string): Promise<ProjectAliases> =>
  parseAliases(await readTextOrNull(join(homeRoot, ALIASES_FILE_NAME)))
