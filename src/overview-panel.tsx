// The Threads view: the focused project's workspaces as a timeline, grouped into Waiting on you /
// Working / Ready for review / Landing / Idle / Resolved. A strip on top shows how far the project
// is and what its agents do now; each thread shows its repo and branch, its agents and its pull
// request, and opens into details. The worker sends a new snapshot whenever an agent changes state.
// The Projects panel mounts `OverviewTab` and calls `setupOverview` from its own `setup`.
import {
  atom,
  Box,
  Button,
  Callout,
  Collapsible,
  EmptyState,
  IconButton,
  Input,
  Link,
  on,
  plugin,
  read,
  RelativeTime,
  Row,
  set,
  Skeleton,
  Stack,
  Text,
  type PanelContext
} from 'orca'
import type { OrcaNode, Tone } from 'orca'
import './overview-protocol'
import {
  AGENT_TONES,
  filterThreads,
  GROUP_TONES,
  summarizeProgress,
  type AgentInfo,
  type AgentState,
  type GroupId,
  type OverviewSnapshot,
  type PullRequestInfo,
  type Thread
} from './overview'

const snapshot = atom<OverviewSnapshot | null>(null)
const loading = atom(false)
const failure = atom<string | null>(null)
const query = atom('')
const expanded = atom<string | null>(null)

/** Groups that start folded: they hold what needs nobody right now. */
const FOLDED: ReadonlySet<GroupId> = new Set(['resolved'])

const STATE_WORDS: Record<AgentState, string> = {
  blocked: 'needs you',
  waiting: 'needs you',
  working: 'working…',
  done: 'done'
}

let latestLoad = 0

async function load(fresh = false): Promise<void> {
  const ticket = ++latestLoad
  set(loading, true)
  try {
    const next = await plugin.request('overview.get', { fresh })
    if (ticket !== latestLoad) return
    set(snapshot, next)
    set(failure, null)
  } catch (error) {
    if (ticket !== latestLoad) return
    set(failure, error instanceof Error ? error.message : String(error))
  } finally {
    if (ticket === latestLoad) set(loading, false)
  }
}

function openWorkspace(workspaceId: string): void {
  void plugin.request('overview.open', { workspaceId }).catch((error: unknown) => {
    set(failure, `Could not open the workspace: ${error instanceof Error ? error.message : String(error)}`)
  })
}

const toggle = (workspaceId: string): void =>
  set(expanded, read(expanded) === workspaceId ? null : workspaceId)

/** Call from the panel's `setup`: loads once and follows agents and the focused workspace. */
export function setupOverview(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('overview.changed', (next) => set(snapshot, next)),
    // Fires once on subscribe with the current workspace, then on every focus change.
    on('workspace.changed', () => {
      set(expanded, null)
      void load()
    })
  )
  void load()
}

/** A small round mark in a tone: the state of a thread, an agent or a group. */
function Dot({ tone }: { tone: Tone }) {
  return <Box width={8} height={8} radius="full" background={tone} border={tone} shrink={false} />
}

/** A pill with one short label, like the repo and branch tags in Orca's own lists. */
function Chip({ children, tone }: { children?: OrcaNode; tone?: Tone }) {
  return (
    <Box border={tone ?? true} radius="full" paddingX="sm" shrink={false}>
      <Text size="xs" tone={tone} muted={!tone} truncate>
        {children}
      </Text>
    </Box>
  )
}

const prWord = (pr: PullRequestInfo): string => {
  if (pr.state === 'MERGED') return 'merged'
  if (pr.state === 'CLOSED') return 'closed'
  if (pr.isDraft) return 'draft'
  if (pr.autoMerge) return 'auto-merge'
  if (pr.reviewDecision === 'APPROVED') return 'approved'
  if (pr.reviewDecision === 'CHANGES_REQUESTED') return 'changes'
  return 'open'
}

const prTone = (pr: PullRequestInfo): Tone => {
  if (pr.state === 'MERGED') return 'accent'
  if (pr.state === 'CLOSED') return 'neutral'
  if (pr.reviewDecision === 'CHANGES_REQUESTED') return 'warning'
  return pr.isDraft ? 'neutral' : 'success'
}

function PullRequestChip({ pr }: { pr: PullRequestInfo }) {
  return (
    <Box border={prTone(pr)} radius="full" paddingX="sm" shrink={false}>
      <Link href={pr.url}>
        <Text size="xs" tone={prTone(pr)}>{`#${pr.number} ${prWord(pr)}`}</Text>
      </Link>
    </Box>
  )
}

const agentName = (agent: AgentInfo): string => agent.agent || 'agent'

/** The agent a thread is about right now: one that needs a person, then one at work, then any. */
const leadAgent = (thread: Thread): AgentInfo | undefined =>
  thread.agents.find((agent) => agent.state === 'blocked' || agent.state === 'waiting') ??
  thread.agents.find((agent) => agent.state === 'working') ??
  thread.agents[0]

/** Progress across all threads, one coloured segment per group, and who is at work now. */
function ProgressStrip({ current }: { current: Extract<OverviewSnapshot, { kind: 'project' }> }) {
  const progress = summarizeProgress(current.groups)
  if (progress.total === 0) return null
  const live = [
    progress.waitingAgents ? `${progress.waitingAgents} waiting on you` : null,
    progress.workingAgents
      ? `${progress.workingAgents} ${progress.workingAgents === 1 ? 'agent' : 'agents'} working`
      : null
  ].filter(Boolean)
  return (
    <Stack gap="xs">
      <Row justify="between" align="center" gap="sm">
        <Text size="xs" muted>
          {`${progress.resolved} of ${progress.total} resolved · ${progress.percent}%`}
        </Text>
        <Row gap="sm" align="center">
          {progress.segments.map((segment) => (
            <Row key={segment.id} gap="xs" align="center">
              <Dot tone={GROUP_TONES[segment.id]} />
              <Text size="xs" muted>
                {segment.count}
              </Text>
            </Row>
          ))}
        </Row>
      </Row>
      <Box direction="row" gap="xs" height={4}>
        {progress.segments.map((segment) => (
          <Box
            key={segment.id}
            width={`${segment.share}%`}
            height={4}
            radius="full"
            background={GROUP_TONES[segment.id]}
            border={GROUP_TONES[segment.id]}
          />
        ))}
      </Box>
      <Row gap="xs" align="center">
        <Dot tone={live.length ? (progress.waitingAgents ? 'warning' : 'accent') : 'neutral'} />
        <Text size="xs" muted truncate>
          {[live.length ? live.join(' · ') : 'No agent at work', current.repo ?? current.projectName].join(' · ')}
        </Text>
      </Row>
    </Stack>
  )
}

/** Opened under a thread: when it ran, every agent with its state, and the ways out. */
function ThreadDetails({ thread }: { thread: Thread }) {
  return (
    <Box border radius="md" padding="sm" gap="sm" background="card">
      {thread.startedAt ? (
        <Text size="xs" muted>
          Running for <RelativeTime at={thread.startedAt} format="duration" />
        </Text>
      ) : thread.activeAt ? (
        <Text size="xs" muted>
          Last active <RelativeTime at={thread.activeAt} />
        </Text>
      ) : null}
      <Stack gap="xs">
        <Text size="xs" weight="semibold" muted>
          {thread.agents.length === 1 ? 'AGENT' : `AGENTS · ${thread.agents.length}`}
        </Text>
        {thread.agents.length === 0 ? (
          <Text size="sm" muted>
            No agent in this workspace now.
          </Text>
        ) : (
          thread.agents.map((agent) => (
            <Row key={agent.key} gap="xs" align="center">
              <Dot tone={AGENT_TONES[agent.state]} />
              <Text size="sm" weight="medium">
                {agentName(agent)}
              </Text>
              <Box grow minWidth={0}>
                <Text size="sm" muted truncate>
                  {agent.title ?? ''}
                </Text>
              </Box>
              <Text size="xs" tone={AGENT_TONES[agent.state]} muted={agent.state === 'done'}>
                {STATE_WORDS[agent.state]}
              </Text>
            </Row>
          ))
        )}
      </Stack>
      {thread.pr ? (
        <Stack gap="xs">
          <Text size="xs" weight="semibold" muted>
            PULL REQUEST
          </Text>
          <Link href={thread.pr.url}>
            <Text size="sm">{`#${thread.pr.number} ${thread.pr.title}`}</Text>
          </Link>
        </Stack>
      ) : null}
      <Row justify="start">
        <Button size="sm" variant="outline" icon="open-external" onPress={() => openWorkspace(thread.workspaceId)}>
          Open workspace
        </Button>
      </Row>
    </Box>
  )
}

/** One thread on the timeline: when, a state dot on the rail, then title, tags and summary. */
function ThreadRow({ thread, repo, last }: { thread: Thread; repo: string | null; last: boolean }) {
  const open = read(expanded) === thread.workspaceId
  const lead = leadAgent(thread)
  const tone = GROUP_TONES[thread.group]
  return (
    <Box direction="row" gap="sm" align="stretch">
      <Box width={30} shrink={false} paddingY="none">
        <Text size="xs" muted>
          {thread.activeAt ? <RelativeTime at={thread.activeAt} format="duration" /> : '–'}
        </Text>
      </Box>
      <Box width={8} shrink={false} align="center" gap="xs" paddingY="xs">
        <Dot tone={tone} />
        {last ? null : <Box width={1} grow background="neutral" border />}
      </Box>
      <Box grow minWidth={0} gap="xs" paddingY="none" margin="none">
        <Row justify="between" align="center" gap="xs">
          <Box grow minWidth={0}>
            <Link onPress={() => toggle(thread.workspaceId)}>
              <Text weight="semibold" truncate>
                {thread.name}
              </Text>
            </Link>
          </Box>
          <IconButton
            icon={open ? 'collapse' : 'expand'}
            label={open ? 'Hide details' : 'Show details'}
            size="xs"
            variant="ghost"
            onPress={() => toggle(thread.workspaceId)}
          />
        </Row>
        <Row gap="xs" wrap>
          {repo ? <Chip>{repo}</Chip> : null}
          {thread.branch ? <Chip>{thread.branch}</Chip> : null}
          {thread.pr ? <PullRequestChip pr={thread.pr} /> : null}
        </Row>
        <Row gap="xs" align="center">
          <Box grow minWidth={0}>
            <Text size="xs" muted truncate>
              {lead ? `${agentName(lead)} · ${thread.summary}` : thread.summary}
            </Text>
          </Box>
          {lead && lead.state !== 'done' ? (
            <Text size="xs" tone={AGENT_TONES[lead.state]}>
              {STATE_WORDS[lead.state]}
            </Text>
          ) : null}
        </Row>
        {open ? <ThreadDetails thread={thread} /> : null}
        {last ? null : <Box height={6} />}
      </Box>
    </Box>
  )
}

export function OverviewTab() {
  const current = read(snapshot)
  const error = read(failure)
  const busy = read(loading)

  if (!current) {
    return error ? (
      <Callout tone="danger" title="Threads are unavailable" icon="error">
        <Text>{error}</Text>
      </Callout>
    ) : (
      <Skeleton lines={4} label="Loading threads" />
    )
  }
  if (current.kind === 'no-workspace') {
    return <EmptyState title="No project" description={current.message} icon="layers" />
  }
  if (current.kind === 'disabled') {
    return <EmptyState title={current.projectName} description={current.message} icon="layers" />
  }

  const search = read(query)
  const all = current.groups.filter((group) => group.threads.length > 0)
  const groups = filterThreads(all, search).filter((group) => group.threads.length > 0)
  return (
    <Stack gap="md">
      <ProgressStrip current={current} />
      <Row gap="xs" align="center">
        <Box grow>
          <Input
            label="Search threads"
            labelHidden
            type="search"
            placeholder="Search threads"
            value={search}
            onChange={(value) => set(query, value)}
          />
        </Box>
        <IconButton
          icon="refresh"
          label="Refresh"
          tooltip="Read agents and pull requests again"
          size="sm"
          variant="ghost"
          disabled={busy}
          onPress={() => void load(true)}
        />
      </Row>
      {error ? (
        <Callout tone="danger" icon="error">
          <Text>{error}</Text>
        </Callout>
      ) : null}
      {current.prStatus.kind === 'unavailable' ? (
        <Text size="xs" muted>
          {current.prStatus.reason}
        </Text>
      ) : null}
      {all.length === 0 ? (
        <EmptyState
          title="No threads yet"
          description="Workspaces of this project show up here with their agents and pull requests."
          icon="layers"
        />
      ) : groups.length === 0 ? (
        <Text size="sm" muted>
          {`No thread matches “${search}”.`}
        </Text>
      ) : (
        groups.map((group) => (
          <Collapsible
            key={group.id}
            title={`${group.label} · ${group.threads.length}`}
            defaultOpen={search.trim() !== '' || !FOLDED.has(group.id)}
          >
            <Stack gap="none">
              {group.threads.map((thread, index) => (
                <ThreadRow
                  key={thread.workspaceId}
                  thread={thread}
                  repo={current.repo}
                  last={index === group.threads.length - 1}
                />
              ))}
            </Stack>
          </Collapsible>
        ))
      )}
      <Text size="xs" muted>
        Updated <RelativeTime at={current.updatedAt} />
      </Text>
    </Stack>
  )
}
