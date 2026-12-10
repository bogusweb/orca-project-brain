// A believable project for the panel preview (scripts/preview/serve.mjs): the same storefront the
// store screenshots show, so they need no live workspaces. Scenarios pick a tab, a theme or a state.
import { groupThreads, type AgentInfo, type PullRequestInfo, type ThreadInput } from '../../src/overview.ts'
import type { PanelState } from '../../src/protocol.ts'
import { remoteReason, SERVER_STEPS } from '../../src/remote.ts'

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
  thread('review', 'Review PR 50', 'review-pr-50', {
    agents: [agent('t8', 'claude', 'Reviewed the PR', 'done', 9)],
    status: { state: 'done', lastActivityAt: now - 9 * min }
  }),
  thread('rate', 'Rate-limit public endpoints', 'feat/rate-limit', {
    pr: pr(124, 'Rate-limit public endpoints', { state: 'MERGED' })
  })
]

const INSTRUCTIONS = `# Project instructions: storefront

<!-- Every agent Orca starts in this project reads this file first. -->

## Communication
- Talk to the team in English: short, result first.
- Plugin text (UI, README, commits) is in English.

## What the team approved
- **Only a maintainer merges.** Open PRs, check CI.
- Release tags only on an explicit message.

## Repo rules
- Before a PR: \`npm test\`, \`tsc\`, \`orca plugin validate\`.
- No build step, no binaries.
`

// What a new project starts with (INSTRUCTIONS_TEMPLATE in src/home.ts).
const TEMPLATE = '# Project instructions\n\n<!-- Every agent Orca starts in this project reads this file first. Up to 16 000 characters. -->\n'

const project: PanelState = {
  project: {
    projectId: 'storefront',
    name: 'storefront',
    enabled: true,
    enabledBy: 'local',
    goal: 'A fast storefront that ships every week',
    homePath: '/Users/me/.orca-projects/storefront',
    instructionsPath: '/Users/me/.orca-projects/storefront/INSTRUCTIONS.md',
    instructionsLength: INSTRUCTIONS.length,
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
  'coordinator.agents': { agents: [{ id: 'claude', name: 'Claude Code', default: true }, { id: 'codex', name: 'Codex', default: false }], selected: 'claude' },
  'project.state': project,
  'instructions.read': { projectId: 'storefront', content: INSTRUCTIONS, mtimeMs: now - 2 * 3_600_000 },
  'overview.get': {
    kind: 'project' as const,
    projectName: 'storefront',
    groups: groupThreads(threads),
    history: [
      { workspaceId: 'old-1', name: 'Upgrade to React 19', branch: 'chore/react-19', prNumber: 120, prUrl: `${REPO}120`, prState: 'MERGED' as const, closedAt: now - 3 * 24 * 60 * min },
      { workspaceId: 'old-2', name: 'Cart totals rounding', branch: 'fix/cart-rounding', prNumber: 118, prUrl: `${REPO}118`, prState: 'MERGED' as const, closedAt: now - 5 * 24 * 60 * min },
      { workspaceId: 'old-3', name: 'Drop the legacy checkout', branch: 'chore/legacy-checkout', prNumber: 115, prUrl: `${REPO}115`, prState: 'CLOSED' as const, closedAt: now - 8 * 24 * 60 * min }
    ],
    repo: 'acme/storefront',
    prStatus: { kind: 'ok' as const },
    updatedAt: now - min
  }
}

const NOTE = `# API conventions

Every endpoint lives under \`/api/v1\`. Read this before adding one.

## Paths
- Plural nouns: \`/orders\`, \`/orders/:id\`
- No verbs in paths; use the HTTP method.

## Errors
Return \`{ "error": { "code", "message" } }\` with a 4xx or 5xx status. **Never** leak stack traces.

> Pagination: \`?cursor=\` and \`limit\` (max 100).
`

/** A click on a selector, text appended to the editor, or a panel event: what serve.mjs plays after load. */
export type Step = string | { type: string } | { emit: string }

export type Scenario = {
  requests: Record<string, unknown>
  /** Played in order once the page is up; a request named `name#2` answers that request's second call. */
  steps?: Step[]
  storage?: Record<string, unknown>
  theme?: 'dark' | 'light'
}

const off: PanelState = { project: { ...project.project!, enabled: false } }
const withImport: PanelState = {
  project: {
    ...project.project!,
    imports: [{ id: 'storefront-brain.zip', kind: 'zip', matches: true, name: 'storefront', notes: 8, files: 3, instructions: true, config: true }]
  }
}

/** A project with only its main checkout and no bot yet: what a fresh project looks like. */
const single = {
  ...requests,
  'project.state': { project: { ...project.project!, bot: null } },
  'overview.get': {
    kind: 'project' as const,
    projectName: 'storefront',
    groups: groupThreads([thread('main', 'main', 'main', { status: { state: 'inactive', lastActivityAt: now - 5 * min } })]),
    history: [],
    repo: null,
    prStatus: { kind: 'ok' as const },
    updatedAt: now
  }
}

/** A workspace on a paired Orca server: Project Brain runs there, this panel says so. */
const remote = {
  ...requests,
  'project.state': { project: null, reason: 'This workspace is not in a local project.' },
  'overview.get': {
    kind: 'remote' as const,
    projectName: 'storefront',
    host: { kind: 'server' as const, hostId: 'runtime:mac-mini', name: 'Mac mini' },
    message: remoteReason({ kind: 'server', hostId: 'runtime:mac-mini', name: 'Mac mini' }),
    steps: SERVER_STEPS,
    groups: groupThreads([
      thread('checkout', 'checkout', 'feat/checkout', {
        status: { state: 'working', lastActivityAt: now - 3 * min },
        agents: [{ key: 't1', title: 'Wire the payment step', agent: 'claude', state: 'working', since: now - 12 * min }]
      }),
      thread('main', 'main', 'main', { status: { state: 'inactive', lastActivityAt: now - 2 * 3_600_000 } })
    ]),
    updatedAt: now
  }
}

export const scenarios: Record<string, Scenario> = {
  remote: { requests: remote },
  single: { requests: single, storage: { expanded: 'main', extra: 'bot' } },
  threads: { requests },
  details: { requests, storage: { expanded: 'dark' } },
  setup: { requests, storage: { tab: 'setup' } },
  memory: { requests, storage: { tab: 'memory' } },
  note: {
    requests: { ...requests, 'memory.read': { ...project.project!.notes[0]!, content: NOTE } },
    storage: { tab: 'memory' },
    steps: ['[data-act="note"]']
  },
  instructionsView: { requests, storage: { tab: 'setup' }, steps: ['[data-act="view-instructions"]'] },
  instructionsEdit: {
    requests,
    storage: { tab: 'setup' },
    steps: ['[data-act="edit-instructions"]', { type: '\n- New: mockups go to the maintainer for acceptance first.' }]
  },
  // Over the limit, and the file changed on disk (the second read has a newer mtime).
  instructionsWarnings: {
    requests: { ...requests, 'instructions.read#2': { projectId: 'storefront', content: INSTRUCTIONS, mtimeMs: now } },
    storage: { tab: 'setup' },
    steps: ['[data-act="edit-instructions"]', { type: `\n${'Keep every answer short. '.repeat(700)}` }, { emit: 'project.changed' }]
  },
  instructionsDrop: {
    requests,
    storage: { tab: 'setup' },
    steps: ['[data-act="edit-instructions"]', { type: '\n- One more rule.' }, '[data-act="cancel-edit"]']
  },
  instructionsEmpty: {
    requests: {
      ...requests,
      'project.state': { project: { ...project.project!, instructionsLength: TEMPLATE.length } },
      'instructions.read': { projectId: 'storefront', content: TEMPLATE, mtimeMs: now - 2 * 3_600_000 }
    },
    storage: { tab: 'setup' }
  },
  bot: { requests, storage: { extra: 'bot' } },
  import: { requests: { ...requests, 'project.state': withImport } },
  off: { requests: { ...requests, 'project.state': off } },
  light: { requests, theme: 'light' }
}
