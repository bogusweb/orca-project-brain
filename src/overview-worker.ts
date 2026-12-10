// The worker's side of the Overview: answers the panel with the focused project's workspaces
// grouped by state, and posts a new snapshot whenever an agent changes state, so a workspace moves
// between groups without the panel asking again.

import { mkdir, rename } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { createPullRequestSource, type BranchPullRequests, type PullRequestSource } from './github.ts'
import {
  classify,
  groupThreads,
  recordHistory,
  type HistoryEntry,
  type PullRequestInfo,
  repoFromUrl,
  type AgentInfo,
  type AgentState,
  type OverviewSnapshot,
  type ThreadInput,
  type WorkspaceStatusState
} from './overview.ts'
import { projectPaths, readTextOrNull, writeTextAtomic } from './home.ts'
import { isBotHome, isLocalWorkspace } from './registry.ts'
import { remoteHostOf, remoteReason, SERVER_STEPS } from './remote.ts'
import type { ProjectState } from './worker.ts'

const POST_DEBOUNCE_MS = 250
/** A new or removed workspace is listed again after this, so a burst of them is one listing. */
const RESYNC_DEBOUNCE_MS = 500

type WorkspaceRow = {
  id: string
  name: string
  /** Orca's name for the workspace's project. */
  project?: string | null
  projectId?: string | null
  path: string
  branch: string | null
  hostId: string | null
  status?: {
    state: WorkspaceStatusState
    unread: boolean
    terminalCount: number
    lastActivityAt: number | null
  }
}

type AgentRow = {
  terminalId: string | null
  title: string | null
  agent: string | null
  state: AgentState
  stateStartedAt: number
}

export type AgentStatusEvent = {
  workspaceId: string | null
  workspaceListId?: string
  paneKey: string
  terminalId?: string
  title?: string
  state: AgentState
  receivedAt: number
}

export type OverviewDeps = {
  projectForWorkspace(workspaceId: string): ProjectState | undefined
  /** As projectForWorkspace, refreshing once for a workspace not seen yet. */
  lookUpProject(workspaceId: string): Promise<ProjectState | undefined>
  /** The name the person gave an Orca host (`ssh:…`, `runtime:…`); null when unknown. */
  hostName?(hostId: string): Promise<string | null>
}

export type OverviewOptions = {
  /** Where project homes live; finished threads are kept in `history.json` there. Without it, not kept. */
  homeRoot?: string
  pullRequests?: PullRequestSource
  now?: () => number
}

export type OverviewService = {
  snapshot(options?: { fresh?: boolean }): Promise<OverviewSnapshot>
  onAgentStatus(event: AgentStatusEvent): void
  /** Lists the workspaces again and posts, for a thread that started or ended since the last listing. */
  resync(): void
  dispose(): void
}

/** What the last snapshot was built from, kept so agent events can rebuild it without the host. */
type Shown = {
  projectName: string
  projectRoot: string
  rows: WorkspaceRow[]
  prs: BranchPullRequests
  history: HistoryEntry[]
}

const firstRepo = (byBranch: BranchPullRequestMap | undefined): string | null => {
  for (const pr of byBranch?.values() ?? []) {
    const repo = repoFromUrl(pr.url)
    if (repo) return repo
  }
  return null
}

type BranchPullRequestMap = Extract<BranchPullRequests, { kind: 'ok' }>['byBranch']

const samePath = (a: string, b: string): boolean =>
  a.replace(/[\\/]+/g, '/').replace(/\/+$/, '') === b.replace(/[\\/]+/g, '/').replace(/\/+$/, '')

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

export const registerOverview = (
  orca: OrcaWorkerApi,
  deps: OverviewDeps,
  options: OverviewOptions = {}
): OverviewService => {
  const pullRequests = options.pullRequests ?? createPullRequestSource()
  const now = options.now ?? Date.now
  /** Agents per workspace id, keyed by terminal id (or pane key when Orca names no terminal). */
  const agents = new Map<string, Map<string, AgentInfo>>()
  /** Workspaces whose agents were read from a listing; one whose listing failed is only partly known. */
  const listed = new Set<string>()
  let shown: Shown | undefined
  let postTimer: ReturnType<typeof setTimeout> | undefined
  let resyncTimer: ReturnType<typeof setTimeout> | undefined

  const call = <T>(method: string, params?: unknown): Promise<T> =>
    (orca.host.call as (m: string, p?: unknown) => Promise<T>)(method, params)

  const listWorkspaces = async (): Promise<WorkspaceRow[]> => {
    try {
      return (await call<{ workspaces: WorkspaceRow[] }>('workspace.list', { includeStatus: true }))
        .workspaces
    } catch (error) {
      // An Orca before host API 1.7 refuses `includeStatus`; agents.list still has the states.
      if ((error as { code?: string }).code !== 'invalid_params') throw error
      return (await call<{ workspaces: WorkspaceRow[] }>('workspace.list')).workspaces
    }
  }

  const loadAgents = async (rows: readonly WorkspaceRow[]): Promise<void> => {
    const wanted = rows.filter((row) => row.status?.terminalCount !== 0)
    const lists = await Promise.allSettled(
      wanted.map((row) =>
        call<{ agents: AgentRow[] }>('agents.list', { workspaceId: row.id }).then((result) => ({
          row,
          agents: result.agents
        }))
      )
    )
    for (const row of rows) {
      agents.delete(row.id)
      // No terminals means no agents to miss; otherwise the listing must have succeeded.
      if (row.status?.terminalCount === 0) listed.add(row.id)
      else listed.delete(row.id)
    }
    for (const list of lists) {
      if (list.status !== 'fulfilled') continue
      const byKey = new Map<string, AgentInfo>()
      list.value.agents.forEach((agent, index) => {
        const key = agent.terminalId ?? `agent-${index}`
        byKey.set(key, {
          key,
          title: agent.title,
          agent: agent.agent,
          state: agent.state,
          since: agent.stateStartedAt ?? null
        })
      })
      agents.set(list.value.row.id, byKey)
      listed.add(list.value.row.id)
    }
  }

  const compose = (view: Shown): OverviewSnapshot => {
    const byBranch = view.prs.kind === 'ok' ? view.prs.byBranch : undefined
    const inputs: ThreadInput[] = view.rows.map((row) => ({
      workspaceId: row.id,
      name: row.name,
      branch: row.branch,
      status: row.status
        ? { state: row.status.state, lastActivityAt: row.status.lastActivityAt }
        : null,
      agents: [...(agents.get(row.id)?.values() ?? [])],
      pr: (row.branch && byBranch?.get(row.branch)) || null
    }))
    const listed = new Set(view.rows.map((row) => row.id))
    return {
      kind: 'project',
      projectName: view.projectName,
      groups: groupThreads(inputs),
      history: view.history.filter((entry) => !listed.has(entry.workspaceId)),
      repo: firstRepo(byBranch),
      prStatus:
        view.prs.kind === 'ok' ? { kind: 'ok' } : { kind: 'unavailable', reason: view.prs.reason },
      updatedAt: now()
    }
  }

  /**
   * The project's threads: workspaces registered to it, plus the rest of the repo's Orca project.
   * The focused workspace may be the project bot's own folder, which sits outside the repo's Orca
   * project, so the Orca project comes from the repo's workspaces rather than the focused one.
   * Bot folders are shown in the Project bot section, not as threads.
   */
  const projectRows = (
    all: readonly WorkspaceRow[],
    workspaceId: string,
    project: ProjectState
  ): WorkspaceRow[] => {
    const local = all.filter((row) => isLocalWorkspace(row) && !isBotHome(row.path))
    const registered = (row: WorkspaceRow): boolean =>
      deps.projectForWorkspace(row.id)?.projectId === project.projectId
    const repoRow =
      local.find((row) => row.id === workspaceId && row.projectId) ??
      local.find((row) => samePath(row.path, project.projectRoot) && row.projectId) ??
      local.find((row) => registered(row) && row.projectId)
    const orcaProjectId = repoRow?.projectId
    const rows = local.filter(
      (row) => registered(row) || (orcaProjectId ? row.projectId === orcaProjectId : false)
    )
    if (rows.length > 0) return rows
    return local.filter((row) => row.id === workspaceId)
  }

  /** A removed workspace whose pull request had not merged yet; looked at again until it does. */
  type Pending = { workspaceId: string; name: string; branch: string; removedAt: number }
  type Store = { history: HistoryEntry[]; pending: Pending[] }
  const stores = new Map<string, Store>()
  const lookedUp = new Map<string, number>()
  let writes: Promise<unknown> = Promise.resolve()

  const historyFile = (project: ProjectState): string | null =>
    options.homeRoot ? join(projectPaths(options.homeRoot, project.projectId).dir, 'history.json') : null

  /** A broken file is moved to `history.json.bad`, never overwritten. */
  const loadStore = async (project: ProjectState): Promise<Store> => {
    const file = historyFile(project)
    const text = file ? await readTextOrNull(file).catch(() => null) : null
    if (!file || text === null) return { history: [], pending: [] }
    try {
      const parsed = JSON.parse(text) as Partial<Store> | HistoryEntry[]
      const store = Array.isArray(parsed) ? { history: parsed, pending: [] } : parsed
      if (!Array.isArray(store.history) || (store.pending && !Array.isArray(store.pending))) throw new Error('bad shape')
      return { history: store.history, pending: store.pending ?? [] }
    } catch {
      await rename(file, `${file}.bad`).catch(() => undefined)
      orca.log(`${file} was unreadable; kept as history.json.bad`)
      return { history: [], pending: [] }
    }
  }

  const PENDING_LIMIT = 30
  const PENDING_MAX_AGE_MS = 30 * 24 * 3_600_000
  const LOOKUP_EVERY_MS = 60_000

  /**
   * Keeps resolved threads in the history. A workspace removed before its pull request merged waits
   * in `pending` and is checked again on later snapshots; a pull request beyond the newest list is
   * looked up by branch.
   */
  const keepFinishedNow = async (
    project: ProjectState,
    rows: readonly WorkspaceRow[],
    prs: BranchPullRequests,
    before: Shown | undefined
  ): Promise<HistoryEntry[]> => {
    const store = stores.get(project.projectId) ?? (await loadStore(project))
    stores.set(project.projectId, store)
    const byBranch = prs.kind === 'ok' ? prs.byBranch : undefined
    const listed = new Set(rows.map((row) => row.id))
    const at = now()
    const gone = before?.projectRoot === project.projectRoot ? before.rows.filter((row) => !listed.has(row.id)) : []
    let pending: Pending[] = store.pending.filter((item) => !listed.has(item.workspaceId) && at - item.removedAt < PENDING_MAX_AGE_MS)
    for (const row of gone) {
      if (row.branch && !pending.some((item) => item.workspaceId === row.id)) {
        pending.push({ workspaceId: row.id, name: row.name, branch: row.branch, removedAt: at })
      }
    }
    pending = pending.slice(-PENDING_LIMIT)
    const inputs = (items: readonly { id: string; name: string; branch: string | null }[], prOf: (branch: string) => Promise<PullRequestInfo | null>) =>
      Promise.all(items.map(async (item) => ({ workspaceId: item.id, name: item.name, branch: item.branch, agents: [], pr: item.branch ? await prOf(item.branch) : null })))
    const fromList = async (branch: string): Promise<PullRequestInfo | null> => byBranch?.get(branch) ?? null
    const fromGitHub = async (branch: string): Promise<PullRequestInfo | null> => {
      const known = byBranch?.get(branch)
      if (known || prs.kind !== 'ok' || !pullRequests.forBranch) return known ?? null
      const key = `${project.projectRoot}#${branch}`
      if (at - (lookedUp.get(key) ?? -Infinity) < LOOKUP_EVERY_MS) return null
      lookedUp.set(key, at)
      return pullRequests.forBranch(project.projectRoot, branch).catch(() => null)
    }
    const found = [
      ...(await inputs(rows, fromList)),
      ...(await inputs(pending.map((item) => ({ id: item.workspaceId, name: item.name, branch: item.branch })), fromGitHub))
    ].filter((input) => classify(input) === 'resolved')
    const next = recordHistory(store.history, found, at)
    const resolvedIds = new Set(found.map((input) => input.workspaceId))
    const stillPending = pending.filter((item) => !resolvedIds.has(item.workspaceId))
    const changed = next !== null || stillPending.length !== store.pending.length || stillPending.some((item, i) => item !== store.pending[i])
    store.history = next ?? store.history
    store.pending = stillPending
    const file = historyFile(project)
    if (changed && file) {
      try {
        await mkdir(dirname(file), { recursive: true })
        await writeTextAtomic(file, `${JSON.stringify(store, null, 2)}\n`)
      } catch (error) {
        orca.log(`saving the thread history failed: ${errorMessage(error)}`)
      }
    }
    return store.history
  }

  /** One at a time, so two overlapping snapshots never overwrite each other's additions. */
  const keepFinished = (
    project: ProjectState,
    rows: readonly WorkspaceRow[],
    prs: BranchPullRequests,
    before: Shown | undefined
  ): Promise<HistoryEntry[]> => {
    const run = writes.then(() => keepFinishedNow(project, rows, prs, before))
    writes = run.catch(() => undefined)
    return run
  }

  /**
   * A workspace on another Orca host: its project's workspaces on that host, by the state Orca
   * reports. Pull requests and history need the checkout, which is not on this computer.
   */
  const remoteSnapshot = async (all: readonly WorkspaceRow[], focused: WorkspaceRow): Promise<OverviewSnapshot> => {
    const where = remoteHostOf(focused)!
    const sameProject = (row: WorkspaceRow): boolean =>
      row.id === focused.id || (!!focused.projectId && row.projectId === focused.projectId && row.hostId === focused.hostId)
    const rows = all.filter((row) => sameProject(row) && !isBotHome(row.path))
    const [name] = await Promise.all([
      deps.hostName ? deps.hostName(where.hostId).catch(() => null) : Promise.resolve(null),
      loadAgents(rows)
    ])
    const host = { ...where, name }
    const inputs: ThreadInput[] = rows.map((row) => ({
      workspaceId: row.id,
      name: row.name,
      branch: row.branch,
      status: row.status ? { state: row.status.state, lastActivityAt: row.status.lastActivityAt } : null,
      agents: [...(agents.get(row.id)?.values() ?? [])],
      pr: null
    }))
    return {
      kind: 'remote',
      projectName: focused.project || focused.name,
      host,
      message: remoteReason(host),
      steps: host.kind === 'server' ? SERVER_STEPS : [],
      groups: groupThreads(inputs),
      updatedAt: now()
    }
  }

  const snapshot = async ({ fresh = false } = {}): Promise<OverviewSnapshot> => {
    const context = await call<{ workspaceId?: string } | null>('workspace.readContext')
    if (!context?.workspaceId) {
      shown = undefined
      return { kind: 'no-workspace', message: 'Open a workspace to see its project.' }
    }
    const workspaceId = context.workspaceId
    const listing = listWorkspaces()
    // Settled here; awaited again below for a local project.
    listing.catch(() => undefined)
    const focusedRow = (await listing.catch(() => [] as WorkspaceRow[])).find((row) => row.id === workspaceId)
    if (focusedRow && remoteHostOf(focusedRow)) {
      shown = undefined
      return remoteSnapshot(await listing, focusedRow)
    }
    const project = await deps.lookUpProject(workspaceId)
    if (!project) {
      shown = undefined
      return {
        kind: 'no-workspace',
        message: 'This workspace is not in a local project, so Projects cannot show it.'
      }
    }
    if (!project.config.enabled) {
      shown = undefined
      return {
        kind: 'disabled',
        projectName: project.name,
        message: 'Projects is off here. Run "Projects: Enable in this project" to turn it on.'
      }
    }
    const all = await listing
    const rows = projectRows(all, workspaceId, project)
    const [prs] = await Promise.all([
      pullRequests.forProject(project.projectRoot, { fresh }),
      loadAgents(rows)
    ])
    const history = await keepFinished(project, rows, prs, shown)
    shown = { projectName: project.name, projectRoot: project.projectRoot, rows, prs, history }
    return compose(shown)
  }

  const post = (): void => {
    if (!shown) return
    try {
      orca.panels?.post('overview.changed' as never, compose(shown) as never)
    } catch (error) {
      orca.log(`posting the overview failed: ${errorMessage(error)}`)
    }
  }

  const schedulePost = (): void => {
    clearTimeout(postTimer)
    postTimer = setTimeout(post, POST_DEBOUNCE_MS)
  }

  /** An agent that just finished may have opened or updated a pull request. */
  const refreshPullRequests = (view: Shown): void => {
    pullRequests.invalidate(view.projectRoot)
    void pullRequests.forProject(view.projectRoot).then((prs) => {
      if (shown !== view) return
      shown = { ...view, prs }
      schedulePost()
    })
  }

  /** The listing for this workspace failed earlier, so read it again and fold the missing agents in. */
  const heal = (workspaceId: string): void => {
    void call<{ agents: AgentRow[] }>('agents.list', { workspaceId })
      .then((result) => {
        const byKey = agents.get(workspaceId) ?? new Map<string, AgentInfo>()
        result.agents.forEach((agent, index) => {
          const key = agent.terminalId ?? `agent-${index}`
          // An event already recorded is newer than the listing.
          if (!byKey.has(key)) {
            byKey.set(key, { key, title: agent.title, agent: agent.agent, state: agent.state, since: agent.stateStartedAt ?? null })
          }
        })
        agents.set(workspaceId, byKey)
        listed.add(workspaceId)
        const done = [...byKey.values()].every((agent) => agent.state === 'done')
        if (shown) {
          shown = {
            ...shown,
            rows: shown.rows.map((row) =>
              row.id === workspaceId && row.status
                ? { ...row, status: { ...row.status, state: done ? 'done' : 'active' } }
                : row
            )
          }
        }
        schedulePost()
      })
      .catch((error: unknown) => orca.log(`reading agents of ${workspaceId} failed: ${errorMessage(error)}`))
  }

  const onAgentStatus = (event: AgentStatusEvent): void => {
    const view = shown
    const workspaceId = event.workspaceListId ?? event.workspaceId
    if (!view || !workspaceId) return
    if (!view.rows.some((row) => row.id === workspaceId)) {
      // A worker the project bot (or anyone) just started is not in the last listing yet.
      if (event.state !== 'done') resync()
      return
    }
    const key = event.terminalId ?? event.paneKey
    const byKey = agents.get(workspaceId) ?? new Map<string, AgentInfo>()
    const before = byKey.get(key)
    byKey.set(key, {
      key,
      title: event.title ?? before?.title ?? null,
      agent: before?.agent ?? null,
      state: event.state,
      since: event.receivedAt
    })
    agents.set(workspaceId, byKey)
    // The coarse workspace status is from the last listing; the agent's own state is newer.
    const finished = listed.has(workspaceId) && [...byKey.values()].every((agent) => agent.state === 'done')
    shown = {
      ...view,
      rows: view.rows.map((row) =>
        row.id === workspaceId && row.status
          ? { ...row, status: { ...row.status, state: finished ? 'done' : 'active', lastActivityAt: event.receivedAt } }
          : row
      )
    }
    if (!listed.has(workspaceId)) heal(workspaceId)
    if (event.state === 'done') refreshPullRequests(shown)
    schedulePost()
  }

  const resync = (): void => {
    if (!shown) return
    clearTimeout(resyncTimer)
    resyncTimer = setTimeout(() => {
      const before = shown
      if (!before) return
      const ids = (rows: readonly WorkspaceRow[]): string => rows.map((row) => row.id).join('\n')
      void snapshot()
        .then((next) => {
          if (next.kind !== 'project' || !shown || ids(shown.rows) === ids(before.rows)) return
          orca.panels?.post('overview.changed' as never, next as never)
        })
        .catch((error: unknown) => orca.log(`listing the project's threads failed: ${errorMessage(error)}`))
    }, RESYNC_DEBOUNCE_MS)
  }

  orca.panels?.handle('overview.get' as never, (async (input: { fresh?: boolean } | null) =>
    snapshot({ fresh: input?.fresh === true })) as never)
  orca.panels?.handle('overview.open' as never, (async (input: { workspaceId: string }) => {
    try {
      await call('workspace.open', { workspaceId: input.workspaceId })
    } catch (error) {
      orca.log(`opening workspace ${input.workspaceId} failed: ${error instanceof Error ? error.message : String(error)}`)
      throw error
    }
    orca.log(`opened workspace ${input.workspaceId}`)
    return { opened: true }
  }) as never)
  orca.events.on('agent.status.changed' as never, ((event: AgentStatusEvent) =>
    onAgentStatus(event)) as never)

  return {
    snapshot,
    onAgentStatus,
    resync,
    dispose() {
      clearTimeout(postTimer)
      clearTimeout(resyncTimer)
    }
  }
}
