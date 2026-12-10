// The Overview's model: which group each workspace of a project falls in, from its agents and its
// pull request. Pure functions and types only, so the worker, the panel and the tests share them.

export type AgentState = 'working' | 'blocked' | 'waiting' | 'done'

/** `workspace.list`'s `includeStatus` summary of a workspace. */
export type WorkspaceStatusState = 'working' | 'permission' | 'done' | 'active' | 'inactive'

export type AgentInfo = {
  /** Terminal id when Orca names one, otherwise its pane key. */
  key: string
  title: string | null
  agent: string | null
  state: AgentState
  since: number | null
}

export type PullRequestState = 'OPEN' | 'CLOSED' | 'MERGED'

export type PullRequestInfo = {
  number: number
  title: string
  url: string
  state: PullRequestState
  isDraft: boolean
  /** `APPROVED`, `CHANGES_REQUESTED`, `REVIEW_REQUIRED` or empty. */
  reviewDecision: string
  autoMerge: boolean
  updatedAt: string
}

export type GroupId = 'waiting' | 'working' | 'ready' | 'landing' | 'idle' | 'resolved'

export const GROUPS: readonly { id: GroupId; label: string }[] = [
  { id: 'waiting', label: 'Needs you' },
  { id: 'working', label: 'Working' },
  { id: 'ready', label: 'Ready for review' },
  { id: 'landing', label: 'Merging' },
  { id: 'idle', label: 'Idle' },
  { id: 'resolved', label: 'Resolved' }
]

export type ThreadInput = {
  workspaceId: string
  name: string
  branch: string | null
  status?: { state: WorkspaceStatusState; lastActivityAt: number | null } | null
  agents: readonly AgentInfo[]
  pr: PullRequestInfo | null
}

export type Thread = ThreadInput & {
  group: GroupId
  summary: string
  /** Latest activity of the workspace or any of its agents, ms since the epoch; null when unknown. */
  activeAt: number | null
  /** When its current run began: the earliest state change of an agent still at work. */
  startedAt: number | null
}

export type PrStatus =
  | { kind: 'ok' }
  | { kind: 'unavailable'; reason: string }

export type OverviewSnapshot =
  | { kind: 'no-workspace'; message: string }
  | { kind: 'disabled'; projectName: string; message: string }
  | {
      kind: 'project'
      projectName: string
      groups: { id: GroupId; label: string; threads: Thread[] }[]
      /** Finished threads whose workspace is gone, newest first. */
      history: HistoryEntry[]
      /** `owner/name` from the project's pull requests, when GitHub answered with any. */
      repo: string | null
      prStatus: PrStatus
      updatedAt: number
    }
  | {
      /** The focused workspace runs on another Orca host; its Project Brain, if any, runs there. */
      kind: 'remote'
      projectName: string
      host: { kind: 'server' | 'ssh' | 'wsl'; hostId: string; name: string | null }
      message: string
      /** What to do on the server; empty for hosts Project Brain does not serve yet. */
      steps: readonly string[]
      /** The project's workspaces on that host, by state, as Orca reports them (no pull requests). */
      groups: { id: GroupId; label: string; threads: Thread[] }[]
      updatedAt: number
    }

/** A finished thread kept after its workspace was removed. */
export type HistoryEntry = {
  workspaceId: string
  name: string
  branch: string | null
  prNumber: number
  prUrl: string
  prState: Exclude<PullRequestState, 'OPEN'>
  /** When the pull request last changed, else when the plugin first saw it resolved; ms since the epoch. */
  closedAt: number
}

/** Older entries are dropped past this many. */
export const HISTORY_LIMIT = 200

/** `history` plus the resolved `threads` it lacks, newest first and capped; null when nothing was added. */
export const recordHistory = (
  history: readonly HistoryEntry[],
  threads: readonly ThreadInput[],
  at: number
): HistoryEntry[] | null => {
  const key = (workspaceId: string, prNumber: number): string => `${workspaceId}#${prNumber}`
  const known = new Set(history.map((entry) => key(entry.workspaceId, entry.prNumber)))
  const added: HistoryEntry[] = []
  for (const thread of threads) {
    const pr = thread.pr
    if (!pr || pr.state === 'OPEN' || known.has(key(thread.workspaceId, pr.number))) continue
    known.add(key(thread.workspaceId, pr.number))
    added.push({
      workspaceId: thread.workspaceId,
      name: thread.name,
      branch: thread.branch,
      prNumber: pr.number,
      prUrl: pr.url,
      prState: pr.state,
      closedAt: Date.parse(pr.updatedAt) || at
    })
  }
  if (added.length === 0) return null
  return [...added, ...history].sort((a, b) => b.closedAt - a.closedAt).slice(0, HISTORY_LIMIT)
}

const needsPerson = (state: AgentState): boolean => state === 'blocked' || state === 'waiting'

/** Orca marks the workspace `done`, or it has agents and every one of them is done. */
const isFinished = (thread: ThreadInput): boolean =>
  thread.status?.state === 'done' ||
  (thread.agents.length > 0 && thread.agents.every((agent) => agent.state === 'done'))

/**
 * Agents first, because they say what is happening now: one that needs a person puts the
 * workspace in Needs you, one at work in Working. Then the pull request: merged or closed is
 * Resolved, approved or set to auto-merge is Merging, any other open non-draft one is Ready for
 * review. With no pull request, finished work (Orca's `done` status, or every agent done) is
 * Resolved. Everything else (no PR, a draft, no agents) is Idle.
 */
export const classify = (thread: ThreadInput): GroupId => {
  const status = thread.status?.state
  if (thread.agents.some((agent) => needsPerson(agent.state)) || status === 'permission') {
    return 'waiting'
  }
  if (thread.agents.some((agent) => agent.state === 'working') || status === 'working') {
    return 'working'
  }
  const pr = thread.pr
  if (pr && pr.state !== 'OPEN') return 'resolved'
  if (pr && !pr.isDraft) {
    return pr.reviewDecision === 'APPROVED' || pr.autoMerge ? 'landing' : 'ready'
  }
  if (!pr && isFinished(thread)) return 'resolved'
  return 'idle'
}

const agentLabel = (agent: AgentInfo): string => agent.title || agent.agent || 'Agent'

const STATE_WORDS: Record<AgentState, string> = {
  blocked: 'needs you',
  waiting: 'needs you',
  working: 'working',
  done: 'done'
}

const prLabel = (pr: PullRequestInfo): string => {
  if (pr.state === 'MERGED') return `PR #${pr.number} merged`
  if (pr.state === 'CLOSED') return `PR #${pr.number} closed`
  if (pr.isDraft) return `PR #${pr.number} draft`
  if (pr.autoMerge) return `PR #${pr.number} auto-merge on`
  if (pr.reviewDecision === 'APPROVED') return `PR #${pr.number} approved`
  if (pr.reviewDecision === 'CHANGES_REQUESTED') return `PR #${pr.number} changes requested`
  return `PR #${pr.number} open`
}

/** One line under the workspace name: what its agents do and where its pull request stands. */
export const summarize = (thread: ThreadInput, group: GroupId): string => {
  const parts: string[] = []
  const urgent = thread.agents.filter((agent) =>
    group === 'waiting' ? needsPerson(agent.state) : group === 'working' && agent.state === 'working'
  )
  const [first] = urgent
  if (first && urgent.length === 1) parts.push(`${agentLabel(first)} ${STATE_WORDS[first.state]}`)
  if (first && urgent.length > 1) {
    parts.push(`${urgent.length} agents ${first.state === 'working' ? 'working' : 'need you'}`)
  }
  if (!first && group === 'waiting') parts.push('An agent needs you')
  if (!first && group === 'working') parts.push('Agent working')
  if (thread.pr) parts.push(prLabel(thread.pr))
  if (parts.length === 0) parts.push(thread.branch ? `On ${thread.branch}` : 'No pull request')
  return parts.join(' · ')
}

const lastActivity = (thread: ThreadInput): number => {
  const fromAgents = thread.agents.map((agent) => agent.since ?? 0)
  return Math.max(thread.status?.lastActivityAt ?? 0, ...fromAgents, 0)
}

const runStart = (thread: ThreadInput): number | null => {
  const busy = thread.agents.filter((agent) => agent.state !== 'done' && agent.since)
  return busy.length ? Math.min(...busy.map((agent) => agent.since!)) : null
}

/** Every group in order, empty ones included; the most recently active workspace first. */
export const groupThreads = (
  inputs: readonly ThreadInput[]
): { id: GroupId; label: string; threads: Thread[] }[] => {
  const groups = GROUPS.map((group) => ({ ...group, threads: [] as Thread[] }))
  const byId = new Map(groups.map((group) => [group.id, group]))
  const sorted = [...inputs].sort((a, b) => lastActivity(b) - lastActivity(a))
  for (const input of sorted) {
    const group = classify(input)
    const activeAt = lastActivity(input) || null
    byId.get(group)!.threads.push({
      ...input,
      group,
      summary: summarize(input, group),
      activeAt,
      startedAt: runStart(input)
    })
  }
  return groups
}

/** The pull request a branch stands for: an open one if any, else the latest updated. */
export const pickPullRequest = (
  candidates: readonly PullRequestInfo[]
): PullRequestInfo | null => {
  if (candidates.length === 0) return null
  const open = candidates.find((pr) => pr.state === 'OPEN')
  if (open) return open
  return [...candidates].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]!
}

/** The colour each group, and each agent state, is drawn in: the dots, the bar and the counts. */
export const GROUP_TONES: Record<GroupId, 'warning' | 'accent' | 'success' | 'neutral'> = {
  waiting: 'warning',
  working: 'accent',
  ready: 'success',
  landing: 'success',
  idle: 'neutral',
  resolved: 'neutral'
}

export const AGENT_TONES: Record<AgentState, 'warning' | 'accent' | 'neutral'> = {
  blocked: 'warning',
  waiting: 'warning',
  working: 'accent',
  done: 'neutral'
}

/** `owner/name` from a GitHub pull request URL, or null for anything else. */
export const repoFromUrl = (url: string): string | null => {
  const match = /^https:\/\/[^/]+\/([^/]+\/[^/]+)\/pull\/\d+/.exec(url)
  return match ? match[1]! : null
}

export type ProgressSummary = {
  total: number
  resolved: number
  /** Whole percent of threads resolved. */
  percent: number
  /** Each non-empty group's share of all threads, in group order; the shares add up to 100. */
  segments: { id: GroupId; label: string; count: number; share: number }[]
  workingAgents: number
  waitingAgents: number
}

/** The strip above the groups: how far the project is, and what its agents are doing now. */
export const summarizeProgress = (
  groups: readonly { id: GroupId; label: string; threads: readonly Thread[] }[],
  /** Finished threads whose workspace is gone; they count as resolved. */
  history = 0
): ProgressSummary => {
  const sized = groups.map((group) => ({
    ...group,
    size: group.threads.length + (group.id === 'resolved' ? history : 0)
  }))
  const total = sized.reduce((sum, group) => sum + group.size, 0)
  const resolved = sized.find((group) => group.id === 'resolved')?.size ?? 0
  const filled = sized.filter((group) => group.size > 0)
  const shares = filled.map((group) => Math.floor((group.size / Math.max(total, 1)) * 100))
  // Hand the rounding leftover to the largest group, so the bar always fills its width.
  const leftover = 100 - shares.reduce((sum, share) => sum + share, 0)
  if (filled.length > 0) {
    const largest = shares.indexOf(Math.max(...shares))
    shares[largest]! += leftover
  }
  const agents = groups.flatMap((group) => group.threads.flatMap((thread) => thread.agents))
  return {
    total,
    resolved,
    percent: total ? Math.round((resolved / total) * 100) : 0,
    segments: filled.map((group, index) => ({
      id: group.id,
      label: group.label,
      count: group.size,
      share: shares[index]!
    })),
    workingAgents: agents.filter((agent) => agent.state === 'working').length,
    waitingAgents: agents.filter((agent) => needsPerson(agent.state)).length
  }
}

const SEARCHED = (thread: Thread): string =>
  [thread.name, thread.branch, thread.summary, thread.pr ? `#${thread.pr.number} ${thread.pr.title}` : '']
    .concat(thread.agents.map((agent) => `${agent.title ?? ''} ${agent.agent ?? ''}`))
    .join(' ')
    .toLowerCase()

/** Threads whose name, branch, summary, pull request or agents contain every word of `query`. */
export const filterThreads = <G extends { threads: readonly Thread[] }>(
  groups: readonly G[],
  query: string
): G[] => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return [...groups]
  return groups.map((group) => ({
    ...group,
    threads: group.threads.filter((thread) => {
      const text = SEARCHED(thread)
      return words.every((word) => text.includes(word))
    })
  }))
}

/** Coordinator agents from a worker answer; anything but a list counts as none. */
export const asAgentList = (value: unknown): { id: string; name: string; default: boolean }[] => (Array.isArray(value) ? value : [])
