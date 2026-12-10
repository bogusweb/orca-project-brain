import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  asAgentList,
  classify,
  filterThreads,
  groupThreads,
  HISTORY_LIMIT,
  recordHistory,
  repoFromUrl,
  summarizeProgress,
  pickPullRequest,
  summarize,
  type AgentInfo,
  type PullRequestInfo,
  type ThreadInput
} from '../src/overview.ts'

const agent = (state: AgentInfo['state'], extra: Partial<AgentInfo> = {}): AgentInfo => ({
  key: `t-${state}`,
  title: null,
  agent: 'claude',
  state,
  since: 1,
  ...extra
})

const pr = (extra: Partial<PullRequestInfo> = {}): PullRequestInfo => ({
  number: 7,
  title: 'Add overview',
  url: 'https://github.com/o/r/pull/7',
  state: 'OPEN',
  isDraft: false,
  reviewDecision: '',
  autoMerge: false,
  updatedAt: '2026-12-08T10:00:00Z',
  ...extra
})

const thread = (extra: Partial<ThreadInput> = {}): ThreadInput => ({
  workspaceId: 'ws',
  name: 'feat',
  branch: 'feat',
  agents: [],
  pr: null,
  ...extra
})

test('an agent that needs a person wins over everything else', () => {
  assert.equal(classify(thread({ agents: [agent('working'), agent('blocked')], pr: pr() })), 'waiting')
  assert.equal(classify(thread({ agents: [agent('waiting')] })), 'waiting')
  assert.equal(
    classify(thread({ status: { state: 'permission', lastActivityAt: 1 } })),
    'waiting'
  )
})

test('a working agent puts the workspace in Working, even with a merged PR', () => {
  assert.equal(classify(thread({ agents: [agent('working')], pr: pr({ state: 'MERGED' }) })), 'working')
  assert.equal(classify(thread({ status: { state: 'working', lastActivityAt: 1 } })), 'working')
})

test('pull request state decides when no agent is busy', () => {
  assert.equal(classify(thread({ agents: [agent('done')], pr: pr() })), 'ready')
  assert.equal(classify(thread({ pr: pr({ reviewDecision: 'APPROVED' }) })), 'landing')
  assert.equal(classify(thread({ pr: pr({ autoMerge: true }) })), 'landing')
  assert.equal(classify(thread({ pr: pr({ state: 'MERGED' }) })), 'resolved')
  assert.equal(classify(thread({ pr: pr({ state: 'CLOSED' }) })), 'resolved')
  assert.equal(classify(thread({ pr: pr({ isDraft: true }) })), 'idle')
  assert.equal(classify(thread({ agents: [agent('done')] })), 'resolved')
})

test('summaries name the agent and the pull request', () => {
  assert.equal(
    summarize(thread({ agents: [agent('blocked', { title: 'Fix login' })], pr: pr() }), 'waiting'),
    'Fix login needs you · PR #7 open'
  )
  assert.equal(
    summarize(thread({ agents: [agent('working'), agent('working', { key: 'b' })] }), 'working'),
    '2 agents working'
  )
  assert.equal(
    summarize(thread({ agents: [agent('blocked'), agent('waiting', { key: 'b' })] }), 'waiting'),
    '2 agents need you'
  )
  assert.equal(summarize(thread({ pr: pr({ reviewDecision: 'APPROVED' }) }), 'landing'), 'PR #7 approved')
  assert.equal(summarize(thread(), 'idle'), 'On feat')
})

test('groups come in a fixed order, newest activity first inside each', () => {
  const groups = groupThreads([
    thread({ workspaceId: 'old', agents: [agent('working', { since: 1 })] }),
    thread({ workspaceId: 'new', agents: [agent('working', { since: 5 })] }),
    thread({ workspaceId: 'merged', pr: pr({ state: 'MERGED' }) })
  ])
  assert.deepEqual(
    groups.map((group) => group.label),
    ['Needs you', 'Working', 'Ready for review', 'Merging', 'Idle', 'Resolved']
  )
  assert.deepEqual(
    groups.find((group) => group.id === 'working')!.threads.map((t) => t.workspaceId),
    ['new', 'old']
  )
  assert.equal(groups.find((group) => group.id === 'resolved')!.threads[0]!.group, 'resolved')
})

test('an open pull request stands for its branch over older closed ones', () => {
  const closed = pr({ number: 1, state: 'CLOSED', updatedAt: '2026-12-09T00:00:00Z' })
  const merged = pr({ number: 2, state: 'MERGED', updatedAt: '2026-12-10T00:00:00Z' })
  assert.equal(pickPullRequest([closed, pr({ number: 3 })])!.number, 3)
  assert.equal(pickPullRequest([closed, merged])!.number, 2)
  assert.equal(pickPullRequest([]), null)
})

test('repoFromUrl reads owner/name from a pull request URL', () => {
  assert.equal(repoFromUrl('https://github.com/acme/web/pull/12'), 'acme/web')
  assert.equal(repoFromUrl('https://example.com/nope'), null)
})

test('threads carry when they were last active and when their run began', () => {
  const groups = groupThreads([
    thread({ workspaceId: 'a', agents: [agent('working', { since: 50 }), agent('done', { key: 'd', since: 90 })] }),
    thread({ workspaceId: 'b', agents: [] })
  ])
  const working = groups.find((group) => group.id === 'working')!.threads[0]!
  assert.equal(working.activeAt, 90)
  assert.equal(working.startedAt, 50)
  const idle = groups.find((group) => group.id === 'idle')!.threads[0]!
  assert.equal(idle.activeAt, null)
  assert.equal(idle.startedAt, null)
})

test('summarizeProgress counts resolved threads, live agents and fills the bar to 100', () => {
  const groups = groupThreads([
    thread({ workspaceId: 'a', agents: [agent('working')] }),
    thread({ workspaceId: 'b', agents: [agent('blocked')] }),
    thread({ workspaceId: 'c', branch: 'c', pr: pr({ state: 'MERGED' }) }),
    thread({ workspaceId: 'd' })
  ])
  const progress = summarizeProgress(groups)
  assert.equal(progress.total, 4)
  assert.equal(progress.resolved, 1)
  assert.equal(progress.percent, 25)
  assert.equal(progress.workingAgents, 1)
  assert.equal(progress.waitingAgents, 1)
  assert.deepEqual(progress.segments.map((segment) => segment.id), ['waiting', 'working', 'idle', 'resolved'])
  assert.equal(progress.segments.reduce((sum, segment) => sum + segment.share, 0), 100)

  const thirds = summarizeProgress(
    groupThreads([thread({ workspaceId: 'a', agents: [agent('working')] }), thread({ workspaceId: 'b' }), thread({ workspaceId: 'c', pr: pr({ state: 'CLOSED' }) })])
  )
  assert.equal(thirds.segments.reduce((sum, segment) => sum + segment.share, 0), 100)
  assert.equal(summarizeProgress(groupThreads([])).percent, 0)
})

test('filterThreads keeps threads that match every word, in name, branch, PR or agent', () => {
  const groups = groupThreads([
    thread({ workspaceId: 'a', name: 'Dark mode', branch: 'feat/dark', agents: [agent('working', { agent: 'codex' })] }),
    thread({ workspaceId: 'b', name: 'Search docs', branch: 'feat/search', pr: pr({ number: 18, title: 'Docs search' }) })
  ])
  const names = (query: string) =>
    filterThreads(groups, query).flatMap((group) => group.threads.map((item) => item.workspaceId))
  assert.deepEqual(names(''), ['a', 'b'])
  assert.deepEqual(names('dark codex'), ['a'])
  assert.deepEqual(names('#18'), ['b'])
  assert.deepEqual(names('feat'), ['a', 'b'])
  assert.deepEqual(names('nothing'), [])
})

test('asAgentList treats anything but a list as none, so render never maps a non-array', () => {
  assert.deepEqual(asAgentList(undefined), [])
  assert.deepEqual(asAgentList('claude'), [])
  assert.deepEqual(asAgentList({}), [])
  const list = [{ id: 'claude', name: 'Claude', default: true }]
  assert.equal(asAgentList(list), list)
})

test('history counts as resolved and is capped', () => {
  const groups = groupThreads([{ workspaceId: 'a', name: 'a', branch: 'a', agents: [{ key: 'k', title: null, agent: null, state: 'working', since: 1 }], pr: null }])
  const progress = summarizeProgress(groups, 3)
  assert.equal(progress.resolved, 3)
  assert.equal(progress.total, 4)
  assert.equal(progress.segments.reduce((sum, s) => sum + s.share, 0), 100)
  const merged = (n: number) => ({ workspaceId: `w${n}`, name: 'x', branch: null, agents: [], pr: { number: n, title: '', url: '', state: 'MERGED' as const, isDraft: false, reviewDecision: '', autoMerge: false, updatedAt: '' } })
  const many = recordHistory([], Array.from({ length: HISTORY_LIMIT + 5 }, (_, i) => merged(i)), 1)!
  assert.equal(many.length, HISTORY_LIMIT)
  assert.equal(recordHistory(many, [merged(0)], 2), null)
})

test('finished work with no open pull request is Resolved', () => {
  assert.equal(classify(thread({ status: { state: 'done', lastActivityAt: 1 } })), 'resolved')
  assert.equal(classify(thread({ agents: [agent('done'), agent('done')] })), 'resolved')
  assert.equal(classify(thread({ agents: [agent('done')], pr: pr({ state: 'MERGED' }) })), 'resolved')
  assert.equal(classify(thread({ agents: [agent('done')], pr: pr({ state: 'CLOSED' }) })), 'resolved')
  // an open PR still waits on review, a draft is unfinished, and no agents means nothing ran
  assert.equal(classify(thread({ agents: [agent('done')], pr: pr() })), 'ready')
  assert.equal(classify(thread({ agents: [agent('done')], pr: pr({ isDraft: true }) })), 'idle')
  assert.equal(classify(thread({ status: { state: 'inactive', lastActivityAt: 1 } })), 'idle')
  const groups = groupThreads([thread({ status: { state: 'done', lastActivityAt: 1 } })])
  assert.equal(summarizeProgress(groups).resolved, 1)
})
