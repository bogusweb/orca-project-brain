import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { PullRequestSource } from '../src/github.ts'
import { summarizeProgress, type PullRequestInfo } from '../src/overview.ts'
import { registerOverview } from '../src/overview-worker.ts'
import type { ProjectState } from '../src/worker.ts'

type Handler = (...args: any[]) => any

const project = (enabled = true): ProjectState =>
  ({
    projectId: 'brain-1',
    name: 'Brain',
    projectRoot: '/repo',
    config: { enabled } as ProjectState['config'],
    block: null
  }) as ProjectState

const openPr: PullRequestInfo = {
  number: 9,
  title: 'Overview',
  url: 'https://github.com/acme/brain/pull/9',
  state: 'OPEN',
  isDraft: false,
  reviewDecision: '',
  autoMerge: false,
  updatedAt: ''
}

type Row = { id: string; name: string; projectId?: string | null; path: string; branch: string | null; hostId: string | null }

const setup = (
  options: { enabled?: boolean; refuseIncludeStatus?: boolean; failAgentsOnce?: boolean; focused?: string; extraRows?: Row[]; registered?: string[] } = {}
) => {
  const extraRows: Row[] = [...(options.extraRows ?? [])]
  const registered = new Set(options.registered ?? ['ws-a', 'ws-b'])
  const handlers = new Map<string, Handler>()
  const events = new Map<string, Handler>()
  const posts: { event: string; payload: any }[] = []
  const calls: { method: string; params: any }[] = []
  let prReads = 0
  let agentsFailed = false
  const status = (state: string) => ({ state, unread: false, terminalCount: 1, lastActivityAt: 10 })
  const host = async (method: string, params: any) => {
    calls.push({ method, params })
    if (method === 'workspace.readContext') return { workspaceId: options.focused ?? 'ws-a', branch: 'a', displayName: 'a', terminals: [] }
    if (method === 'workspace.list') {
      if (options.refuseIncludeStatus && params?.includeStatus) {
        throw Object.assign(new Error('unknown field'), { code: 'invalid_params' })
      }
      const withStatus = params?.includeStatus === true
      return {
        workspaces: [
          { id: 'ws-a', name: 'a', projectId: 'p', path: '/repo-a', branch: 'a', hostId: 'local', ...(withStatus ? { status: status('working') } : {}) },
          { id: 'ws-b', name: 'b', projectId: 'p', path: '/repo-b', branch: 'b', hostId: 'local', ...(withStatus ? { status: status('done') } : {}) },
          { id: 'ws-other', name: 'o', projectId: 'q', path: '/other', branch: 'o', hostId: 'local' },
          { id: 'ws-ssh', name: 's', projectId: 'p', path: '/srv', branch: 's', hostId: 'ssh:box' },
          ...extraRows
        ],
        truncated: false
      }
    }
    if (method === 'agents.list') {
      if (options.failAgentsOnce && !agentsFailed) {
        agentsFailed = true
        throw new Error('agents.list failed')
      }
      return params.workspaceId === 'ws-a'
        ? { agents: [{ terminalId: 't1', title: 'Build overview', agent: 'claude', state: 'working', stateStartedAt: 10 }] }
        : { agents: [] }
    }
    if (method === 'workspace.open') return { opened: true }
    throw new Error(`unexpected ${method}`)
  }
  const pullRequests: PullRequestSource = {
    forProject: async () => {
      prReads += 1
      return { kind: 'ok', byBranch: new Map([['b', openPr]]) }
    },
    invalidate: () => undefined
  }
  const orca = {
    host: { call: host },
    events: { on: (name: string, handler: Handler) => events.set(name, handler) },
    panels: {
      handle: (name: string, handler: Handler) => handlers.set(name, handler),
      post: (event: string, payload: unknown) => posts.push({ event, payload })
    },
    log: () => undefined
  }
  const service = registerOverview(
    orca as any,
    {
      projectForWorkspace: (id: string) => (registered.has(id) ? project(options.enabled ?? true) : undefined),
      lookUpProject: async (id: string) => (id.startsWith('ws-remote') ? undefined : project(options.enabled ?? true)),
      hostName: async (hostId: string) => (hostId === 'runtime:mini' ? 'Mac mini' : null)
    },
    { pullRequests, now: () => 42 }
  )
  return { service, handlers, events, posts, calls, prReads: () => prReads, extraRows, registered }
}

const groupOf = (snapshot: any, workspaceId: string): string | undefined =>
  snapshot.groups.find((group: any) => group.threads.some((t: any) => t.workspaceId === workspaceId))?.id

test('groups the focused project\'s local workspaces', async () => {
  const { handlers } = setup()
  const snapshot = await handlers.get('overview.get')!({})
  assert.equal(snapshot.kind, 'project')
  assert.equal(snapshot.projectName, 'Brain')
  assert.equal(snapshot.repo, 'acme/brain')
  assert.equal(groupOf(snapshot, 'ws-a'), 'working')
  assert.equal(groupOf(snapshot, 'ws-b'), 'ready')
  assert.equal(groupOf(snapshot, 'ws-other'), undefined)
  assert.equal(groupOf(snapshot, 'ws-ssh'), undefined)
  const a = snapshot.groups.find((g: any) => g.id === 'working').threads[0]
  assert.equal(a.summary, 'Build overview working')
})

test('an agent event moves a workspace without a new request', async () => {
  const { handlers, events, posts } = setup()
  await handlers.get('overview.get')!({})
  events.get('agent.status.changed')!({
    workspaceId: 'ws-a',
    paneKey: 'tab:1',
    terminalId: 't1',
    state: 'blocked',
    receivedAt: 50
  })
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.equal(posts.length, 1)
  assert.equal(posts[0]!.event, 'overview.changed')
  assert.equal(groupOf(posts[0]!.payload, 'ws-a'), 'waiting')

  events.get('agent.status.changed')!({ workspaceId: 'ws-a', paneKey: 'tab:1', terminalId: 't1', state: 'done', receivedAt: 60 })
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.equal(groupOf(posts.at(-1)!.payload, 'ws-a'), 'resolved')
})

test('events for other workspaces are ignored', async () => {
  const { handlers, events, posts } = setup()
  await handlers.get('overview.get')!({})
  events.get('agent.status.changed')!({ workspaceId: 'ws-other', paneKey: 'x', state: 'blocked', receivedAt: 1 })
  events.get('agent.status.changed')!({ workspaceId: null, paneKey: 'y', state: 'blocked', receivedAt: 1 })
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.equal(posts.length, 0)
})

test('opens a workspace', async () => {
  const { handlers, calls } = setup()
  assert.deepEqual(await handlers.get('overview.open')!({ workspaceId: 'ws-b' }), { opened: true })
  assert.deepEqual(calls.at(-1), { method: 'workspace.open', params: { workspaceId: 'ws-b' } })
})

test('says so when Projects is off in the project', async () => {
  const { handlers, calls } = setup({ enabled: false })
  const snapshot = await handlers.get('overview.get')!({})
  assert.equal(snapshot.kind, 'disabled')
  assert.ok(!calls.some((call) => call.method === 'agents.list'))
})

test('falls back when Orca does not know includeStatus', async () => {
  const { handlers } = setup({ refuseIncludeStatus: true })
  const snapshot = await handlers.get('overview.get')!({})
  assert.equal(groupOf(snapshot, 'ws-a'), 'working')
  assert.equal(groupOf(snapshot, 'ws-b'), 'ready')
})

const botRow: Row = { id: 'folder:bot', name: 'coordinator', projectId: null, path: '/Users/me/.orca/bots/coordinator', branch: null, hostId: 'local' }

test('the project bot\'s chat lists the project\'s threads, not the bot folder', async () => {
  const { handlers } = setup({ focused: 'folder:bot', extraRows: [botRow], registered: ['ws-a', 'ws-b', 'folder:bot'] })
  const snapshot = await handlers.get('overview.get')!({})
  assert.equal(snapshot.kind, 'project')
  assert.equal(groupOf(snapshot, 'ws-a'), 'working')
  assert.equal(groupOf(snapshot, 'ws-b'), 'ready')
  assert.equal(groupOf(snapshot, 'folder:bot'), undefined)
  assert.equal(groupOf(snapshot, 'ws-other'), undefined)
})

test('a worker started after the listing shows up without a new request', async () => {
  const { handlers, events, posts, extraRows } = setup()
  await handlers.get('overview.get')!({})
  extraRows.push({ id: 'ws-new', name: 'new', projectId: 'p', path: '/repo-new', branch: 'new', hostId: 'local' })
  events.get('agent.status.changed')!({ workspaceId: 'ws-new', paneKey: 'tab:9', state: 'working', receivedAt: 70 })
  await new Promise((resolve) => setTimeout(resolve, 700))
  assert.equal(posts.length, 1)
  assert.ok(posts[0]!.payload.groups.some((g: any) => g.threads.some((t: any) => t.workspaceId === 'ws-new')))
})

test('a new workspace is listed on resync', async () => {
  const { service, handlers, posts, extraRows } = setup()
  await handlers.get('overview.get')!({})
  service.resync()
  await new Promise((resolve) => setTimeout(resolve, 700))
  assert.equal(posts.length, 0, 'nothing changed, nothing posted')
  extraRows.push({ id: 'ws-new', name: 'new', projectId: 'p', path: '/repo-new', branch: 'new', hostId: 'local' })
  service.resync()
  await new Promise((resolve) => setTimeout(resolve, 700))
  assert.equal(posts.length, 1)
})

test('keeps finished threads after their workspace is removed', async () => {
  const homeRoot = await mkdtemp(join(tmpdir(), 'history-'))
  const merged = { ...openPr, number: 7, state: 'MERGED' as const, updatedAt: '2026-12-01T00:00:00Z' }
  const rows: any[] = [
    { id: 'ws-done', name: 'done', projectId: 'p', path: '/repo-done', branch: 'done', hostId: 'local' },
    { id: 'ws-open', name: 'open', projectId: 'p', path: '/repo-open', branch: 'open', hostId: 'local' }
  ]
  const make = () =>
    registerOverview(
      {
        host: { call: async (method: string) => (method === 'workspace.readContext' ? { workspaceId: 'ws-open' } : method === 'workspace.list' ? { workspaces: rows } : { agents: [] }) },
        events: { on: () => undefined },
        panels: { handle: () => undefined, post: () => undefined },
        log: () => undefined
      } as any,
      { projectForWorkspace: () => project(), lookUpProject: async () => project() },
      {
        homeRoot,
        pullRequests: { forProject: async () => ({ kind: 'ok', byBranch: new Map([['done', merged], ['open', openPr]]) }), invalidate: () => undefined }
      }
    )
  const first = await make().snapshot()
  assert.equal(first.kind === 'project' && first.history.length, 0, 'still listed, so not history')
  rows.shift()
  const second = await make().snapshot() // a fresh service: history comes from the disk
  assert.equal(second.kind, 'project')
  if (second.kind !== 'project') return
  assert.deepEqual(second.history.map((entry) => [entry.name, entry.prNumber, entry.prState]), [['done', 7, 'MERGED']])
  assert.equal(summarizeProgress(second.groups, second.history.length).resolved, 1)
  await rm(homeRoot, { recursive: true })
})

test('a done agent does not finish a workspace whose agent listing failed', async () => {
  const { handlers, events, posts } = setup({ failAgentsOnce: true })
  await handlers.get('overview.get')!({})
  events.get('agent.status.changed')!({ workspaceId: 'ws-a', paneKey: 'tab:1', terminalId: 't2', state: 'done', receivedAt: 60 })
  await new Promise((resolve) => setTimeout(resolve, 300))
  // the re-read finds t1 still working
  assert.equal(groupOf(posts.at(-1)!.payload, 'ws-a'), 'working')
})

const historyService = (homeRoot: string, rows: any[], prs: Map<string, PullRequestInfo>, forBranch?: (branch: string) => PullRequestInfo | null) =>
  registerOverview(
    {
      host: { call: async (method: string) => (method === 'workspace.readContext' ? { workspaceId: 'ws-open' } : method === 'workspace.list' ? { workspaces: rows } : { agents: [] }) },
      events: { on: () => undefined },
      panels: { handle: () => undefined, post: () => undefined },
      log: () => undefined
    } as any,
    { projectForWorkspace: () => project(), lookUpProject: async () => project() },
    {
      homeRoot,
      pullRequests: { forProject: async () => ({ kind: 'ok', byBranch: prs }), forBranch: async (_root, branch) => forBranch?.(branch) ?? null, invalidate: () => undefined }
    }
  )

const historyRows = (): any[] => [
  { id: 'ws-gone', name: 'gone', projectId: 'p', path: '/repo-gone', branch: 'gone', hostId: 'local' },
  { id: 'ws-open', name: 'open', projectId: 'p', path: '/repo-open', branch: 'open', hostId: 'local' }
]

test('a removed workspace whose pull request merges later, or is older than the PR list, is kept', async () => {
  const homeRoot = await mkdtemp(join(tmpdir(), 'history-'))
  const rows = historyRows()
  const prs = new Map([['gone', { ...openPr, number: 5 }]])
  let older: PullRequestInfo | null = null
  const service = historyService(homeRoot, rows, prs, () => older)
  await service.snapshot()
  rows.shift()
  const open = await service.snapshot()
  assert.equal(open.kind === 'project' && open.history.length, 0, 'PR still open: pending, not history')
  prs.set('gone', { ...openPr, number: 5, state: 'MERGED' })
  const merged = await service.snapshot()
  assert.deepEqual(merged.kind === 'project' && merged.history.map((e) => e.prNumber), [5])

  // a removed workspace whose PR is not in the newest list is looked up by branch
  const rows2 = historyRows()
  const service2 = historyService(homeRoot, rows2, new Map(), () => older)
  await service2.snapshot()
  rows2.shift()
  older = { ...openPr, number: 2, state: 'MERGED' }
  const found = await service2.snapshot()
  assert.deepEqual(found.kind === 'project' && found.history.map((e) => e.prNumber).sort(), [2, 5])
  await rm(homeRoot, { recursive: true })
})

test('a corrupt history.json is kept as history.json.bad, not overwritten', async () => {
  const homeRoot = await mkdtemp(join(tmpdir(), 'history-'))
  await mkdir(join(homeRoot, 'brain-1'), { recursive: true })
  await writeFile(join(homeRoot, 'brain-1', 'history.json'), '{not json')
  const rows = historyRows()
  await historyService(homeRoot, rows, new Map([['gone', { ...openPr, number: 4, state: 'MERGED' }]])).snapshot()
  assert.equal(await readFile(join(homeRoot, 'brain-1', 'history.json.bad'), 'utf8'), '{not json')
  assert.equal(JSON.parse(await readFile(join(homeRoot, 'brain-1', 'history.json'), 'utf8')).history.length, 1)
  await rm(homeRoot, { recursive: true })
})

test('a workspace on an Orca server shows where Project Brain must run, with its threads', async () => {
  const status = (state: string) => ({ state, unread: false, terminalCount: 0, lastActivityAt: 5 })
  const { handlers } = setup({
    focused: 'ws-remote-1',
    extraRows: [
      { id: 'ws-remote-1', name: 'r1', project: 'Shop', projectId: 'srv-p', path: '/srv/shop', branch: 'r1', hostId: 'runtime:mini', status: status('working') } as Row,
      { id: 'ws-remote-2', name: 'r2', project: 'Shop', projectId: 'srv-p', path: '/srv/shop-2', branch: 'r2', hostId: 'runtime:mini', status: status('inactive') } as Row,
      { id: 'ws-remote-3', name: 'r3', project: 'Shop', projectId: 'srv-p', path: '/elsewhere', branch: 'r3', hostId: 'runtime:other' } as Row
    ]
  })
  const snapshot = await handlers.get('overview.get')!({})
  assert.equal(snapshot.kind, 'remote')
  assert.equal(snapshot.projectName, 'Shop')
  assert.deepEqual(snapshot.host, { kind: 'server', hostId: 'runtime:mini', name: 'Mac mini' })
  assert.match(snapshot.message, /Mac mini/)
  assert.equal(snapshot.steps.length, 3)
  const ids = snapshot.groups.flatMap((group: any) => group.threads.map((t: any) => t.workspaceId)).sort()
  assert.deepEqual(ids, ['ws-remote-1', 'ws-remote-2'])
  assert.equal(groupOf(snapshot, 'ws-remote-1'), 'working')
})

test('an SSH workspace is named, with no server steps', async () => {
  const { handlers } = setup({ focused: 'ws-ssh' })
  const snapshot = await handlers.get('overview.get')!({})
  assert.equal(snapshot.kind, 'remote')
  assert.equal(snapshot.host.kind, 'ssh')
  assert.deepEqual(snapshot.steps, [])
})
