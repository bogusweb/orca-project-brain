// The Overview tab: the focused project's workspaces in Waiting on you / Working / Ready for review
// / Landing / Idle / Resolved. The worker sends a new snapshot whenever an agent changes state.
// The Projects panel mounts `OverviewTab` and calls `setupOverview` from its own `setup`.
import {
  atom,
  Callout,
  Collapsible,
  EmptyState,
  IconButton,
  List,
  ListItem,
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
import './overview-protocol'
import type { GroupId, OverviewSnapshot, Thread } from './overview'

const snapshot = atom<OverviewSnapshot | null>(null)
const loading = atom(false)
const failure = atom<string | null>(null)

const GROUP_ICONS: Record<GroupId, 'bell' | 'activity' | 'flag' | 'rocket' | 'pause' | 'check'> = {
  waiting: 'bell',
  working: 'activity',
  ready: 'flag',
  landing: 'rocket',
  idle: 'pause',
  resolved: 'check'
}

/** Groups that start folded: they hold what needs nobody right now. */
const FOLDED: ReadonlySet<GroupId> = new Set(['resolved'])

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

/** Call from the panel's `setup`: loads once and follows agents and the focused workspace. */
export function setupOverview(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('overview.changed', (next) => set(snapshot, next)),
    // Fires once on subscribe with the current workspace, then on every focus change.
    on('workspace.changed', () => void load())
  )
  void load()
}

function ThreadItem({ thread }: { thread: Thread }) {
  // A pressable ListItem may hold no controls (a Link inside it makes Orca refuse the whole
  // panel), so the pull request is part of the description and opens with the workspace.
  const pr = thread.pr ? `#${thread.pr.number} ${thread.pr.title}` : null
  return (
    <ListItem
      title={thread.name}
      description={pr ? `${thread.summary} · ${pr}` : thread.summary}
      icon={GROUP_ICONS[thread.group]}
      onPress={() => openWorkspace(thread.workspaceId)}
    />
  )
}

export function OverviewTab() {
  const current = read(snapshot)
  const error = read(failure)
  const busy = read(loading)

  if (!current) {
    return error ? (
      <Callout tone="danger" title="Overview is unavailable" icon="error">
        <Text>{error}</Text>
      </Callout>
    ) : (
      <Skeleton lines={4} label="Loading the overview" />
    )
  }
  if (current.kind === 'no-workspace') {
    return <EmptyState title="No project" description={current.message} icon="layers" />
  }
  if (current.kind === 'disabled') {
    return <EmptyState title={current.projectName} description={current.message} icon="layers" />
  }

  const groups = current.groups.filter((group) => group.threads.length > 0)
  return (
    <Stack gap="md">
      <Row justify="end" align="center">
        <Row gap="xs" align="center">
          <Text size="xs" muted>
            Updated <RelativeTime at={current.updatedAt} />
          </Text>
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
      </Row>
      {error ? (
        <Callout tone="danger" icon="error">
          <Text>{error}</Text>
        </Callout>
      ) : null}
      {current.prStatus.kind === 'unavailable' ? (
        <Callout tone="warning" icon="warning">
          <Text>{current.prStatus.reason}</Text>
        </Callout>
      ) : null}
      {groups.length === 0 ? (
        <EmptyState
          title="No workspaces yet"
          description="Workspaces of this project show up here with their agents and pull requests."
          icon="layers"
        />
      ) : (
        groups.map((group) => (
          <Collapsible
            key={group.id}
            title={`${group.label} (${group.threads.length})`}
            defaultOpen={!FOLDED.has(group.id)}
          >
            <List label={group.label}>
              {group.threads.map((thread) => (
                <ThreadItem key={thread.workspaceId} thread={thread} />
              ))}
            </List>
          </Collapsible>
        ))
      )}
    </Stack>
  )
}
