import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPullRequestSource, parsePullRequests } from '../src/github.ts'

const rows = JSON.stringify([
  { number: 5, title: 'Old try', url: 'u5', state: 'CLOSED', isDraft: false, reviewDecision: '', autoMergeRequest: null, headRefName: 'feat', updatedAt: '2026-12-01T00:00:00Z' },
  { number: 6, title: 'Overview', url: 'u6', state: 'OPEN', isDraft: false, reviewDecision: 'APPROVED', autoMergeRequest: { mergeMethod: 'SQUASH' }, headRefName: 'feat', updatedAt: '2026-12-02T00:00:00Z' },
  { number: 7, title: 'Docs', url: 'u7', state: 'MERGED', isDraft: false, reviewDecision: null, headRefName: 'docs' },
  { number: 8, title: 'Broken', url: 'u8', state: 'WEIRD', headRefName: 'x' }
])

test('parses gh output into one pull request per branch', () => {
  const byBranch = parsePullRequests(rows)
  assert.deepEqual([...byBranch.keys()].sort(), ['docs', 'feat'])
  const feat = byBranch.get('feat')!
  assert.equal(feat.number, 6)
  assert.equal(feat.autoMerge, true)
  assert.equal(feat.reviewDecision, 'APPROVED')
  assert.equal(byBranch.get('docs')!.reviewDecision, '')
})

test('caches per project and asks again when fresh or invalidated', async () => {
  let calls = 0
  let clock = 0
  const source = createPullRequestSource(async (args, cwd) => {
    calls += 1
    assert.equal(cwd, '/repo')
    assert.deepEqual(args.slice(0, 4), ['pr', 'list', '--state', 'all'])
    return rows
  }, () => clock)
  const [a, b] = await Promise.all([source.forProject('/repo'), source.forProject('/repo')])
  assert.equal(calls, 1)
  assert.equal(a, b)
  await source.forProject('/repo')
  assert.equal(calls, 1)
  clock = 61_000
  await source.forProject('/repo')
  assert.equal(calls, 2)
  await source.forProject('/repo', { fresh: true })
  assert.equal(calls, 3)
  source.invalidate('/repo')
  await source.forProject('/repo')
  assert.equal(calls, 4)
})

test('explains a missing or signed-out gh instead of failing', async () => {
  const missing = createPullRequestSource(async () => {
    throw Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' })
  })
  const result = await missing.forProject('/repo')
  assert.equal(result.kind, 'unavailable')
  assert.match(result.kind === 'unavailable' ? result.reason : '', /Install the GitHub CLI/)

  const signedOut = createPullRequestSource(async () => {
    throw new Error('To get started with GitHub CLI, please run:  gh auth login')
  })
  const out = await signedOut.forProject('/repo')
  assert.match(out.kind === 'unavailable' ? out.reason : '', /gh auth login/)
})
