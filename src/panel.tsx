// The "Projects" panel: the focused workspace's project at a glance, its threads, its context
// (goal, instructions, switch), its memory notes, and the coordinator. Everything comes from the
// worker through src/protocol.ts. Layout follows Orca's own sidebars: one compact header, three
// short tabs that fit a 340 px sidebar, quiet bordered sections, one accent action per view.
import {
  atom,
  Box,
  Button,
  Callout,
  Code,
  CodeView,
  Collapsible,
  EmptyState,
  IconButton,
  Input,
  Link,
  Markdown,
  on,
  plugin,
  RadioGroup,
  read,
  RelativeTime,
  Row,
  Separator,
  set,
  Skeleton,
  Stack,
  Switch,
  Tab,
  Tabs,
  Text,
  Textarea,
  type PanelContext
} from 'orca'
import './protocol'
import type { BotSetup, NoteSummary, PanelState, PendingImport, ProjectView } from './protocol'
import { OverviewTab, setupOverview } from './overview-panel'
import { BUNDLE_PROMPT } from './import-prompt'
import { Bar, Dot, FoldSection, Indented, Section, Square } from './ui'

const INSTRUCTIONS_LIMIT = 16_000

const state = atom<PanelState | null>(null)
const status = atom<{ tone: 'success' | 'danger'; text: string } | null>(null)
const goalDraft = atom<string | null>(null)
const openNote = atom<(NoteSummary & { content: string }) | null>(null)
const noteFilter = atom('')
const coordinatorTask = atom('')
const busy = atom(false)
const botSetup = atom<BotSetup | null>(null)
const chosenImport = atom<string | null>(null)
const tab = atom('projects.tab', 'threads', { persist: 'workspace' })

const ENABLED_BY_SHORT = {
  repository: 'set by the repository',
  local: 'set on this computer',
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

const importBundle = (id: string) =>
  run(async () => {
    const result = await plugin.request('project.import', { id })
    set(chosenImport, null)
    return result
  })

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

const prepareBot = () =>
  run(async () => {
    const result = await plugin.request('bot.prepare', {})
    set(botSetup, result)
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
      set(botSetup, null)
      set(goalDraft, null)
      set(status, null)
      void load()
    })
  )
  setupOverview(ctx)
  void load()
}

/** Home folder as ~, so paths stay short and do not show the user name. */
const shortPath = (path: string): string =>
  path.replace(/^(?:\/Users|\/home)\/[^/]+(?=\/|$)/, '~').replace(/^[A-Za-z]:\\Users\\[^\\]+(?=\\|$)/, '~')

function Header({ project }: { project: ProjectView }) {
  return (
    <Row justify="between" align="center" gap="sm">
      <Stack gap="none">
        <Text weight="semibold" truncate>
          {project.name}
        </Text>
        <Text size="xs" muted truncate>
          {project.goal || 'No goal yet'}
        </Text>
      </Stack>
      <Row gap="xs" align="center">
        <Dot tone={project.enabled ? 'success' : 'neutral'} size="xs" />
        <Text size="xs" tone={project.enabled ? 'success' : undefined} muted={!project.enabled}>
          {project.enabled ? 'active' : 'off'}
        </Text>
      </Row>
    </Row>
  )
}

function StatusLine() {
  const message = read(status)
  if (!message) return null
  return (
    <Callout tone={message.tone} icon={message.tone === 'success' ? 'check' : 'error'}>
      <Row justify="between" align="center" gap="xs">
        <Text size="sm">{message.text}</Text>
        <IconButton icon="close" label="Dismiss" size="xs" variant="ghost" onPress={() => set(status, null)} />
      </Row>
    </Callout>
  )
}

const importSummary = (pending: PendingImport): string =>
  [
    pending.instructions ? 'instructions' : null,
    pending.notes ? `${pending.notes} notes` : null,
    pending.files ? `${pending.files} files` : null,
    pending.config ? 'settings' : null
  ]
    .filter(Boolean)
    .join(', ') || 'an empty bundle'

const bundleLabel = (pending: PendingImport): string =>
  `${pending.name}${pending.kind === 'zip' ? ' (zip)' : ''}`

/** Bundles waiting in ~/.orca-projects/inbox: pick one and import it. */
function ImportCallout({ project }: { project: ProjectView }) {
  const bundles = project.imports
  if (bundles.length === 0) return null
  const matching = bundles.filter((bundle) => bundle.matches)
  const chosen = read(chosenImport) ?? (matching[0] ?? bundles[0])!.id
  const selected = bundles.find((bundle) => bundle.id === chosen) ?? bundles[0]!
  return (
    <Callout tone="accent" icon="download" title={bundles.length === 1 ? 'Project brain ready to import' : `${bundles.length} project brains ready to import`}>
      <Stack gap="sm">
        {bundles.length > 1 ? (
          <RadioGroup
            label="Bundle to import"
            labelHidden
            value={selected.id}
            options={bundles.map((bundle) => ({
              value: bundle.id,
              label: bundleLabel(bundle),
              description: `${importSummary(bundle)}${bundle.matches ? '' : ' · for another project'}`
            }))}
            onChange={(value) => set(chosenImport, value)}
          />
        ) : (
          <Text size="sm">{`${bundleLabel(selected)}: ${importSummary(selected)}.`}</Text>
        )}
        {!selected.matches ? (
          <Text size="xs" muted>
            Its bundle.json names another project. Import it only if it is meant for this one.
          </Text>
        ) : null}
        {project.enabled ? (
          <Row justify="start">
            <Button variant="solid" tone="accent" size="sm" icon="download" disabled={read(busy)} onPress={() => void importBundle(selected.id)}>
              Import
            </Button>
          </Row>
        ) : (
          <Text size="xs" muted>
            {matching.length === 1
              ? 'Turning on imports it. The current project home is backed up first.'
              : 'Turn on first, then pick the bundle to import.'}
          </Text>
        )}
      </Stack>
    </Callout>
  )
}

/** How to get a project from Claude (or another assistant) into the inbox. */
function ImportHelp({ project }: { project: ProjectView }) {
  return (
    <FoldSection id="context.import" title="Import" meta="a project brain from a bundle">
      <Text size="xs" muted>
        Put a bundle (a .zip or a folder with bundle.json) in <Code>{shortPath(project.inboxPath)}</Code>.
        It shows up above the tabs; nothing is imported until you press Import.
      </Text>
      <Collapsible title="Make a bundle with Claude" description="Paste this prompt in the project you want to move">
        <CodeView code={BUNDLE_PROMPT} language="markdown" label="Prompt" wrap maxHeight="md" />
      </Collapsible>
    </FoldSection>
  )
}

/** Shown in place of the tabs while the project is off: one clear way in. */
function TurnOn({ project }: { project: ProjectView }) {
  return (
    <Section title="Project Brain is off" tone="neutral" meta={ENABLED_BY_SHORT[project.enabledBy]}>
      <Text size="sm">Give every agent this project's context.</Text>
      <Text size="xs" muted>
        A goal, instructions and shared memory, added to each agent Orca starts in {project.name}.
        Nothing changes until you turn it on.
      </Text>
      <Row justify="start">
        <Button variant="solid" tone="accent" size="sm" icon="play" disabled={read(busy)} onPress={() => void toggle(true)}>
          Turn on
        </Button>
      </Row>
    </Section>
  )
}

function CoordinatorStarter({ project }: { project: ProjectView }) {
  return (
    <FoldSection id="threads.coordinator" title="Coordinator" tone="accent" meta={`${project.coordinatorAgent} plans and hands out tasks`}>
      <Textarea
        label="First request"
        labelHidden
        placeholder="What should the team do? Leave empty to just start."
        rows={3}
        value={read(coordinatorTask)}
        onChange={(value) => set(coordinatorTask, value)}
        onSubmit={() => void startCoordinator()}
      />
      <Row justify="between" align="center" gap="sm">
        <Text size="xs" muted>
          Needs orchestration (Settings → Experimental).
        </Text>
        <Button variant="solid" tone="accent" size="sm" icon="play" disabled={read(busy)} onPress={() => void startCoordinator()}>
          Start
        </Button>
      </Row>
    </FoldSection>
  )
}

/** Shown once the project has its bot: who it is, a way in, and SOUL.md to write again. */
function LinkedBot({ project, bot }: { project: ProjectView; bot: NonNullable<ProjectView['bot']> }) {
  return (
    <FoldSection id="threads.bot" title="Project bot" tone="success" meta={`${bot.name} coordinates ${project.name}`}>
      <Text size="xs" muted>
        Its chat, Needs you, workers and schedules are in Orca. It reads this project's goal,
        instructions and memory through project_context.
      </Text>
      <Row justify="between" align="center" gap="sm">
        <Button variant="ghost" size="sm" icon="refresh" disabled={read(busy)} onPress={() => void prepareBot()}>
          Write SOUL.md again
        </Button>
        <Button variant="solid" tone="accent" size="sm" icon="bot" onPress={() => void run(() => plugin.request('bot.open', { workspaceId: bot.workspaceId }))}>
          Open bot
        </Button>
      </Row>
      {read(botSetup) ? (
        <Text size="xs" muted>
          Ask the bot to read its SOUL.md again to pick up the change.
        </Text>
      ) : null}
    </FoldSection>
  )
}

/** One Orca bot per project as its standing coordinator; the plugin writes its SOUL.md. */
function ProjectBot({ project }: { project: ProjectView }) {
  const setup = read(botSetup)
  if (project.bot) return <LinkedBot project={project} bot={project.bot} />
  return (
    <FoldSection id="threads.bot" title="Project bot" meta="coordinates from chat, Slack, GitHub">
      <Text size="xs" muted>
        Orca runs the bot: its chat, Needs you, workers and schedules. Project Brain gives it
        {` ${project.name}'s`} goal, instructions and memory.
      </Text>
      {setup ? (
        <Stack gap="xs">
          {setup.steps.map((step, index) => (
            <Text key={step} size="xs">
              {`${index + 1}. ${step}`}
            </Text>
          ))}
          <CodeView
            code={`Set yourself up from ${setup.soulPath}: make it your SOUL.md and follow it.`}
            language="markdown"
            label="First message to the bot"
            wrap
          />
        </Stack>
      ) : null}
      <Row justify="end">
        <Button variant="solid" tone="accent" size="sm" icon="bot" disabled={read(busy)} onPress={() => void prepareBot()}>
          {setup ? 'Write SOUL.md again' : 'Set up'}
        </Button>
      </Row>
    </FoldSection>
  )
}

function ThreadsTab({ project }: { project: ProjectView }) {
  return (
    <Stack gap="xs">
      <OverviewTab />
      <ProjectBot project={project} />
      <CoordinatorStarter project={project} />
    </Stack>
  )
}

function ContextTab({ project }: { project: ProjectView }) {
  const draft = read(goalDraft)
  const dirty = draft !== null && draft !== project.goal
  const used = Math.min(100, Math.round((project.instructionsLength / INSTRUCTIONS_LIMIT) * 100))
  return (
    <Stack gap="xs">
      <Section title="Goal" tone="accent" meta="every agent reads it first">
        <Row gap="xs" align="center">
          <Box grow>
            <Input
              label="Project goal"
              labelHidden
              placeholder="One sentence every agent reads first"
              value={draft ?? project.goal}
              maxLength={280}
              onChange={(value) => set(goalDraft, value)}
              onSubmit={() => void saveGoal()}
            />
          </Box>
          <IconButton
            icon="check"
            label="Save goal"
            variant={dirty ? 'solid' : 'ghost'}
            tone={dirty ? 'accent' : 'neutral'}
            disabled={!dirty || read(busy)}
            onPress={() => void saveGoal()}
          />
        </Row>
      </Section>

      <Section
        title="Instructions"
        tone={used > 90 ? 'warning' : 'accent'}
        meta={`${project.instructionsLength.toLocaleString('en')} / 16,000 · ${used}%`}
      >
        <Bar percent={used} tone={used > 90 ? 'warning' : 'accent'} />
        <Row gap="xs" align="center">
          <Box grow minWidth={0}>
            <Text size="xs" muted truncate>
              {shortPath(project.instructionsPath)}
            </Text>
          </Box>
        </Row>
        <Text size="xs" muted>
          Every agent gets INSTRUCTIONS.md with its first prompt.
        </Text>
      </Section>

      <Section title="Context for agents" tone={project.enabled ? 'success' : 'neutral'} meta={ENABLED_BY_SHORT[project.enabledBy]}>
        <Switch
          label="Add to agents in this project"
          checked={project.enabled}
          disabled={read(busy)}
          onChange={(checked) => void toggle(checked)}
        />
      </Section>

      <Section title="Storage" meta={`${project.notes.length} / 200 notes`}>
        <Text size="xs" muted truncate>
          {shortPath(project.homePath)}
        </Text>
      </Section>

      <ImportHelp project={project} />
    </Stack>
  )
}

function NoteView({ note }: { note: NoteSummary & { content: string } }) {
  const updated = Date.parse(note.updated)
  return (
    <Stack gap="xs">
      <Row gap="xs" align="center">
        <IconButton icon="collapse" label="All notes" size="xs" variant="ghost" onPress={() => set(openNote, null)} />
        <Square tone="accent" />
        <Box grow minWidth={0}>
          <Text size="sm" weight="semibold" truncate>
            {note.title}
          </Text>
        </Box>
        <IconButton
          icon="delete"
          label="Delete note"
          tone="danger"
          variant="ghost"
          size="xs"
          disabled={read(busy)}
          onPress={() => void deleteNote(note.name)}
        />
      </Row>
      <Indented>
        <Text size="xs" muted>
          {note.description}
          {Number.isFinite(updated) ? (
            <>
              {' · updated '}
              <RelativeTime at={updated} />
            </>
          ) : null}
        </Text>
      </Indented>
      <Separator />
      <Markdown content={note.content} />
    </Stack>
  )
}

/** One note on one line: dot, title, its description muted, and when it changed. */
function NoteRow({ item }: { item: NoteSummary }) {
  const updated = Date.parse(item.updated)
  return (
    <Row gap="sm" align="center">
      <Dot tone="accent" />
      <Box shrink={false} maxWidth="55%">
        <Text size="sm" truncate>
          <Link onPress={() => void showNote(item.name)}>{item.title}</Link>
        </Text>
      </Box>
      <Box grow minWidth={0}>
        <Text size="xs" muted truncate>
          {item.description}
        </Text>
      </Box>
      {Number.isFinite(updated) ? (
        <Box shrink={false}>
          <Text size="xs" muted>
            <RelativeTime at={updated} format="duration" />
          </Text>
        </Box>
      ) : null}
    </Row>
  )
}

function MemoryTab({ project }: { project: ProjectView }) {
  const note = read(openNote)
  if (note) return <NoteView note={note} />
  if (project.notes.length === 0) {
    return (
      <EmptyState
        icon="book"
        title="No memory yet"
        description="Agents save what a later session needs with the project_context tool. Notes show up here."
      />
    )
  }
  const filter = read(noteFilter).trim().toLowerCase()
  const shown = filter
    ? project.notes.filter((item) => `${item.title} ${item.description}`.toLowerCase().includes(filter))
    : project.notes
  return (
    <Stack gap="sm">
      <Stack gap="xs">
        <Row justify="between" align="center">
          <Text size="xs" muted>
            {`${project.notes.length} of 200 notes`}
          </Text>
          <Text size="xs" muted>
            saved by agents through project_context
          </Text>
        </Row>
        <Bar percent={(project.notes.length / 200) * 100} tone="accent" />
      </Stack>
      <Input
        label="Filter notes"
        labelHidden
        type="search"
        placeholder={`Filter ${project.notes.length} notes`}
        value={read(noteFilter)}
        onChange={(value) => set(noteFilter, value)}
      />
      <Section title="Notes" tone="accent" meta={filter ? `${shown.length} of ${project.notes.length}` : `${shown.length}`}>
        {shown.length === 0 ? (
          <Text size="sm" muted>
            {`No note matches “${read(noteFilter)}”.`}
          </Text>
        ) : (
          shown.map((item) => <NoteRow key={item.name} item={item} />)
        )}
      </Section>
    </Stack>
  )
}

export default function Panel() {
  const current = read(state)
  if (current === null) return <Skeleton lines={4} label="Loading project" />
  if (!current.project) {
    return <EmptyState icon="folder" title="No project here" description={current.reason} />
  }
  const project = current.project
  return (
    <Stack gap="md">
      <Header project={project} />
      <StatusLine />
      <ImportCallout project={project} />
      {project.enabled ? (
        <Tabs label="Project sections" value={read(tab)} onChange={(value) => set(tab, value)}>
          <Tab value="threads" label="Threads">
            <ThreadsTab project={project} />
          </Tab>
          <Tab value="context" label="Context">
            <ContextTab project={project} />
          </Tab>
          <Tab value="memory" label="Memory">
            <MemoryTab project={project} />
          </Tab>
        </Tabs>
      ) : (
        <TurnOn project={project} />
      )}
    </Stack>
  )
}
