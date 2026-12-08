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
  { id: 'waiting', label: 'Waiting on you' },
  { id: 'working', label: 'Working' },
  { id: 'ready', label: 'Ready for review' },
  { id: 'landing', label: 'Landing' },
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

export type Thread = ThreadInput & { group: GroupId; summary: string }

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
      prStatus: PrStatus
      updatedAt: number
    }

const needsPerson = (state: AgentState): boolean => state === 'blocked' || state === 'waiting'

/**
 * Agents first, because they say what is happening now: one that needs a person puts the
 * workspace in Waiting on you, one at work in Working. Then the pull request: merged or closed is
 * Resolved, approved or set to auto-merge is Landing, any other open non-draft one is Ready for
 * review. Everything else (no PR, a draft, finished agents) is Idle.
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
  if (first && urgent.length > 1) parts.push(`${urgent.length} agents ${STATE_WORDS[first.state]}`)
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

/** Every group in order, empty ones included; the most recently active workspace first. */
export const groupThreads = (
  inputs: readonly ThreadInput[]
): { id: GroupId; label: string; threads: Thread[] }[] => {
  const groups = GROUPS.map((group) => ({ ...group, threads: [] as Thread[] }))
  const byId = new Map(groups.map((group) => [group.id, group]))
  const sorted = [...inputs].sort((a, b) => lastActivity(b) - lastActivity(a))
  for (const input of sorted) {
    const group = classify(input)
    byId.get(group)!.threads.push({ ...input, group, summary: summarize(input, group) })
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
