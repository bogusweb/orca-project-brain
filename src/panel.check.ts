// Scenarios for `orca plugin check` and `orca plugin shot . --scenario <name>`: the panel with a
// believable project, so the store screenshots and visual checks need no live workspaces.
import { defineCheck, type CheckScenario } from 'orca/testing'
import { groupThreads, type AgentInfo, type PullRequestInfo, type ThreadInput } from './overview.ts'
import type { PanelState } from './protocol.ts'

const now = Date.now()
const min = 60_000
const REPO = 'https://github.com/acme/storefront/pull/'

const agent = (key: string, name: string, title: string, state: AgentInfo['state'], ago: number): AgentInfo => ({
  key,
  agent: name,
  title,
  state,
  since: now - ago * min
})

const pr = (number: number, title: string, extra: Partial<PullRequestInfo> = {}): PullRequestInfo => ({
  number,
  title,
  url: `${REPO}${number}`,
  state: 'OPEN',
  isDraft: false,
  reviewDecision: '',
  autoMerge: false,
  updatedAt: new Date(now).toISOString(),
  ...extra
})

const thread = (id: string, name: string, branch: string, extra: Partial<ThreadInput> = {}): ThreadInput => ({
  workspaceId: id,
  name,
  branch,
  agents: [],
  pr: null,
  ...extra
})

const threads: ThreadInput[] = [
  thread('checkout', 'Retry payments with backoff', 'feat/payment-retry', {
    agents: [agent('t1', 'claude', 'Asks before changing the schema', 'blocked', 4)],
    pr: pr(142, 'Retry failed payments with backoff')
  }),
  thread('dark', 'Ship dark mode for the dashboard', 'feat/dark-mode', {
    agents: [
      agent('t2', 'claude', 'Theme tokens for every view', 'working', 12),
      agent('t3', 'codex', 'Wrote the visual tests', 'done', 30)
    ]
  }),
  thread('search', 'Add search to the docs', 'feat/docs-search', {
    agents: [agent('t4', 'opencode', 'Indexes the docs pages', 'working', 7)],
    pr: pr(145, 'Docs search', { isDraft: true })
  }),
  thread('avatar', 'Fix the avatar upload on Safari', 'fix/avatar-safari', {
    agents: [agent('t5', 'codex', 'Safari upload fix', 'done', 35)],
    pr: pr(139, 'Fix avatar upload on Safari')
  }),
  thread('charts', 'Lazy-load the dashboard charts', 'perf/charts', {
    agents: [agent('t6', 'claude', 'Lazy charts', 'done', 70)],
    pr: pr(137, 'Lazy-load dashboard charts', { reviewDecision: 'APPROVED', autoMerge: true })
  }),
  thread('vitest', 'Pin Vitest until the spy fix lands', 'chore/pin-vitest', {
    status: { state: 'inactive', lastActivityAt: now - 190 * min }
  }),
  thread('guide', 'Write the getting-started guide', 'docs/getting-started', {
    agents: [agent('t7', 'claude', 'First draft', 'done', 26 * 60)],
    pr: pr(131, 'Getting-started guide', { isDraft: true })
  }),
  thread('flaky', 'Fix flaky checkout tests', 'fix/flaky-checkout', {
    pr: pr(128, 'Fix flaky checkout tests', { state: 'MERGED' })
  }),
  thread('rate', 'Rate-limit public endpoints', 'feat/rate-limit', {
    pr: pr(124, 'Rate-limit public endpoints', { state: 'MERGED' })
  })
]

const project: PanelState = {
  project: {
    projectId: 'storefront',
    name: 'storefront',
    enabled: true,
    enabledBy: 'local',
    goal: 'A fast storefront that ships every week',
    homePath: '/Users/me/.orca-projects/storefront',
    instructionsPath: '/Users/me/.orca-projects/storefront/INSTRUCTIONS.md',
    instructionsLength: 6_420,
    coordinatorAgent: 'claude',
    bot: { workspaceId: 'storefront-bot', name: 'Storefront bot', path: '/Users/me/bots/storefront' },
    notes: [
      { name: 'api-conventions', title: 'API conventions', description: 'REST paths, errors and pagination', updated: new Date(now - 2 * 3_600_000).toISOString() },
      { name: 'release-process', title: 'Release process', description: 'Tag, changelog and the Friday train', updated: new Date(now - 26 * 3_600_000).toISOString() },
      { name: 'design-tokens', title: 'Design tokens', description: 'Where colours and spacing live', updated: new Date(now - 50 * 3_600_000).toISOString() }
    ],
    imports: [],
    inboxPath: '/Users/me/.orca-projects/inbox'
  }
}

const requests = {
  'project.state': project,
  'overview.get': {
    kind: 'project' as const,
    projectName: 'storefront',
    groups: groupThreads(threads),
    repo: 'acme/storefront',
    prStatus: { kind: 'ok' as const },
    updatedAt: now - min
  }
}

const base: CheckScenario = { requests }

export default defineCheck({
  threads: base,
  details: { ...base, persisted: { workspace: { 'overview.expanded': 'dark' } } },
  context: { ...base, persisted: { workspace: { 'projects.tab': 'context' } } },
  memory: { ...base, persisted: { workspace: { 'projects.tab': 'memory' } } },
  off: {
    requests: { ...requests, 'project.state': { project: { ...project.project!, enabled: false } } }
  },
  light: { ...base, theme: 'light' }
})
