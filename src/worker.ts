// The plugin's worker: keeps each project's configuration and prompt block in memory, so the
// hooks answer without reading the disk, and keeps `workspaces.json` current for the MCP server.

import { watch, type FSWatcher } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import type { OrcaWorkerApi } from 'orca/worker'
import { resolveConfig, type ResolvedConfig } from './config.ts'
import {
  defaultHomeRoot,
  ensureProjectHome,
  projectIdFor,
  projectPaths,
  readLocalConfig,
  readRepositoryConfig,
  readTextOrNull,
  updateLocalConfig
} from './home.ts'
import { registerOverview } from './overview-worker.ts'
import { buildProjectBlock, prependBlock } from './prompt.ts'
import { isLocalWorkspace, loadRegistry, saveRegistry, type WorkspaceRegistry } from './registry.ts'

/** Hooks get 2 s from Orca; finding a terminal's workspace must leave room to answer. */
const TERMINAL_LOOKUP_BUDGET_MS = 1_200
const REFRESH_DEBOUNCE_MS = 150

type WorkspaceRow = {
  id: string
  kind: 'worktree' | 'folder'
  name: string
  projectId?: string | null
  path: string
  hostId: string | null
}

type ProjectRow = { id: string; name: string; path: string; hostId: string | null }

export type ProjectState = {
  projectId: string
  name: string
  projectRoot: string
  config: ResolvedConfig
  block: string | null
}

type HookEvent = { agent: string | null; terminalId: string; prompt: string; inputKind: string }
type LaunchEvent = { workspaceId: string | null; terminalId?: string }
type Next<E> = ((event: E) => unknown) | undefined

export type WorkerOptions = {
  homeRoot?: string
  /** Tests turn off the file watcher. */
  watchFiles?: boolean
}

export type ProjectsWorker = {
  refresh(): Promise<void>
  projectForWorkspace(workspaceId: string): ProjectState | undefined
  dispose(): void
}

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

export const createWorker = (orca: OrcaWorkerApi, options: WorkerOptions = {}): ProjectsWorker => {
  const homeRoot = options.homeRoot ?? defaultHomeRoot()
  const projects = new Map<string, ProjectState>()
  const terminalWorkspace = new Map<string, string>()
  /** Terminals whose session already got the block: only the first prompt carries it. */
  const injectedTerminals = new Set<string>()
  let registry: WorkspaceRegistry | undefined
  let watcher: FSWatcher | undefined
  let refreshTimer: ReturnType<typeof setTimeout> | undefined
  let refreshing: Promise<void> = Promise.resolve()

  const call = <T>(method: string, params?: unknown, signal?: AbortSignal): Promise<T> =>
    (orca.host.call as (m: string, p?: unknown, o?: { signal?: AbortSignal }) => Promise<T>)(
      method,
      params,
      signal ? { signal } : undefined
    )

  const enableByDefault = async (): Promise<boolean> => {
    try {
      return (await orca.settings.get('enableByDefault')) === true
    } catch {
      return false
    }
  }

  const loadProject = async (row: ProjectRow, byDefault: boolean): Promise<ProjectState> => {
    const projectId = projectIdFor(row)
    const paths = projectPaths(homeRoot, projectId)
    const [repository, local, instructions, memoryIndex] = await Promise.all([
      readRepositoryConfig(row.path),
      readLocalConfig(paths),
      readTextOrNull(paths.instructions),
      readTextOrNull(paths.memoryIndex)
    ])
    const config = resolveConfig({ repository, local, enableByDefault: byDefault })
    const block = config.enabled
      ? buildProjectBlock({
          projectName: row.name,
          goal: config.goal,
          instructions,
          memoryIndex,
          inject: config.inject
        })
      : null
    return { projectId, name: row.name, projectRoot: row.path, config, block }
  }

  const doRefresh = async (): Promise<void> => {
    const [{ workspaces }, { projects: projectRows }, byDefault] = await Promise.all([
      call<{ workspaces: WorkspaceRow[] }>('workspace.list'),
      call<{ projects: ProjectRow[] }>('project.list'),
      enableByDefault()
    ])
    const next = registry ?? (await loadRegistry(homeRoot))
    const localProjects = projectRows.filter((row) => isLocalWorkspace(row))
    const states = await Promise.all(localProjects.map((row) => loadProject(row, byDefault)))
    const byOrcaId = new Map(localProjects.map((row, index) => [row.id, states[index]!]))

    projects.clear()
    for (const state of states) projects.set(state.projectId, state)

    for (const row of workspaces) {
      const state = row.projectId ? byOrcaId.get(row.projectId) : undefined
      if (!state || !isLocalWorkspace(row)) continue
      next.upsert({
        path: row.path,
        projectId: state.projectId,
        workspaceId: row.id,
        projectRoot: state.projectRoot
      })
    }
    registry = next
    await mkdir(homeRoot, { recursive: true })
    await saveRegistry(homeRoot, next)
  }

  const refresh = (): Promise<void> => {
    refreshing = refreshing.then(doRefresh, doRefresh).catch((error: unknown) => {
      orca.log(`refresh failed: ${errorMessage(error)}`)
    })
    return refreshing
  }

  const scheduleRefresh = (): void => {
    clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => void refresh(), REFRESH_DEBOUNCE_MS)
  }

  const projectForWorkspace = (workspaceId: string): ProjectState | undefined => {
    const entry = registry?.byWorkspaceId(workspaceId)
    return entry ? projects.get(entry.projectId) : undefined
  }

  /** Finds the workspace of a terminal Orca did not tell us about at launch. */
  const findTerminalWorkspace = async (terminalId: string): Promise<string | undefined> => {
    const known = terminalWorkspace.get(terminalId)
    if (known) return known
    const candidates = (registry?.entries() ?? []).filter(
      (entry) => projects.get(entry.projectId)?.config.enabled
    )
    if (candidates.length === 0) return undefined
    const signal = AbortSignal.timeout(TERMINAL_LOOKUP_BUDGET_MS)
    const lists = await Promise.allSettled(
      candidates.map((entry) =>
        call<{ terminals: { id: string }[] }>(
          'terminal.list',
          { workspaceId: entry.workspaceId },
          signal
        ).then((result) => ({ entry, terminals: result.terminals }))
      )
    )
    for (const list of lists) {
      if (list.status !== 'fulfilled') continue
      for (const terminal of list.value.terminals) {
        terminalWorkspace.set(terminal.id, list.value.entry.workspaceId)
      }
    }
    return terminalWorkspace.get(terminalId)
  }

  const onPrompt = async (event: HookEvent, next: Next<HookEvent>): Promise<unknown> => {
    const pass = () => (next ? next(event) : undefined)
    if (injectedTerminals.has(event.terminalId)) return pass()
    const workspaceId = await findTerminalWorkspace(event.terminalId)
    const project = workspaceId ? projectForWorkspace(workspaceId) : undefined
    if (!project?.config.enabled || !project.block) return pass()
    injectedTerminals.add(event.terminalId)
    const changed = { ...event, prompt: prependBlock(event.prompt, project.block) }
    return next ? next(changed) : changed
  }

  const onLaunch = (event: LaunchEvent, next: Next<LaunchEvent>): unknown => {
    if (event.terminalId && event.workspaceId) {
      terminalWorkspace.set(event.terminalId, event.workspaceId)
      // A new agent in a reused terminal is a new session.
      injectedTerminals.delete(event.terminalId)
    }
    return next ? next(event) : undefined
  }

  const activeProject = async (): Promise<ProjectState | string> => {
    const context = await call<{ workspaceId?: string } | null>('workspace.readContext')
    if (!context?.workspaceId) return 'Open a workspace of a local project first.'
    let project = projectForWorkspace(context.workspaceId)
    if (!project) {
      await refresh()
      project = projectForWorkspace(context.workspaceId)
    }
    return project ?? 'This workspace is not in a local project, so Projects cannot serve it yet.'
  }

  const setEnabled = async (enabled: boolean): Promise<string> => {
    const project = await activeProject()
    if (typeof project === 'string') return project
    const paths = projectPaths(homeRoot, project.projectId)
    let created = false
    if (enabled) created = (await ensureProjectHome(paths)).created
    await updateLocalConfig(paths, { enabled })
    await refresh()
    const now = projects.get(project.projectId)
    if (now && now.config.enabled !== enabled && now.config.enabledBy === 'repository') {
      return `${project.name}: .orca/projects.json in the repository sets "enabled": ${now.config.enabled}, which wins over your local setting.`
    }
    const where = created ? ` Write the instructions in ${paths.instructions}` : ''
    return enabled
      ? `Projects is on in ${project.name}.${where}`
      : `Projects is off in ${project.name}. Instructions and memory stay on disk.`
  }

  const showInstructions = async (): Promise<string> => {
    const project = await activeProject()
    if (typeof project === 'string') return project
    const paths = projectPaths(homeRoot, project.projectId)
    return `${project.name} instructions: ${paths.instructions}`
  }

  orca.hooks.on('agent.prompt.before' as never, onPrompt as never)
  orca.hooks.on('agent.launch.before' as never, onLaunch as never)
  orca.events.on('workspace.created' as never, (() => scheduleRefresh()) as never)
  orca.events.on('workspace.removed' as never, ((payload: { path: string }) => {
    if (registry?.removeByPath(payload.path)) {
      void saveRegistry(homeRoot, registry).catch((error: unknown) =>
        orca.log(`saving workspaces.json failed: ${errorMessage(error)}`)
      )
    }
  }) as never)
  orca.commands.register('projects.enable', () => setEnabled(true))
  orca.commands.register('projects.disable', () => setEnabled(false))
  orca.commands.register('projects.instructions', () => showInstructions())
  orca.settings?.onDidChange?.(() => scheduleRefresh())
  const overview = registerOverview(orca, { projectForWorkspace, refresh })

  if (options.watchFiles !== false) {
    void mkdir(homeRoot, { recursive: true }).then(() => {
      try {
        watcher = watch(homeRoot, { recursive: true }, (_type, file) => {
          if (file && String(file).endsWith('workspaces.json')) return
          scheduleRefresh()
        })
      } catch (error) {
        orca.log(`watching ${homeRoot} failed: ${errorMessage(error)}`)
      }
    })
  }

  return {
    refresh,
    projectForWorkspace,
    dispose() {
      clearTimeout(refreshTimer)
      watcher?.close()
      overview.dispose()
    }
  }
}

let running: ProjectsWorker | undefined

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  running = createWorker(orca)
  await running.refresh()
}

export function deactivate(): void {
  running?.dispose()
  running = undefined
}
