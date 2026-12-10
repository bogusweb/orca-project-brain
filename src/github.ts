// Pull request state for the Overview, read with the GitHub CLI the person already signed in to.
// One `gh pr list` per project, cached briefly, so a busy panel does not spend their rate limit.

import { execFile } from 'node:child_process'
import { pickPullRequest, type PullRequestInfo, type PullRequestState } from './overview.ts'

const GH_TIMEOUT_MS = 15_000
const CACHE_TTL_MS = 60_000
const PR_LIMIT = 100
const FIELDS = 'number,title,url,state,isDraft,reviewDecision,autoMergeRequest,headRefName,updatedAt'

export type GhRunner = (args: readonly string[], cwd: string) => Promise<string>

export type BranchPullRequests =
  | { kind: 'ok'; byBranch: Map<string, PullRequestInfo> }
  | { kind: 'unavailable'; reason: string }

type GhRow = {
  number: number
  title: string
  url: string
  state: string
  isDraft?: boolean
  reviewDecision?: string | null
  autoMergeRequest?: unknown
  headRefName: string
  updatedAt?: string
}

export const runGh: GhRunner = (args, cwd) =>
  new Promise((resolve, reject) => {
    execFile(
      'gh',
      [...args],
      { cwd, timeout: GH_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          const code = (error as NodeJS.ErrnoException).code
          const detail = String(stderr || error.message).trim().split('\n')[0]
          reject(Object.assign(new Error(detail || 'gh failed'), { code }))
          return
        }
        resolve(stdout)
      }
    )
  })

const STATES = new Set<PullRequestState>(['OPEN', 'CLOSED', 'MERGED'])

/** Parses `gh pr list --json` output into the best pull request per head branch. */
export const parsePullRequests = (json: string): Map<string, PullRequestInfo> => {
  const rows = JSON.parse(json) as GhRow[]
  const candidates = new Map<string, PullRequestInfo[]>()
  for (const row of Array.isArray(rows) ? rows : []) {
    const state = String(row.state).toUpperCase() as PullRequestState
    if (!row.headRefName || !STATES.has(state)) continue
    const info: PullRequestInfo = {
      number: row.number,
      title: row.title,
      url: row.url,
      state,
      isDraft: row.isDraft === true,
      reviewDecision: row.reviewDecision ?? '',
      autoMerge: row.autoMergeRequest != null,
      updatedAt: row.updatedAt ?? ''
    }
    const list = candidates.get(row.headRefName) ?? []
    list.push(info)
    candidates.set(row.headRefName, list)
  }
  const byBranch = new Map<string, PullRequestInfo>()
  for (const [branch, list] of candidates) {
    const best = pickPullRequest(list)
    if (best) byBranch.set(branch, best)
  }
  return byBranch
}

const describeFailure = (error: unknown): string => {
  const code = (error as { code?: unknown })?.code
  if (code === 'ENOENT') return 'Install the GitHub CLI (gh) to see pull requests.'
  const message = error instanceof Error ? error.message : String(error)
  if (/auth login|not logged/i.test(message)) return 'Run "gh auth login" to see pull requests.'
  if (/no git remotes|not a git repository|none of the git remotes/i.test(message)) {
    return 'This project has no GitHub remote.'
  }
  return `GitHub CLI failed: ${message}`
}

export type PullRequestSource = {
  /** Pull requests of the repository at `root`, from the cache when it is fresh. */
  forProject(root: string, options?: { fresh?: boolean }): Promise<BranchPullRequests>
  /** The pull request of one branch, wherever it is in the repository's history; null when none. */
  forBranch?(root: string, branch: string): Promise<PullRequestInfo | null>
  /** Forget `root`'s cached answer, so the next read asks GitHub. */
  invalidate(root: string): void
}

export const createPullRequestSource = (
  run: GhRunner = runGh,
  now: () => number = Date.now
): PullRequestSource => {
  const cache = new Map<string, { at: number; value: BranchPullRequests }>()
  const inFlight = new Map<string, Promise<BranchPullRequests>>()

  const fetchProject = async (root: string): Promise<BranchPullRequests> => {
    try {
      const out = await run(
        ['pr', 'list', '--state', 'all', '--limit', String(PR_LIMIT), '--json', FIELDS],
        root
      )
      return { kind: 'ok', byBranch: parsePullRequests(out) }
    } catch (error) {
      return { kind: 'unavailable', reason: describeFailure(error) }
    }
  }

  return {
    forProject(root, options = {}) {
      const cached = cache.get(root)
      if (!options.fresh && cached && now() - cached.at < CACHE_TTL_MS) {
        return Promise.resolve(cached.value)
      }
      const pending = inFlight.get(root)
      if (pending) return pending
      const request = fetchProject(root)
        .then((value) => {
          cache.set(root, { at: now(), value })
          return value
        })
        .finally(() => inFlight.delete(root))
      inFlight.set(root, request)
      return request
    },
    async forBranch(root, branch) {
      const out = await run(['pr', 'list', '--state', 'all', '--head', branch, '--limit', '10', '--json', FIELDS], root)
      return parsePullRequests(out).get(branch) ?? null
    },
    invalidate(root) {
      cache.delete(root)
    }
  }
}
