import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  classify,
  groupThreads,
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
  assert.equal(classify(thread({ agents: [agent('done')] })), 'idle')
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
    ['Waiting on you', 'Working', 'Ready for review', 'Landing', 'Idle', 'Resolved']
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
