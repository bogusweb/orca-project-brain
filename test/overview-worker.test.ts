import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PullRequestSource } from '../src/github.ts'
import type { PullRequestInfo } from '../src/overview.ts'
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

const setup = (options: { enabled?: boolean; refuseIncludeStatus?: boolean } = {}) => {
  const handlers = new Map<string, Handler>()
  const events = new Map<string, Handler>()
  const posts: { event: string; payload: any }[] = []
  const calls: { method: string; params: any }[] = []
  let prReads = 0
  const status = (state: string) => ({ state, unread: false, terminalCount: 1, lastActivityAt: 10 })
  const host = async (method: string, params: any) => {
    calls.push({ method, params })
    if (method === 'workspace.readContext') return { workspaceId: 'ws-a', branch: 'a', displayName: 'a', terminals: [] }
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
          { id: 'ws-ssh', name: 's', projectId: 'p', path: '/srv', branch: 's', hostId: 'ssh:box' }
        ],
        truncated: false
      }
    }
    if (method === 'agents.list') {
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
    { projectForWorkspace: () => project(options.enabled ?? true), lookUpProject: async () => project(options.enabled ?? true) },
    { pullRequests, now: () => 42 }
  )
  return { service, handlers, events, posts, calls, prReads: () => prReads }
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
  assert.equal(groupOf(posts.at(-1)!.payload, 'ws-a'), 'idle')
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
