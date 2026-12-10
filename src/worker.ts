// The plugin's worker: keeps each project's configuration and prompt block in memory, so the
// hooks answer without reading the disk, and keeps `workspaces.json` current for the MCP server.

import { watch, type FSWatcher } from 'node:fs'
import { mkdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { GOAL_MAX_LENGTH, resolveConfig, type AgentChoice, type ResolvedConfig } from './config.ts'
import {
  DEFAULT_COORDINATOR_AGENT,
  buildCoordinatorPrompt,
  COORDINATOR_PROMPT_FILE,
  fitLaunchPrompt,
  readCoordinatorSkill,
  withModelFlags
} from './coordinator.ts'
import {
  defaultHomeRoot,
  ensureProjectHome,
  resolveProjectHomeId,
  projectPaths,
  readLocalConfig,
  readRepositoryConfig,
  readTextOrNull,
  updateLocalConfig,
  writeTextAtomic
} from './home.ts'
import { botSetupSteps, buildBotSoul, projectRootInSoul, suggestedBotName, updateBotHomeSoul, writeBotSoul } from './bot.ts'
import { archiveBundle, describeImport, findBundles, importBundle, INBOX_FOLDER, isAlreadyImported, type Bundle } from './import.ts'
import { installServer } from './install.ts'
import { createHostNames } from './remote.ts'
import { cliRunner, findOrcaCli, launchAgent, listInstalledAgents, type InstalledAgent, type RunCli } from './orca-cli.ts'
import { rewriteLaunchPrompt } from './launch-prompt.ts'
import { registerOverview } from './overview-worker.ts'
import { BLOCK_OPEN, buildProjectBlock, prependBlock } from './prompt.ts'
import type { BotSetup, NoteSummary, PanelState, ProjectBotView, ProjectView } from './protocol.ts'
import {
  isBotHome,
  isLocalWorkspace,
  loadAliases,
  loadRegistry,
  saveRegistry,
  type WorkspaceRegistry
} from './registry.ts'
// @ts-ignore -- plain JavaScript shared with the MCP server
import { deleteNote, listNotes, readNote } from '../mcp/memory.mjs'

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
  instructionsLength: number
}

type HookEvent = { agent: string | null; terminalId: string; prompt: string; inputKind: string }
type LaunchEvent = {
  agent: string
  workspaceId: string | null
  terminalId?: string
  command: string
  env: Record<string, string>
}
type Next<E> = ((event: E) => unknown) | undefined

export type WorkerOptions = {
  homeRoot?: string
  /** Tests turn off the file watcher and the server install. */
  watchFiles?: boolean
  installServer?: boolean
  /**
   * Runs Orca's CLI; null when there is none. Defaults to the CLI found next to the app. Tests
   * pass a fake or null.
   */
  orcaCli?: RunCli | null
}

export type ProjectsWorker = {
  refresh(): Promise<void>
  projectForWorkspace(workspaceId: string): ProjectState | undefined
  lookUpProject(workspaceId: string): Promise<ProjectState | undefined>
  /** The project home folder, for other parts of the plugin. */
  homeRoot: string
  dispose(): void
}

/**
 * Files whose changes need no refresh: workspaces.json is the worker's own output, and every
 * atomic write first makes a `.tmp` file beside its target. Reacting to either made a refresh
 * write the registry, which woke the watcher, which refreshed again, several times a second.
 */
export const ignoredByWatcher = (file: string): boolean => {
  const name = file.replace(/\\/g, '/').split('/').pop() ?? file
  return name.startsWith('workspaces.json') || name.endsWith('.tmp')
}

export { isBotHome }

const normalizePath = (path: string): string => path.replace(/[\\/]+/g, '/').replace(/\/+$/, '')

/**
 * The project a bot home's SOUL.md names: the repository in its `project_context` call, as the
 * plugin wrote it, or else the one project whose repository path it mentions (a bot may reword
 * its SOUL.md).
 */
const botProject = async (
  folder: string,
  byRoot: ReadonlyMap<string, ProjectState>
): Promise<ProjectState | undefined> => {
  const soul = await readTextOrNull(join(folder, 'SOUL.md')).catch(() => null)
  if (!soul) return undefined
  const named = projectRootInSoul(soul)
  if (named) return byRoot.get(normalizePath(named))
  const mentioned = [...byRoot].filter(([root]) => new RegExp(`${escapeRegExp(root)}(?![\\w.-])`).test(soul))
  return mentioned.length === 1 ? mentioned[0]![1] : undefined
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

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
  /**
   * Workspaces a lookup already refreshed for without finding a project. A refresh tells the
   * panel to load again, so refreshing on every miss would loop; a change on disk or a new
   * workspace clears this.
   */
  const missedWorkspaces = new Set<string>()
  /** Folders outside every project already logged once, to tell where a bot's home shows up. */
  const loggedOutside = new Set<string>()
  let lastSignature: string | undefined
  /** The Orca bot found for each project: a bot home folder mapped to it. */
  const projectBots = new Map<string, ProjectBotView>()
  /** Set by a change on disk or in settings, so the next refresh tells the panel even if the
   *  registry stayed the same. */
  let notifyPanel = false
  /** A coordinator launch this worker asked for, so its launch hook adds the model flags. */
  let pendingCoordinator: { workspaceId: string; agent: string; config: ResolvedConfig } | undefined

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
    const projectId = await resolveProjectHomeId(homeRoot, row)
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
    return {
      projectId,
      name: row.name,
      projectRoot: row.path,
      config,
      block,
      instructionsLength: instructions?.length ?? 0
    }
  }

  const doRefresh = async (): Promise<void> => {
    const [{ workspaces }, { projects: projectRows }, byDefault] = await Promise.all([
      call<{ workspaces: WorkspaceRow[] }>('workspace.list'),
      call<{ projects: ProjectRow[] }>('project.list'),
      enableByDefault()
    ])
    const next = registry ?? (await loadRegistry(homeRoot))
    const aliases = await loadAliases(homeRoot)
    const localProjects = projectRows.filter((row) => isLocalWorkspace(row))
    const states = await Promise.all(localProjects.map((row) => loadProject(row, byDefault)))
    const byOrcaId = new Map(localProjects.map((row, index) => [row.id, states[index]!]))

    projects.clear()
    for (const state of states) projects.set(state.projectId, state)

    const byRoot = new Map(states.map((state) => [normalizePath(state.projectRoot), state]))
    projectBots.clear()
    for (const row of workspaces) {
      if (!isLocalWorkspace(row)) continue
      // A folder outside the project's worktrees that belongs to it: the home of the project's
      // bot, named by the SOUL.md it was set up from or learned by the MCP server.
      const state =
        (row.projectId ? byOrcaId.get(row.projectId) : undefined) ??
        projects.get(aliases.projectFor(row.path) ?? '') ??
        (row.kind === 'folder' && !row.projectId ? await botProject(row.path, byRoot) : undefined)
      if (!state) continue
      if (row.kind === 'folder' && !row.projectId && isBotHome(row.path)) {
        projectBots.set(state.projectId, { workspaceId: row.id, name: row.name, path: row.path })
      }
      next.upsert({
        path: row.path,
        projectId: state.projectId,
        workspaceId: row.id,
        projectRoot: state.projectRoot,
        projectName: state.name,
        enabled: state.config.enabled,
        goal: state.config.goal
      })
    }
    for (const row of workspaces) {
      if (!row.projectId && isLocalWorkspace(row) && !next.byWorkspaceId(row.id) && !loggedOutside.has(row.id)) {
        loggedOutside.add(row.id)
        orca.log(`workspace outside projects: ${row.id} (${row.kind}) ${row.path}`)
      }
    }
    registry = next
    // Write and notify only on a change: the panel reloads on every notice, and the panel's
    // lookups must not turn into a steady stream of refreshes.
    // A change on disk (a memory note, the instructions) always tells the panel.
    const signature = JSON.stringify([next.toJSON(), states])
    const forced = notifyPanel
    notifyPanel = false
    if (signature !== lastSignature) {
      lastSignature = signature
      await mkdir(homeRoot, { recursive: true })
      await saveRegistry(homeRoot, next)
    } else if (!forced) {
      return
    }
    postChanged()
  }

  const postChanged = (): void => {
    try {
      orca.panels?.post?.('project.changed' as never, { at: Date.now() } as never)
    } catch {
      // No panel open.
    }
  }

  const refresh = (): Promise<void> => {
    refreshing = refreshing.then(doRefresh, doRefresh).catch((error: unknown) => {
      orca.log(`refresh failed: ${errorMessage(error)}`)
    })
    return refreshing
  }

  const scheduleRefresh = (): void => {
    missedWorkspaces.clear()
    notifyPanel = true
    clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => void refresh(), REFRESH_DEBOUNCE_MS)
  }

  /**
   * Hooks name a workspace as `<repoId>::<path>` (Orca's worktree id), while `workspace.list`,
   * `workspace.readContext` and workspaces.json use another id. Accept either; the path wins.
   */
  const resolveWorkspaceId = (raw: string | null | undefined): string | undefined => {
    if (!raw || !registry) return undefined
    if (registry.byWorkspaceId(raw)) return raw
    const separator = raw.indexOf('::')
    if (separator < 0) return undefined
    const path = raw.slice(separator + 2).replace(/^~(?=$|[\\/])/, homedir())
    return registry.byPath(path)?.workspaceId
  }

  const projectForWorkspace = (workspaceId: string): ProjectState | undefined => {
    const resolved = resolveWorkspaceId(workspaceId)
    const entry = resolved ? registry?.byWorkspaceId(resolved) : undefined
    return entry ? projects.get(entry.projectId) : undefined
  }

  /** The project of a workspace, refreshing once for one we have not seen yet. */
  const lookUpProject = async (workspaceId: string): Promise<ProjectState | undefined> => {
    const known = projectForWorkspace(workspaceId)
    if (known || missedWorkspaces.has(workspaceId)) return known
    missedWorkspaces.add(workspaceId)
    await refresh()
    const found = projectForWorkspace(workspaceId)
    if (found) missedWorkspaces.delete(workspaceId)
    else orca.log(`no project for the focused workspace ${workspaceId}`)
    return found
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
    const prompt = prependBlock(event.prompt, project.block)
    if (prompt === event.prompt) return pass()
    orca.log(`added the ${project.name} context to a prompt (${event.inputKind})`)
    const changed = { ...event, prompt }
    return next ? next(changed) : changed
  }

  const onLaunch = (event: LaunchEvent, next: Next<LaunchEvent>): unknown => {
    const workspaceId = resolveWorkspaceId(event.workspaceId)
    if (event.terminalId) {
      // A new agent in a reused terminal is a new session.
      injectedTerminals.delete(event.terminalId)
      // Only ids we can resolve are remembered; an unknown one would hide the terminal.list lookup.
      if (workspaceId) terminalWorkspace.set(event.terminalId, workspaceId)
    }
    let command = event.command

    const pending = pendingCoordinator
    if (pending && pending.workspaceId === workspaceId && pending.agent === event.agent) {
      pendingCoordinator = undefined
      command = withModelFlags(command, event.agent, pending.config.coordinator)
    }

    const project = workspaceId ? projectForWorkspace(workspaceId) : undefined
    if (project?.config.enabled && project.block) {
      let carriesBlock = false
      const withBlock = rewriteLaunchPrompt(command, (prompt) => {
        // A prompt that starts with the block already has it (the coordinator's own prompt);
        // one that only mentions the tag does not.
        carriesBlock = true
        return prompt.startsWith(BLOCK_OPEN) ? prompt : `${project.block}\n\n${prompt}`
      })
      if (withBlock !== command) {
        orca.log(`added the ${project.name} context to the ${event.agent} launch prompt`)
        command = withBlock
      }
      // The launch prompt carries the block: later prompts in this terminal pass unchanged.
      if (event.terminalId && carriesBlock) injectedTerminals.add(event.terminalId)
    }

    if (command === event.command) return next ? next(event) : undefined
    const changed = { ...event, command }
    return next ? next(changed) : changed
  }

  const activeWorkspace = async (): Promise<
    { workspaceId: string; project: ProjectState } | string
  > => {
    const context = await call<{ workspaceId?: string } | null>('workspace.readContext')
    if (!context?.workspaceId) return 'Open a workspace of a local project first.'
    const project = await lookUpProject(context.workspaceId)
    return project
      ? { workspaceId: context.workspaceId, project }
      : 'This workspace is not in a local project, so Projects cannot serve it yet.'
  }

  const activeProject = async (): Promise<ProjectState | string> => {
    const active = await activeWorkspace()
    return typeof active === 'string' ? active : active.project
  }

  const setEnabled = async (enabled: boolean): Promise<string> => {
    const project = await activeProject()
    if (typeof project === 'string') return project
    const paths = projectPaths(homeRoot, project.projectId)
    let created = false
    if (enabled) {
      created = (await ensureProjectHome(paths)).created
      await mkdir(join(homeRoot, INBOX_FOLDER), { recursive: true })
    }
    await updateLocalConfig(paths, { enabled })
    // Turning on picks up a bundle waiting in the inbox, so a moved project arrives whole.
    const imported = enabled ? await importPending(project) : null
    await refresh()
    if (imported) return `Projects is on in ${project.name}. ${imported}`
    const now = projects.get(project.projectId)
    if (now && now.config.enabled !== enabled && now.config.enabledBy === 'repository') {
      return `${project.name}: .orca/projects.json in the repository sets "enabled": ${now.config.enabled}, which wins over your local setting.`
    }
    const where = created ? ` Write the instructions in ${paths.instructions}` : ''
    return enabled
      ? `Projects is on in ${project.name}.${where}`
      : `Projects is off in ${project.name}. Instructions and memory stay on disk.`
  }

  /**
   * Turning on imports a bundle only when exactly one in the inbox names this project;
   * with several, the person picks one in the panel.
   */
  const importPending = async (project: ProjectState): Promise<string | null> => {
    const matching = (await findBundles(homeRoot, project)).filter((bundle) => bundle.matches)
    if (matching.length !== 1) return null
    return importChosen(project, matching[0]!)
  }

  const importChosen = async (project: ProjectState, bundle: Bundle): Promise<string> => {
    const result = await importBundle(bundle, projectPaths(homeRoot, project.projectId), homeRoot)
    orca.log(`imported bundle ${bundle.id} into ${project.name}`)
    return describeImport(project.name, result)
  }

  const runImport = async (id: string): Promise<string> => {
    const project = await activeProject()
    if (typeof project === 'string') return project
    const bundle = (await findBundles(homeRoot, project)).find((item) => item.id === id)
    if (!bundle) return `“${id}” is no longer in the inbox.`
    const message = await importChosen(project, bundle)
    await refresh()
    return message
  }

  /**
   * Bundles to offer in the panel. One that names this project and whose instructions and notes
   * are already in its home was imported another way: it goes to inbox/imported/ instead.
   */
  const pendingBundles = async (project: ProjectState, paths: ReturnType<typeof projectPaths>): Promise<Bundle[]> => {
    const bundles = await findBundles(homeRoot, project).catch((): Bundle[] => [])
    const offered: Bundle[] = []
    for (const bundle of bundles) {
      if (bundle.matches && (await isAlreadyImported(bundle, paths))) {
        await archiveBundle(bundle, homeRoot).catch((error: unknown) =>
          orca.log(`moving ${bundle.id} to inbox/imported failed: ${errorMessage(error)}`)
        )
        continue
      }
      offered.push(bundle)
    }
    return offered
  }

  const dismissImport = async (id: string): Promise<string> => {
    const project = await activeProject()
    if (typeof project === 'string') return project
    const bundle = (await findBundles(homeRoot, project)).find((item) => item.id === id)
    if (!bundle) return `“${id}” is no longer in the inbox.`
    await archiveBundle(bundle, homeRoot)
    return `Moved ${bundle.name} to inbox/imported. Nothing was imported.`
  }

  const showInstructions = async (): Promise<string> => {
    const project = await activeProject()
    if (typeof project === 'string') return project
    const paths = projectPaths(homeRoot, project.projectId)
    return `${project.name} instructions: ${paths.instructions}`
  }

  const panelState = async (): Promise<PanelState> => {
    const project = await activeProject()
    if (typeof project === 'string') return { project: null, reason: project }
    const paths = projectPaths(homeRoot, project.projectId)
    const bundles = await pendingBundles(project, paths)
    const notes: NoteSummary[] = (await listNotes(paths.memoryDir)).map(
      (note: NoteSummary) => ({
        name: note.name,
        title: note.title,
        description: note.description,
        updated: note.updated
      })
    )
    const view: ProjectView = {
      projectId: project.projectId,
      name: project.name,
      enabled: project.config.enabled,
      enabledBy: project.config.enabledBy,
      goal: project.config.goal,
      homePath: paths.dir,
      instructionsPath: paths.instructions,
      instructionsLength: project.instructionsLength,
      coordinatorAgent: project.config.coordinator.agent ?? DEFAULT_COORDINATOR_AGENT,
      bot: projectBots.get(project.projectId) ?? null,
      notes,
      imports: bundles.map((bundle) => ({
        id: bundle.id,
        kind: bundle.kind,
        matches: bundle.matches,
        name: bundle.name,
        notes: bundle.notes,
        files: bundle.files,
        instructions: bundle.hasInstructions,
        config: bundle.hasConfig
      })),
      inboxPath: join(homeRoot, INBOX_FOLDER)
    }
    return { project: view }
  }

  const setGoal = async (goal: string): Promise<string> => {
    const project = await activeProject()
    if (typeof project === 'string') return project
    await updateLocalConfig(projectPaths(homeRoot, project.projectId), {
      goal: goal.trim().slice(0, GOAL_MAX_LENGTH)
    })
    await refresh()
    return 'Goal saved.'
  }

  const memoryDirOfActive = async (): Promise<string> => {
    const project = await activeProject()
    if (typeof project === 'string') throw Object.assign(new Error(project), { code: 'no_project' })
    return projectPaths(homeRoot, project.projectId).memoryDir
  }

  /** Starts the coordinator agent in the focused workspace with the project context. */
  let cliLookup: Promise<RunCli | null> | undefined
  const orcaCli = (): Promise<RunCli | null> => {
    if (options.orcaCli !== undefined) return Promise.resolve(options.orcaCli)
    cliLookup ??= findOrcaCli().then((path) => {
      if (!path) orca.log("Orca's CLI was not found; the coordinator starts in a terminal")
      return path ? cliRunner(path) : null
    })
    return cliLookup
  }

  /** The agents the panel offers for the coordinator, and the one picked by default. */
  const coordinatorAgents = async (): Promise<{ agents: InstalledAgent[]; selected: string }> => {
    const project = await activeProject()
    const configured = typeof project === 'string' ? undefined : (project.config.coordinator.agent ?? undefined)
    const run = await orcaCli()
    let agents: InstalledAgent[] = []
    if (run) {
      try {
        agents = await listInstalledAgents(run)
      } catch (error) {
        orca.log(`listing the installed agents failed: ${errorMessage(error)}`)
      }
    }
    const selected =
      (configured && agents.some((agent) => agent.id === configured) && configured) ||
      agents.find((agent) => agent.default)?.id ||
      configured ||
      DEFAULT_COORDINATOR_AGENT
    if (!agents.some((agent) => agent.id === selected)) agents.unshift({ id: selected, name: selected, default: false })
    return { agents, selected }
  }

  const startCoordinator = async (task?: string, chosenAgent?: string): Promise<string> => {
    const active = await activeWorkspace()
    if (typeof active === 'string') return active
    const { project, workspaceId } = active
    if (!project.config.enabled) return `Turn Projects on in ${project.name} first.`
    const configured = project.config.coordinator.agent ?? DEFAULT_COORDINATOR_AGENT
    const agent = chosenAgent?.trim() || configured
    // Model ids belong to one provider: project.json's model goes only with its own agent.
    const choice: AgentChoice = agent === configured ? project.config.coordinator : {}
    const base = buildCoordinatorPrompt({ skill: await readCoordinatorSkill(), config: project.config, task })
    const writePrompt = async (text: string): Promise<string> => {
      const path = join(projectPaths(homeRoot, project.projectId).dir, COORDINATOR_PROMPT_FILE)
      await writeTextAtomic(path, text)
      return path
    }

    // Orca's CLI opens the agent as a chat when the person's Chat | CLI setting says so; the
    // host API's agent.launch only opens terminals.
    const run = await orcaCli()
    const workspacePath = registry?.byWorkspaceId(resolveWorkspaceId(workspaceId) ?? workspaceId)?.path
    if (run && workspacePath) {
      try {
        // A chat may not pass the launch hook, so this prompt carries the project block itself.
        const prompt = await fitLaunchPrompt(project.block ? `${project.block}\n\n${base}` : base, writePrompt)
        const { surface } = await launchAgent(run, {
          agent,
          workspacePath,
          prompt,
          model: choice.model,
          effort: choice.effort
        })
        return `Started the ${agent} coordinator for ${project.name}${surface === 'chat' ? ' as a chat' : surface === 'terminal' ? ' in a terminal' : ''}.`
      } catch (error) {
        orca.log(`orca agent launch failed, starting the coordinator in a terminal: ${errorMessage(error)}`)
      }
    }

    const prompt = await fitLaunchPrompt(base, writePrompt)
    pendingCoordinator = { workspaceId, agent, config: { ...project.config, coordinator: { ...choice, agent } } }
    try {
      await call('agent.launch', { workspaceId, agent, prompt })
    } finally {
      // The launch hook has run by now, or never will.
      pendingCoordinator = undefined
    }
    return `Started the ${agent} coordinator for ${project.name}.`
  }

  /** Writes the project bot's SOUL.md and returns what the person does next in Orca. */
  const prepareBot = async (): Promise<BotSetup | string> => {
    const project = await activeProject()
    if (typeof project === 'string') return project
    if (!project.config.enabled) return `Turn Projects on in ${project.name} first.`
    const paths = projectPaths(homeRoot, project.projectId)
    const soul = buildBotSoul({
      projectName: project.name,
      goal: project.config.goal,
      projectRoot: project.projectRoot,
      homeRoot,
      config: project.config,
      coordinatorAgent: project.config.coordinator.agent ?? DEFAULT_COORDINATOR_AGENT
    })
    const soulPath = await writeBotSoul(paths, soul)
    const botName = suggestedBotName(project.name)
    orca.log(`wrote the ${project.name} bot's SOUL.md`)
    const linked = projectBots.get(project.projectId)
    if (linked) {
      const changed = await updateBotHomeSoul(linked.path, soul)
      return {
        message: changed
          ? `Updated ${linked.name}'s SOUL.md (the old one is SOUL.md.bak). It takes effect in the bot's next chat.`
          : `${linked.name}'s SOUL.md is already current.`,
        botName: linked.name,
        soulPath: join(linked.path, 'SOUL.md'),
        steps: []
      }
    }
    return {
      message: `Wrote the bot's starting point for ${project.name}: ${soulPath}`,
      botName,
      soulPath,
      steps: botSetupSteps({ botName, soulPath, projectName: project.name })
    }
  }

  orca.panels?.handle?.('project.state' as never, (() => panelState()) as never)
  orca.panels?.handle?.('project.setEnabled' as never, (async ({ enabled }: { enabled: boolean }) => ({
    message: await setEnabled(enabled)
  })) as never)
  orca.panels?.handle?.('project.setGoal' as never, (async ({ goal }: { goal: string }) => ({
    message: await setGoal(String(goal ?? ''))
  })) as never)
  orca.panels?.handle?.('memory.read' as never, (async ({ name }: { name: string }) =>
    readNote(await memoryDirOfActive(), name)) as never)
  orca.panels?.handle?.('memory.delete' as never, (async ({ name }: { name: string }) => {
    const deleted = await deleteNote(await memoryDirOfActive(), name)
    await refresh()
    return { message: `Deleted ${deleted.name}.` }
  }) as never)
  orca.panels?.handle?.('coordinator.start' as never, (async ({ task, agent }: { task?: string; agent?: string }) => ({
    message: await startCoordinator(task, agent)
  })) as never)
  orca.panels?.handle?.('coordinator.agents' as never, (() => coordinatorAgents()) as never)

  orca.panels?.handle?.('bot.prepare' as never, (async () => {
    const result = await prepareBot()
    if (typeof result === 'string') throw new Error(result)
    return result
  }) as never)

  orca.panels?.handle?.('bot.open' as never, (async ({ workspaceId }: { workspaceId: string }) => {
    await call('workspace.open', { workspaceId })
    return { message: 'Opened the project bot.' }
  }) as never)

  // Opens INSTRUCTIONS.md in Orca's editor. The file lives in the plugin's home, not in a workspace,
  // so Orca may refuse the path; the panel then shows where the file is instead.
  orca.panels?.handle?.('instructions.open' as never, (async () => {
    const active = await activeWorkspace()
    if (typeof active === 'string') throw new Error(active)
    const path = projectPaths(homeRoot, active.project.projectId).instructions
    try {
      await call('editor.open', { workspaceId: active.workspaceId, path })
    } catch (error) {
      throw new Error(`Orca would not open it (${errorMessage(error)}). The file is ${path}`)
    }
    return { message: 'Opened INSTRUCTIONS.md in the editor.' }
  }) as never)

  // The panel's own view and editor for INSTRUCTIONS.md. mtimeMs is the edit's base: a save
  // against a newer file is a conflict unless forced.
  const instructionsMtime = (path: string): Promise<number> => stat(path).then((info) => info.mtimeMs, () => 0)
  orca.panels?.handle?.('instructions.read' as never, (async () => {
    const project = await activeProject()
    if (typeof project === 'string') throw new Error(project)
    const path = projectPaths(homeRoot, project.projectId).instructions
    // The mtime first: a write in between then looks like a conflict, never a silent overwrite.
    const mtimeMs = await instructionsMtime(path)
    return { projectId: project.projectId, content: (await readTextOrNull(path)) ?? '', mtimeMs }
  }) as never)
  // Saves to one file run one after the other, so the second one checks the mtime the first one wrote.
  const saveQueue = new Map<string, Promise<unknown>>()
  orca.panels?.handle?.('instructions.save' as never, (async (input: { projectId: string; content: string; baseMtimeMs: number; force?: boolean }) => {
    const project = await activeProject()
    if (typeof project === 'string') throw new Error(project)
    if (input?.projectId !== project.projectId) throw new Error('The focused project changed; reopen the editor.')
    if (!project.config.enabled) throw new Error(`Turn Projects on in ${project.name} first.`)
    if (typeof input.content !== 'string') throw new Error('Nothing to save.')
    const path = projectPaths(homeRoot, project.projectId).instructions
    const save = async (): Promise<{ saved: false; conflict: true; mtimeMs: number } | { saved: true; mtimeMs: number }> => {
      const current = await instructionsMtime(path)
      if (!input.force && current !== input.baseMtimeMs) return { saved: false, conflict: true, mtimeMs: current }
      await mkdir(dirname(path), { recursive: true })
      await writeTextAtomic(path, input.content)
      return { saved: true, mtimeMs: await instructionsMtime(path) }
    }
    const queued = (saveQueue.get(path) ?? Promise.resolve()).then(save, save)
    saveQueue.set(path, queued.catch(() => undefined))
    const result = await queued
    if (!result.saved) return result
    await refresh()
    return { ...result, message: 'Saved INSTRUCTIONS.md.' }
  }) as never)

  orca.panels?.handle?.('project.import' as never, (async ({ id }: { id: string }) => ({
    message: await runImport(String(id ?? ''))
  })) as never)

  orca.panels?.handle?.('project.dismissImport' as never, (async ({ id }: { id: string }) => ({
    message: await dismissImport(String(id ?? ''))
  })) as never)

  const hostName = createHostNames(async () => (await orcaCli()) ?? undefined)
  const overview = registerOverview(orca, { projectForWorkspace, lookUpProject, hostName }, { homeRoot })
  orca.hooks.on('agent.prompt.before' as never, onPrompt as never)
  orca.hooks.on('agent.launch.before' as never, onLaunch as never)
  orca.events.on('workspace.created' as never, (() => {
    scheduleRefresh()
    overview.resync()
  }) as never)
  orca.events.on('workspace.removed' as never, ((payload: { path: string }) => {
    overview.resync()
    if (registry?.removeByPath(payload.path)) {
      void saveRegistry(homeRoot, registry).catch((error: unknown) =>
        orca.log(`saving workspaces.json failed: ${errorMessage(error)}`)
      )
    }
  }) as never)
  orca.commands.register('projects.enable', () => setEnabled(true))
  orca.commands.register('projects.disable', () => setEnabled(false))
  orca.commands.register('projects.instructions', () => showInstructions())
  orca.commands.register('projects.coordinator', () => startCoordinator())
  orca.commands.register('projects.bot', async () => {
    const result = await prepareBot()
    return typeof result === 'string' ? result : `${result.message}\n${result.steps.map((step, i) => `${i + 1}. ${step}`).join('\n')}`
  })
  orca.settings?.onDidChange?.(() => scheduleRefresh())

  if (options.installServer !== false) {
    void installServer(homeRoot).catch((error: unknown) =>
      orca.log(`installing the MCP server failed: ${errorMessage(error)}`)
    )
  }

  if (options.watchFiles !== false) {
    void mkdir(homeRoot, { recursive: true }).then(() => {
      try {
        watcher = watch(homeRoot, { recursive: true }, (_type, file) => {
          if (file && ignoredByWatcher(String(file))) return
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
    lookUpProject,
    homeRoot,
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
