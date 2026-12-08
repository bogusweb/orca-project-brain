// The "Projects" panel: the focused workspace's project, its switch and goal, its memory notes,
// and the coordinator. Everything comes from the worker through src/protocol.ts.
import {
  atom,
  Badge,
  Button,
  Callout,
  EmptyState,
  Heading,
  Input,
  KeyValue,
  List,
  ListItem,
  Markdown,
  on,
  plugin,
  read,
  Row,
  set,
  Spinner,
  Stack,
  Switch,
  Tab,
  Tabs,
  Text,
  Textarea,
  type PanelContext
} from 'orca'
import './protocol'
import type { NoteSummary, PanelState } from './protocol'
import { OverviewTab, setupOverview } from './overview-panel'

const state = atom<PanelState | null>(null)
const status = atom<{ tone: 'success' | 'danger'; text: string } | null>(null)
const goalDraft = atom<string | null>(null)
const openNote = atom<(NoteSummary & { content: string }) | null>(null)
const coordinatorTask = atom('')
const busy = atom(false)

const ENABLED_BY = {
  repository: '.orca/projects.json',
  local: 'your project.json',
  default: 'plugin default'
} as const

async function load(): Promise<void> {
  try {
    set(state, await plugin.request('project.state', {}))
  } catch (error) {
    set(state, { project: null, reason: `Projects could not load: ${(error as Error).message}` })
  }
}

async function run(action: () => Promise<{ message: string }>): Promise<void> {
  set(busy, true)
  try {
    const { message } = await action()
    set(status, { tone: 'success', text: message })
  } catch (error) {
    set(status, { tone: 'danger', text: (error as Error).message })
  } finally {
    set(busy, false)
    await load()
  }
}

const toggle = (enabled: boolean) => run(() => plugin.request('project.setEnabled', { enabled }))

const saveGoal = () =>
  run(async () => {
    const result = await plugin.request('project.setGoal', { goal: read(goalDraft) ?? '' })
    set(goalDraft, null)
    return result
  })

const startCoordinator = () =>
  run(async () => {
    const result = await plugin.request('coordinator.start', { task: read(coordinatorTask) })
    set(coordinatorTask, '')
    return result
  })

async function showNote(name: string): Promise<void> {
  try {
    set(openNote, await plugin.request('memory.read', { name }))
  } catch (error) {
    set(status, { tone: 'danger', text: (error as Error).message })
  }
}

const deleteNote = (name: string) =>
  run(async () => {
    const result = await plugin.request('memory.delete', { name })
    set(openNote, null)
    return result
  })

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('project.changed', () => void load()),
    on('workspace.changed', () => {
      set(openNote, null)
      set(goalDraft, null)
      void load()
    })
  )
  void load()
  setupOverview(ctx)
}

function ProjectTab() {
  const project = read(state)?.project
  if (!project) return null
  const draft = read(goalDraft)
  return (
    <Stack gap="md">
      <Switch
        label="Enable in this project"
        checked={project.enabled}
        disabled={read(busy)}
        onChange={(checked) => void toggle(checked)}
      />
      <Text muted size="xs">
        Decided by {ENABLED_BY[project.enabledBy]}.
      </Text>
      <Input
        label="Project goal"
        placeholder="One sentence every agent reads first"
        value={draft ?? project.goal}
        maxLength={280}
        onChange={(value) => set(goalDraft, value)}
        onSubmit={() => void saveGoal()}
      />
      {draft !== null && draft !== project.goal ? (
        <Row justify="end">
          <Button size="sm" onPress={() => void saveGoal()} disabled={read(busy)}>
            Save goal
          </Button>
        </Row>
      ) : null}
      <KeyValue
        items={[
          { label: 'Instructions', value: `${project.instructionsLength} / 16000 characters` },
          { label: 'File', value: project.instructionsPath },
          { label: 'Memory notes', value: String(project.notes.length) },
          { label: 'Home', value: project.homePath }
        ]}
      />
    </Stack>
  )
}

function MemoryTab() {
  const project = read(state)?.project
  if (!project) return null
  const note = read(openNote)
  if (note) {
    return (
      <Stack gap="sm">
        <Row justify="between">
          <Button variant="ghost" size="sm" icon="collapse" onPress={() => set(openNote, null)}>
            All notes
          </Button>
          <Button
            variant="ghost"
            size="sm"
            tone="danger"
            icon="delete"
            disabled={read(busy)}
            onPress={() => void deleteNote(note.name)}
          >
            Delete
          </Button>
        </Row>
        <Heading level={3}>{note.title}</Heading>
        <Text muted size="sm">
          {note.description}
        </Text>
        <Markdown content={note.content} />
      </Stack>
    )
  }
  if (project.notes.length === 0) {
    return (
      <EmptyState
        icon="book"
        title="No notes yet"
        description="Agents save notes with the project_context tool; they show up here."
      />
    )
  }
  return (
    <List label="Memory notes">
      {project.notes.map((item) => (
        <ListItem
          key={item.name}
          title={item.title}
          description={item.description}
          icon="file-text"
          onPress={() => void showNote(item.name)}
        />
      ))}
    </List>
  )
}

function CoordinatorTab() {
  const project = read(state)?.project
  if (!project) return null
  return (
    <Stack gap="md">
      <Text size="sm">
        Starts a {project.coordinatorAgent} coordinator in this workspace with the project context. It
        hands tasks to Orca workers, each in its own worktree. Needs orchestration (Settings →
        Experimental).
      </Text>
      <Textarea
        label="First request (optional)"
        rows={3}
        value={read(coordinatorTask)}
        onChange={(value) => set(coordinatorTask, value)}
      />
      <Row justify="end">
        <Button
          icon="play"
          disabled={!project.enabled || read(busy)}
          tooltip={project.enabled ? undefined : 'Turn Projects on first'}
          onPress={() => void startCoordinator()}
        >
          Start coordinator
        </Button>
      </Row>
    </Stack>
  )
}

export default function Panel() {
  const current = read(state)
  const message = read(status)
  if (current === null) return <Spinner label="Loading project" />
  if (!current.project) {
    return <EmptyState icon="folder" title="No project" description={current.reason} />
  }
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>{current.project.name}</Heading>
        <Badge tone={current.project.enabled ? 'success' : 'neutral'}>
          {current.project.enabled ? 'On' : 'Off'}
        </Badge>
      </Row>
      {message ? <Callout tone={message.tone}>{message.text}</Callout> : null}
      <Tabs label="Project sections" defaultValue="overview">
        <Tab value="overview" label="Overview" icon="layers">
          <OverviewTab />
        </Tab>
        <Tab value="project" label="Project" icon="settings">
          <ProjectTab />
        </Tab>
        <Tab value="memory" label="Memory" icon="book">
          <MemoryTab />
        </Tab>
        <Tab value="coordinator" label="Coordinator" icon="agent">
          <CoordinatorTab />
        </Tab>
      </Tabs>
    </Stack>
  )
}
