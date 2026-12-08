// The Threads view: the focused project's workspaces in sections Waiting on you / Working /
// Ready for review / Landing / Idle / Resolved, each a coloured square, a count and its share of
// all threads, then one compact line per thread (state dot, name, branch, pull request, state mark).
// A thin segmented bar on top shows progress. A thread opens into its agents and pull request.
// The Projects panel mounts `OverviewTab` and calls `setupOverview` from its own `setup`.
import {
  atom,
  Box,
  Callout,
  EmptyState,
  IconButton,
  Input,
  Link,
  on,
  plugin,
  read,
  RelativeTime,
  Row,
  Separator,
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
  type Thread
} from './overview'

const snapshot = atom<OverviewSnapshot | null>(null)
const loading = atom(false)
const failure = atom<string | null>(null)
const query = atom('')
const expanded = atom<string | null>('overview.expanded', null, { persist: 'workspace' })
/** Groups the person folded or unfolded, kept per workspace. */
const folded = atom<Partial<Record<GroupId, boolean>>>('overview.groups', {}, { persist: 'workspace' })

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

/** A small solid mark in a tone: the state of a thread or an agent. Text, because a Box in a tone
 *  draws only a tinted outline. */
function Dot({ tone, size = 'sm' }: { tone: Tone; size?: 'xs' | 'sm' }) {
  return (
    <Text size={size} tone={tone === 'neutral' ? undefined : tone} muted={tone === 'neutral'}>
      ●
    </Text>
  )
}

/** The coloured square in front of a group's name. */
function Square({ tone }: { tone: Tone }) {
  return (
    <Text size="sm" tone={tone === 'neutral' ? undefined : tone} muted={tone === 'neutral'}>
      ■
    </Text>
  )
}

/** One character at the end of a row: ! needs you, ● running, R ready, A auto-merge, D draft, M merged. */
export const stateMark = (thread: Thread): string => {
  if (thread.group === 'waiting') return '!'
  if (thread.group === 'working') return '●'
  const pr = thread.pr
  if (!pr) return ''
  if (pr.state === 'MERGED') return 'M'
  if (pr.state === 'CLOSED') return 'C'
  if (pr.isDraft) return 'D'
  if (pr.autoMerge || pr.reviewDecision === 'APPROVED') return 'A'
  return 'R'
}

const agentName = (agent: AgentInfo): string => agent.agent || 'agent'

/** The agent a thread is about right now: one that needs a person, then one at work, then any. */
const leadAgent = (thread: Thread): AgentInfo | undefined =>
  thread.agents.find((agent) => agent.state === 'blocked' || agent.state === 'waiting') ??
  thread.agents.find((agent) => agent.state === 'working') ??
  thread.agents[0]

const toggleGroup = (id: GroupId, open: boolean): void =>
  set(folded, { ...read(folded), [id]: open })

/** A thin bar, one coloured segment per group, under how many threads are resolved. */
function ProgressStrip({ current }: { current: Extract<OverviewSnapshot, { kind: 'project' }> }) {
  const progress = summarizeProgress(current.groups)
  if (progress.total === 0) return null
  return (
    <Stack gap="xs">
      <Row justify="between" align="center" gap="sm">
        <Text size="xs" muted>
          {`${progress.resolved} of ${progress.total} resolved`}
        </Text>
        <Row gap="sm" align="center">
          {progress.waitingAgents ? (
            <Text size="xs" tone="warning">{`${progress.waitingAgents} needs you`}</Text>
          ) : null}
          {progress.workingAgents ? (
            <Text size="xs" tone="accent">{`${progress.workingAgents} running`}</Text>
          ) : null}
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
    </Stack>
  )
}

/** Opened under a thread, indented on a line: when it ran, its agents, its pull request. */
function ThreadDetails({ thread }: { thread: Thread }) {
  return (
    <Box direction="row" gap="sm">
      <Box width={16} shrink={false} />
      <Box width={1} background="neutral" border shrink={false} />
      <Box grow minWidth={0} gap="xs" paddingY="xs">
        {thread.startedAt ? (
          <Text size="xs" muted>
            Running for <RelativeTime at={thread.startedAt} format="duration" />
          </Text>
        ) : thread.activeAt ? (
          <Text size="xs" muted>
            Last active <RelativeTime at={thread.activeAt} />
          </Text>
        ) : null}
        <Text size="xs" muted weight="medium">
          AGENTS
        </Text>
        {thread.agents.length === 0 ? (
          <Text size="xs" muted>
            No agent in this workspace now.
          </Text>
        ) : (
          thread.agents.map((agent) => (
            <Row key={agent.key} gap="xs" align="center">
              <Dot tone={AGENT_TONES[agent.state]} size="xs" />
              <Text size="xs">{agentName(agent)}</Text>
              <Box grow minWidth={0}>
                <Text size="xs" muted truncate>
                  {agent.title ?? ''}
                </Text>
              </Box>
              <Text size="xs" tone={AGENT_TONES[agent.state]} muted={agent.state === 'done'}>
                {STATE_WORDS[agent.state]}
              </Text>
            </Row>
          ))
        )}
        {thread.pr ? (
          <>
            <Text size="xs" muted weight="medium">
              PULL REQUEST
            </Text>
            <Text size="xs" tone="accent">
              <Link href={thread.pr.url}>{`#${thread.pr.number} ${thread.pr.title}`}</Link>
            </Text>
          </>
        ) : null}
        <Text size="xs">
          <Link onPress={() => openWorkspace(thread.workspaceId)}>Open workspace</Link>
        </Text>
      </Box>
    </Box>
  )
}

/** One thread on one line: state dot, name, branch, pull request and a state mark. */
function ThreadRow({ thread }: { thread: Thread }) {
  const open = read(expanded) === thread.workspaceId
  const lead = leadAgent(thread)
  const tone = GROUP_TONES[thread.group]
  const active = thread.group === 'waiting' || thread.group === 'working'
  return (
    <Stack gap="none">
      <Row gap="sm" align="center">
        <Box width={16} shrink={false} />
        <Dot tone={tone} />
        <Box grow minWidth={0}>
          <Text size="sm" truncate>
            <Link onPress={() => toggle(thread.workspaceId)}>{thread.name}</Link>
          </Text>
        </Box>
        <Box shrink minWidth={0} maxWidth="30%">
          <Text size="xs" muted truncate>
            {thread.branch ?? ''}
          </Text>
        </Box>
        {thread.pr ? (
          <Box shrink={false}>
            <Text size="xs" muted>
              {`#${thread.pr.number}`}
            </Text>
          </Box>
        ) : thread.activeAt && !active ? (
          <Box shrink={false}>
            <Text size="xs" muted>
              <RelativeTime at={thread.activeAt} format="duration" />
            </Text>
          </Box>
        ) : null}
        <Box width={12} shrink={false}>
          <Text size="xs" tone={tone === 'neutral' ? undefined : tone} muted={tone === 'neutral'}>
            {stateMark(thread)}
          </Text>
        </Box>
      </Row>
      {active && lead && !open ? (
        <Row gap="sm">
          <Box width={36} shrink={false} />
          <Box grow minWidth={0}>
            <Text size="xs" muted truncate>
              {`${agentName(lead)} · ${lead.title ?? thread.summary}`}
              {thread.activeAt ? (
                <>
                  {' · '}
                  <RelativeTime at={thread.activeAt} format="duration" />
                </>
              ) : null}
            </Text>
          </Box>
        </Row>
      ) : null}
      {open ? <ThreadDetails thread={thread} /> : null}
    </Stack>
  )
}

/** A group: chevron, coloured square, name, count and its share, then its threads. */
function GroupSection({
  group,
  share,
  forceOpen
}: {
  group: { id: GroupId; label: string; threads: Thread[] }
  share: number | null
  forceOpen: boolean
}) {
  const stored = read(folded)[group.id]
  const open = forceOpen || (stored ?? !FOLDED.has(group.id))
  const count = group.threads.length
  return (
    <Stack gap="xs">
      <Separator />
      <Row gap="xs" align="center">
        <IconButton
          icon={open ? 'collapse' : 'expand'}
          label={open ? `Fold ${group.label}` : `Unfold ${group.label}`}
          size="xs"
          variant="ghost"
          onPress={() => toggleGroup(group.id, !open)}
        />
        <Square tone={GROUP_TONES[group.id]} />
        <Text size="sm" weight="semibold">
          <Link onPress={() => toggleGroup(group.id, !open)}>{group.label}</Link>
        </Text>
        <Box grow>
          <Text size="xs" muted>
            {`${count} ${count === 1 ? 'thread' : 'threads'}`}
          </Text>
        </Box>
        {share !== null ? (
          <Text size="xs" muted>
            {`${share}%`}
          </Text>
        ) : null}
      </Row>
      {open ? (
        <Stack gap="xs">
          {group.threads.map((thread) => (
            <ThreadRow key={thread.workspaceId} thread={thread} />
          ))}
        </Stack>
      ) : null}
    </Stack>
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
  const shares = new Map(summarizeProgress(current.groups).segments.map((segment) => [segment.id, segment.share]))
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
          <GroupSection
            key={group.id}
            group={group}
            share={search.trim() ? null : (shares.get(group.id) ?? null)}
            forceOpen={search.trim() !== ''}
          />
        ))
      )}
      <Separator />
      <Text size="xs" muted>
        Updated <RelativeTime at={current.updatedAt} />
      </Text>
      <Text size="xs" muted>
        ! you · ● running · R ready · A landing · D draft · M merged
      </Text>
    </Stack>
  )
}
