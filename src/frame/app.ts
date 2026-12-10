// The Projects panel as a web page: the focused workspace's project, its threads by state, its
// context and its memory, drawn exactly as the mockups (one column, hairline sections, coloured
// squares, one line per thread). Data comes from the plugin's worker through `orca.plugin`; the
// page only renders it and sends the person's actions back. Panel and worker share the contracts
// in ../protocol.ts and ../overview-protocol.ts.
import type { BotSetup, NoteSummary, PanelState, PendingImport, ProjectView } from '../protocol.ts'
import type { AgentInfo, AgentState, GroupId, OverviewSnapshot, Thread } from '../overview.ts'
import { asAgentList, filterThreads, summarizeProgress } from '../overview.ts'
import { BUNDLE_PROMPT } from '../import-prompt.ts'
import { instructionsText, stripComments } from '../prompt.ts'
import { escapeHtml as esc, renderMarkdown, withoutTitleHeading } from './markdown.ts'
import { icons } from './icons.ts'
import { tabForKey } from './tab-keys.ts'

type ProjectSnapshot = Extract<OverviewSnapshot, { kind: 'project' }>
type RemoteSnapshot = Extract<OverviewSnapshot, { kind: 'remote' }>
type Note = NoteSummary & { content: string }
type Tab = 'threads' | 'setup' | 'memory'
type Extra = 'bot' | 'coordinator' | null

const INSTRUCTIONS_LIMIT = 16_000
const NOTES_LIMIT = 200
const FOLDED_AT_START: ReadonlySet<GroupId> = new Set(['resolved'])

const GROUP_COLORS: Record<GroupId, string> = {
  waiting: 'var(--waiting)',
  working: 'var(--working)',
  ready: 'var(--ready)',
  landing: 'var(--landing)',
  idle: 'var(--idle)',
  resolved: 'var(--resolved)'
}
// Text variants: the light-theme waiting/ready/landing/resolved fills are too pale for text.
const MARK_COLORS: Record<GroupId, string> = { ...GROUP_COLORS, waiting: 'var(--waiting-text)', ready: 'var(--ready-text)', landing: 'var(--landing-text)', resolved: 'var(--resolved-text)' }
const AGENT_COLORS: Record<AgentState, string> = {
  blocked: 'var(--waiting-text)',
  waiting: 'var(--waiting-text)',
  working: 'var(--working)',
  done: 'var(--dim)'
}
// Dots are fills, so they keep the base colour; the label text uses AGENT_COLORS.
const AGENT_DOTS: Record<AgentState, string> = { ...AGENT_COLORS, blocked: 'var(--waiting)', waiting: 'var(--waiting)' }
const AGENT_WORDS: Record<AgentState, string> = { blocked: 'needs you', waiting: 'needs you', working: 'running', done: 'done' }
const REPORT_URL = 'https://github.com/bogusweb/orca-project-brain/issues/new/choose'
const ENABLED_BY = { repository: 'set by the repository', local: 'set on this computer', default: 'plugin default' } as const

// Kept between page loads (the page closes whenever another sidebar tab is picked).
const saved = <T>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(`pb.${key}`)
    return raw === null ? fallback : (JSON.parse(raw) as T)
  } catch {
    return fallback
  }
}
const keep = (key: string, value: unknown): void => {
  try {
    localStorage.setItem(`pb.${key}`, JSON.stringify(value))
  } catch {
    // Storage full or switched off: the view still works, it just forgets.
  }
}

const ui = {
  panel: null as PanelState | null,
  overview: null as OverviewSnapshot | null,
  overviewError: null as string | null,
  historyOpen: false,
  overviewLoading: false,
  status: null as { tone: 'success' | 'danger'; text: string } | null,
  busy: false,
  // 'context' was this tab's name before it became Setup.
  tab: ((tab) => (tab === ('context' as string) ? 'setup' : tab))(saved<Tab>('tab', 'threads')),
  query: '',
  noteQuery: '',
  confirmDelete: false,
  expanded: saved<string | null>('expanded', null),
  folded: saved<Partial<Record<GroupId, boolean>>>('groups', {}),
  extra: saved<Extra>('extra', null),
  importHelp: false,
  goalDraft: null as string | null,
  task: '',
  /** The agents Orca can start, for the coordinator; null until first loaded. */
  agents: null as { id: string; name: string; default: boolean }[] | null,
  agentsFailed: false,
  agent: '',
  note: null as Note | null,
  /** INSTRUCTIONS.md as last read from disk; refreshed whenever the project reloads. */
  instructions: null as { projectId: string; content: string; mtimeMs: number } | null,
  /** The open view or editor of INSTRUCTIONS.md. The draft lives here, so a render never loses it. */
  editor: null as {
    mode: 'view' | 'edit'
    /** The project the text belongs to: a save for another focused project is refused. */
    projectId: string
    draft: string
    /** The text the draft started from; the draft is unsaved while it differs. */
    orig: string
    /** The file's mtime when the draft started; a different one on disk is a conflict. */
    base: number
    conflict: boolean
    /** What to do once the person agrees to drop the draft; set while the confirm shows. */
    pending: (() => void) | null
  } | null,
  botSetup: null as BotSetup | null,
  chosenImport: null as string | null,
  copied: false,
  /** What the last Open workspace press did, shown under that link. */
  opened: null as { id: string; ok: boolean; text: string } | null
}

// ---------- time ----------

const duration = (since: number, now = Date.now()): string => {
  const seconds = Math.max(0, Math.round((now - since) / 1000))
  if (seconds < 60) return `${Math.max(seconds, 1)}s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `${hours}h`
  return `${Math.round(hours / 24)}d`
}
const ago = (at: number): string => (Date.now() - at < 45_000 ? 'just now' : `${duration(at)} ago`)
const clock = (at: number): string =>
  new Date(at).toLocaleTimeString(orca?.locale ?? undefined, { hour: '2-digit', minute: '2-digit' })

/** Home folder as ~, so paths stay short and do not show the user name. */
const shortPath = (path: string): string =>
  path.replace(/^(?:\/Users|\/home)\/[^/]+(?=\/|$)/, '~').replace(/^[A-Za-z]:\\Users\\[^\\]+(?=\\|$)/, '~')

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`
const attr = (value: string): string => esc(value)

// ---------- worker calls ----------

const request = orca.plugin.request.bind(orca.plugin) as (name: string, input?: unknown) => Promise<any>

// A workspace change bumps the ticket, so an answer for the old workspace is dropped.
let agentsTicket = 0
let agentsLoading = false
async function loadAgents(): Promise<void> {
  const ticket = ++agentsTicket
  agentsLoading = true
  ui.agentsFailed = false
  try {
    const answer = await request('coordinator.agents', {})
    if (ticket !== agentsTicket) return
    ui.agents = asAgentList(answer?.agents)
    if (!ui.agent && typeof answer?.selected === 'string') ui.agent = answer.selected
  } catch {
    if (ticket !== agentsTicket) return
    // Leave the list null so opening the row again retries.
    ui.agentsFailed = true
  } finally {
    if (ticket === agentsTicket) {
      agentsLoading = false
      render()
    }
  }
}

/** Agents load once per workspace, when the coordinator row is open; never from render. */
const ensureAgents = (): void => {
  if (ui.extra === 'coordinator' && !ui.agents && !agentsLoading) void loadAgents()
}

async function loadProject(): Promise<void> {
  try {
    ui.panel = (await request('project.state', {})) as PanelState
  } catch (error) {
    ui.panel = { project: null, reason: `Projects could not load: ${(error as Error).message}` }
  }
  if (ui.panel.project) await loadInstructions()
  render()
  ensureAgents()
}

// ponytail: one slot, so a dirty draft survives a trip to one other workspace; a second draft replaces it.
let draftStash: { projectId: string; editor: NonNullable<typeof ui.editor> } | null = null

// A newer read supersedes an older one still in flight (the focused project may have changed between them).
let instructionsTicket = 0
async function loadInstructions(): Promise<void> {
  const ticket = ++instructionsTicket
  try {
    const read = (await request('instructions.read', {})) as { projectId: string; content: string; mtimeMs: number }
    if (ticket !== instructionsTicket) return
    ui.instructions = read
    // Back in the project whose dirty draft a workspace change set aside: pick it up again.
    if (!ui.editor && draftStash && draftStash.projectId === read.projectId) {
      ui.editor = draftStash.editor
      draftStash = null
    }
    // A draft is never touched by a change on disk; the person is told instead.
    // While a save is in flight the change is our own write; the save itself reports a real conflict.
    if (ui.editor?.mode === 'edit' && !ui.busy && ui.editor.projectId === read.projectId && read.mtimeMs !== ui.editor.base) ui.editor.conflict = true
  } catch {
    // Keep the last text; the Setup counter still comes from project.state.
  }
}

let overviewTicket = 0
let overviewLoadedAt = 0
async function loadOverview(fresh = false, quiet = false): Promise<void> {
  const ticket = ++overviewTicket
  let changed = true
  // A quiet reload (window focus) shows no spinner, so the panel renders once, and only if it changed.
  if (!quiet) {
    ui.overviewLoading = true
    render()
  }
  try {
    const next = (await request('overview.get', { fresh })) as OverviewSnapshot
    if (ticket !== overviewTicket) return
    overviewLoadedAt = Date.now()
    changed = !quiet || JSON.stringify({ ...next, updatedAt: 0 }) !== JSON.stringify({ ...ui.overview, updatedAt: 0 })
    if (!changed) return
    ui.overview = next
    ui.overviewError = null
  } catch (error) {
    if (ticket !== overviewTicket) return
    if (quiet) {
      changed = false
      return
    }
    ui.overviewError = (error as Error).message
  } finally {
    if (ticket === overviewTicket) {
      ui.overviewLoading = false
      if (!quiet || changed) render()
    }
  }
}

async function run(action: () => Promise<{ message: string }>): Promise<void> {
  ui.busy = true
  render()
  try {
    const { message } = await action()
    ui.status = message ? { tone: 'success', text: message } : null
  } catch (error) {
    ui.status = { tone: 'danger', text: (error as Error).message }
  } finally {
    ui.busy = false
    await loadProject()
  }
}

// ---------- views ----------

const square = (color: string): string => `<span class="sq" style="background:${color}"></span>`
const dot = (color: string): string => `<span class="dot" style="background:${color}"></span>`

function header(project: ProjectView): string {
  const repo = ui.overview?.kind === 'project' ? ui.overview.repo : null
  const owner = repo ? repo.split('/')[0] : null
  return `<div class="head">
    <h1 class="trunc" title="${attr(project.goal || project.name)}">${esc(project.name)}${owner ? ` <span class="owner">→ ${esc(owner)}</span>` : ''}</h1>
    <span class="state ${project.enabled ? 'on' : 'off'}">● ${project.enabled ? 'active' : 'off'}</span>
  </div>`
}

function statusLine(): string {
  if (!ui.status) return ''
  return `<div class="status ${ui.status.tone}" role="${ui.status.tone === 'danger' ? 'alert' : 'status'}"><span>${esc(ui.status.text)}</span>
    <button class="icon-btn" data-act="dismiss-status" aria-label="Dismiss">${icons.close()}</button></div>`
}

const importSummary = (pending: PendingImport): string =>
  [
    pending.instructions ? 'instructions' : null,
    pending.notes ? plural(pending.notes, 'note') : null,
    pending.files ? plural(pending.files, 'file') : null,
    pending.config ? 'settings' : null
  ]
    .filter(Boolean)
    .join(', ') || 'an empty bundle'

function importCard(project: ProjectView): string {
  const bundles = project.imports
  if (bundles.length === 0) return ''
  const matching = bundles.filter((bundle) => bundle.matches)
  const chosenId = ui.chosenImport ?? (matching[0] ?? bundles[0])!.id
  const chosen = bundles.find((bundle) => bundle.id === chosenId) ?? bundles[0]!
  const label = (bundle: PendingImport) => `${bundle.name}${bundle.kind === 'zip' ? ' (zip)' : ''}`
  const choices =
    bundles.length > 1
      ? bundles
          .map(
            (bundle) => `<label class="choice"><input type="radio" name="bundle" data-act="choose-import" data-arg="${attr(bundle.id)}" ${bundle.id === chosen.id ? 'checked' : ''}>
            <span><span>${esc(label(bundle))}</span><br><span class="mono muted">${esc(importSummary(bundle))}${bundle.matches ? '' : ' · for another project'}</span></span></label>`
          )
          .join('')
      : `<span class="text">${esc(label(chosen))}: ${esc(importSummary(chosen))}.</span>`
  const action = project.enabled
    ? `<button class="btn" data-act="import" data-arg="${attr(chosen.id)}" ${ui.busy ? 'disabled' : ''}>${icons.download()}Import</button>`
    : `<span class="mono muted">${matching.length === 1 ? 'Turning on imports it.' : 'Turn on first, then import.'}</span>`
  return `<div class="card import">
    <div class="row between"><span class="title">${bundles.length === 1 ? 'Project brain ready to import' : `${bundles.length} project brains ready to import`}</span>
      <button class="icon-btn" data-act="dismiss-import" data-arg="${attr(chosen.id)}" aria-label="Dismiss this bundle" title="Not now: move it to inbox/imported">${icons.close()}</button></div>
    ${choices}
    ${chosen.matches ? '' : '<span class="mono muted">Its bundle.json names another project. Import it only if it is meant for this one.</span>'}
    <div class="row">${action}</div>
  </div>`
}

function tabs(project: ProjectView): string {
  const tab = (id: Tab, label: string, count?: number) =>
    `<button role="tab" id="tab-${id}" ${ui.tab === id ? `aria-controls="panel-${id}" ` : ''}tabindex="${ui.tab === id ? 0 : -1}" data-act="tab" data-arg="${id}" aria-selected="${ui.tab === id}">${label}${count ? ` <span class="count">${count}</span>` : ''}</button>`
  const threads = ui.overview?.kind === 'project' ? ui.overview.groups.reduce((sum, group) => sum + group.threads.length, 0) : 0
  return `<div class="tabs" role="tablist">${tab('threads', 'Threads', threads)}${tab('setup', 'Setup')}${tab('memory', 'Memory', project.notes.length)}</div>`
}

/** The short word at the end of a row, so no one has to decode a letter. */
const stateMark = (thread: Thread): string => {
  if (thread.group === 'waiting') return 'needs you'
  if (thread.group === 'working') return 'running'
  const pr = thread.pr
  if (!pr) return ''
  if (pr.state === 'MERGED') return 'merged'
  if (pr.state === 'CLOSED') return 'closed'
  if (pr.isDraft) return 'draft'
  if (pr.autoMerge || pr.reviewDecision === 'APPROVED') return 'merging'
  return 'review'
}

const leadAgent = (thread: Thread): AgentInfo | undefined =>
  thread.agents.find((agent) => agent.state === 'blocked' || agent.state === 'waiting') ??
  thread.agents.find((agent) => agent.state === 'working') ??
  thread.agents[0]

function rowIcon(thread: Thread): string {
  const color = GROUP_COLORS[thread.group]
  if (thread.group === 'waiting') return icons.waiting(color)
  if (thread.group === 'working') return icons.working(color)
  if (thread.group === 'idle') return icons.idle('var(--dim)')
  return thread.pr ? icons.pullRequest(color) : icons.idle(color)
}

function threadDetails(thread: Thread): string {
  const when = thread.startedAt
    ? `${clock(thread.startedAt)} – now · ${duration(thread.startedAt)} active`
    : thread.activeAt
      ? `last active ${ago(thread.activeAt)}`
      : ''
  const agents = thread.agents.length
    ? thread.agents
        .map(
          (agent) => `<div class="agent">${dot(AGENT_DOTS[agent.state])}<span>${esc(agent.agent || 'agent')}</span>
          <span class="what">${esc(agent.title ?? '')}</span><span class="mono" style="color:${AGENT_COLORS[agent.state]}">${AGENT_WORDS[agent.state]}</span></div>`
        )
        .join('')
    : ''
  const pr = thread.pr
    ? `<span class="cap">Pull request</span>
       <a class="pr-link" href="#" data-act="external" data-arg="${attr(thread.pr.url)}"><span class="trunc">#${thread.pr.number} ${esc(thread.pr.title)}</span>
       ${thread.pr.isDraft ? '<span class="mono dim none">draft</span>' : thread.pr.state === 'MERGED' ? '<span class="mono dim none">merged</span>' : ''}</a>`
    : ''
  return `<div class="details">
    ${when ? `<span class="mono dim">${esc(when)}</span>` : ''}
    ${agents ? `<span class="cap">Agents</span>${agents}` : '<span class="mono dim">no agent running here</span>'}${pr}
    <a class="pr-link" href="#" data-act="open-workspace" data-arg="${attr(thread.workspaceId)}">${icons.external()}Open workspace</a>
    ${ui.opened?.id === thread.workspaceId ? `<span class="mono" style="color:${ui.opened.ok ? 'var(--ready-text)' : 'var(--danger)'}">${esc(ui.opened.text)}</span>` : ''}
  </div>`
}

function threadRow(thread: Thread): string {
  const open = ui.expanded === thread.workspaceId
  const active = thread.group === 'waiting' || thread.group === 'working'
  const lead = leadAgent(thread)
  const tag = thread.pr ? `#${thread.pr.number}` : thread.activeAt && !active ? duration(thread.activeAt) : ''
  const markColor = thread.group === 'idle' ? 'var(--dim)' : MARK_COLORS[thread.group]
  const sub =
    active && lead && !open
      ? `<div class="sub">${esc(`${lead.agent || 'agent'} · ${lead.title ?? thread.summary}`)}${thread.activeAt ? ` · ${duration(thread.activeAt)}` : ''}</div>`
      : ''
  return `<div>
    <button class="trow r" data-act="thread" data-arg="${attr(thread.workspaceId)}" aria-expanded="${open}" title="${attr(thread.summary)}">${rowIcon(thread)}
      <span class="ti">${esc(thread.name)}</span>
      <span class="br">${esc(thread.branch && thread.branch !== thread.name ? thread.branch : '')}</span>
      <span class="tag">${esc(tag)}</span>
      <span class="mark" style="color:${markColor}">${stateMark(thread)}</span>
    </button>${sub}${open ? threadDetails(thread) : ''}
  </div>`
}

function groupSection(group: ProjectSnapshot['groups'][number], forceOpen: boolean): string {
  const stored = ui.folded[group.id]
  const open = forceOpen || (stored ?? !FOLDED_AT_START.has(group.id))
  return `<div class="sec">
    <button class="gh" data-act="group" data-arg="${group.id}" aria-expanded="${open}">
      <span class="chev">${open ? icons.chevronDown() : icons.chevronRight()}</span>${square(GROUP_COLORS[group.id])}<span class="label">${esc(group.label)}</span>
      <span class="n end">${plural(group.threads.length, 'thread')}</span>
    </button>
    ${open ? group.threads.map(threadRow).join('') : ''}
  </div>`
}

/** Threads whose workspace is gone: one collapsed group, each row opens its pull request. */
function historySection(history: ProjectSnapshot['history']): string {
  if (history.length === 0) return ''
  const open = ui.historyOpen
  const rows = history
    .map(
      (entry) => `<button class="trow r" data-act="external" data-arg="${attr(entry.prUrl)}" aria-label="${attr(`${entry.name}, PR #${entry.prNumber} ${entry.prState.toLowerCase()}`)}">${icons.external()}
      <span class="ti">${esc(entry.name)}</span>
      <span class="br">${esc(entry.branch && entry.branch !== entry.name ? entry.branch : '')}</span>
      <span class="tag">#${entry.prNumber} ${entry.prState.toLowerCase()} ${ago(entry.closedAt)}</span>
    </button>`
    )
    .join('')
  return `<div class="sec">
    <button class="gh" data-act="history" aria-expanded="${open}">
      <span class="chev">${open ? icons.chevronDown() : icons.chevronRight()}</span>${square(GROUP_COLORS.resolved)}<span class="label">Done · ${history.length}</span>
      <span class="n end">workspace removed</span>
    </button>
    ${open ? rows : ''}
  </div>`
}

function progressStrip(current: ProjectSnapshot): string {
  const progress = summarizeProgress(current.groups, current.history.length)
  // One group alone makes a bar of one colour that says nothing: leave it out until there is a mix.
  if (progress.total === 0 || progress.segments.length < 2) return ''
  const live = [
    progress.waitingAgents
      ? `<span style="color:var(--waiting-text)">${plural(progress.waitingAgents, 'agent')} ${progress.waitingAgents === 1 ? 'needs' : 'need'} you</span>`
      : '',
    progress.workingAgents ? `<span style="color:var(--working)">${plural(progress.workingAgents, 'agent')} running</span>` : ''
  ]
    .filter(Boolean)
    .join(' ')
  return `<div class="col">
    <div class="row between mono"><span class="muted">${progress.resolved} resolved, ${progress.total - progress.resolved} active</span><span>${live}</span></div>
    <div class="bar">${progress.segments
      .map((segment) => `<span title="${attr(`${segment.label}: ${segment.count} (${segment.share}%)`)}" style="width:${segment.share}%;background:${GROUP_COLORS[segment.id]}"></span>`)
      .join('')}</div>
  </div>`
}

function searchField(id: string, value: string, placeholder: string, refresh: boolean): string {
  return `<div class="field">${icons.search()}
    <label for="${id}" style="position:absolute;left:-9999px">${esc(placeholder)}</label>
    <input id="${id}" data-model="${id}" type="search" value="${attr(value)}" placeholder="${attr(placeholder)}" autocomplete="off" spellcheck="false">
    ${refresh ? `<button class="icon-btn" data-act="refresh" aria-label="Refresh" title="Read agents and pull requests again" ${ui.overviewLoading ? 'disabled' : ''}><span class="${ui.overviewLoading ? 'spin' : ''}">${icons.refresh()}</span></button>` : ''}
  </div>`
}

function threadsView(): string {
  const current = ui.overview
  if (!current) {
    return ui.overviewError
      ? `<div class="status danger" role="alert"><span>Threads are unavailable: ${esc(ui.overviewError)}</span></div>`
      : skeleton()
  }
  if (current.kind !== 'project') return `<div class="card dashed"><span class="text">${esc(current.message)}</span></div>`
  const all = current.groups.filter((group) => group.threads.length > 0)
  const searching = ui.query.trim() !== ''
  const groups = filterThreads(all, ui.query).filter((group) => group.threads.length > 0)
  const body =
    all.length === 0 && current.history.length === 0
      ? `<div class="card dashed"><span class="title" style="font-weight:500">No threads yet</span>
         <span class="text">Workspaces of this project show up here with their agents and pull requests.</span></div>`
      : groups.length === 0 && (searching || current.history.length === 0)
        ? `<span class="muted" style="font-size:12px">No thread matches “${esc(ui.query)}”.</span>`
        : `<div>${groups.map((group) => groupSection(group, searching)).join('')}${searching ? '' : historySection(current.history)}</div>`
  return `${progressStrip(current)}
    ${searchField('q', ui.query, 'Search threads', true)}
    ${ui.overviewError ? `<div class="status danger" role="alert"><span>${esc(ui.overviewError)}</span></div>` : ''}
    ${current.prStatus.kind === 'unavailable' ? `<div class="status warn" role="status"><span>PR status unavailable. ${esc(current.prStatus.reason)}</span></div>` : ''}
    ${body}`
}

/** Two compact buttons above the thread list; the one pressed opens its form right under the bar. */
function actionBar(project: ProjectView): string {
  const button = (id: Exclude<Extra, null>, icon: string, label: string, title: string) =>
    `<button class="btn quiet${ui.extra === id ? ' on' : ''}" data-act="extra" data-arg="${id}" aria-expanded="${ui.extra === id}" aria-controls="extra-body" title="${attr(title)}">${icon}${label}</button>`
  const bot = project.bot
  return `<div class="actions"><div class="row">
      ${button('bot', icons.bot(), 'Project bot', bot ? bot.name : 'Coordinates from chat, Slack and GitHub')}
      ${button('coordinator', icons.play(), 'Start a coordinator', `${project.coordinatorAgent} plans and hands out tasks`)}
    </div>
    ${ui.extra ? `<div class="extra-body" id="extra-body">${ui.extra === 'bot' ? botBody(project) : coordinatorBody(project)}</div>` : ''}
  </div>`
}

function botBody(project: ProjectView): string {
  const bot = project.bot
  const setup = ui.botSetup
  if (bot) {
    return `<span class="note-text">Its chat, Needs you, workers and schedules are in Orca. It reads this project's goal, instructions and memory through project_context.</span>
      <div class="row between">
        <button class="btn quiet" data-act="bot-prepare" ${ui.busy ? 'disabled' : ''}>${icons.refresh()}Update SOUL.md</button>
        <button class="btn" data-act="bot-open" data-arg="${attr(bot.workspaceId)}">Open bot</button>
      </div>
      ${setup ? `<span class="mono muted">${esc(setup.message)}</span>` : ''}`
  }
  return `<span class="note-text">Orca runs the bot: its chat, Needs you, workers and schedules. Project Brain gives it ${esc(project.name)}'s goal, instructions and memory.</span>
    ${
      setup
        ? `<div class="col">${setup.steps.map((step, index) => `<span style="font-size:12px">${index + 1}. ${esc(step)}</span>`).join('')}
           <span class="cap">First message to the bot</span><pre>${esc(`Set yourself up from ${setup.soulPath}: copy it word for word as your SOUL.md and follow it.`)}</pre></div>`
        : ''
    }
    <div class="row"><button class="btn" data-act="bot-prepare" ${ui.busy ? 'disabled' : ''}>${setup ? 'Write SOUL.md again' : 'Set up'}</button></div>`
}

function agentPicker(project: ProjectView): string {
  const fallback = { id: project.coordinatorAgent, name: project.coordinatorAgent, default: false }
  const agents = ui.agents?.length ? ui.agents : [fallback]
  const note = ui.agentsFailed ? 'Could not load agents' : ui.agents?.length === 0 ? 'No agents found' : ''
  const selected = ui.agent || project.coordinatorAgent
  return `<label class="row" style="gap:6px"><span class="cap">Agent</span>
    <select data-model="agent" aria-label="Coordinator agent">${agents
      .map((agent) => `<option value="${attr(agent.id)}" ${agent.id === selected ? 'selected' : ''}>${esc(agent.name)}${agent.default ? ' (default)' : ''}</option>`)
      .join('')}</select></label>${note ? `<span class="mono muted" role="status">${esc(note)}, using ${esc(project.coordinatorAgent)}</span>` : ''}`
}

function coordinatorBody(project: ProjectView): string {
  return `<textarea id="task" data-model="task" rows="3" placeholder="What should the team do? Leave empty to just start.">${esc(ui.task)}</textarea>
    <div class="row between">${agentPicker(project)}
      <button class="btn" data-act="coordinator" ${ui.busy ? 'disabled' : ''}>Start</button></div>
    <span class="mono muted">Opens as a chat or a terminal, as Orca's Chat | CLI setting says.<br>⌘↵ starts it.</span>
    <span class="mono muted">Needs orchestration: turn it on in Settings → Experimental.</span>`
}

function threadsTab(project: ProjectView): string {
  const current = ui.overview
  const updated = current?.kind === 'project' ? `updated ${ago(current.updatedAt)} · ` : ''
  return `${actionBar(project)}${threadsView()}
    <span class="legend">${updated}review = open PR · merging = approved or auto-merge</span>`
}

function section(title: string, color: string, meta: string, body: string): string {
  return `<div class="sec"><div class="gh">${square(color)}<span class="label">${esc(title)}</span><span class="n mono end">${esc(meta)}</span></div>
    <div class="body">${body}</div></div>`
}

const percent = (length: number): number => Math.round((length / INSTRUCTIONS_LIMIT) * 100)
const counter = (length: number): string => `${length.toLocaleString('en')} / 16,000 · ${percent(length)}%`
const usageBar = (length: number): string => {
  const tone = percent(length) > 90 ? 'var(--waiting)' : 'var(--working)'
  return `<div class="bar thin"><span style="width:${Math.min(100, percent(length))}%;background:${tone}"></span><span class="rest"></span></div>`
}

/** The empty file (or only the template's hint comment): the same card in Setup and in View. */
const noInstructions = (off: boolean): string =>
  `<div class="card dashed"><span class="title" style="font-weight:500">No instructions yet</span>
    <span class="text">Rules every agent in this project follows: language, branches, who merges.</span>
    <div><button class="btn" data-act="edit-instructions" ${ui.busy || off ? 'disabled' : ''}>Write instructions</button></div></div>`

function instructionsBody(project: ProjectView): string {
  const off = !project.enabled
  const file = ui.instructions?.projectId === project.projectId ? ui.instructions : null
  const text = file ? stripComments(file.content) : ''
  const empty = file ? !instructionsText(file.content) : false
  return `${usageBar(project.instructionsLength)}
    ${!file ? '' : empty ? noInstructions(off) : `<div class="md peek" inert aria-hidden="true">${renderMarkdown(text)}</div>`}
    <div class="row between"><div class="row">${
      file && !empty
        ? `<button class="btn" data-act="view-instructions">View</button>
           <button class="btn quiet" data-act="edit-instructions" ${ui.busy || off ? 'disabled' : ''}>Edit</button>`
        : ''
    }</div>
      <button class="link-btn" data-act="open-instructions" title="${attr(project.instructionsPath)}" ${ui.busy || off ? 'disabled' : ''}>Open in editor ${icons.external()}</button></div>
    <span class="note-text">Every agent gets INSTRUCTIONS.md with its first prompt.</span>`
}

/** What agents get is the file without hint comments and heading, so that is what the limit cuts. */
const truncated = (editor: NonNullable<typeof ui.editor>): boolean => instructionsText(editor.draft).length > INSTRUCTIONS_LIMIT

/** Counter, bar and Unsaved: redrawn in place on every keystroke. */
function editorMeta(editor: NonNullable<typeof ui.editor>): string {
  const length = editor.draft.length
  const over = truncated(editor)
  return `${usageBar(length)}
    <div class="row between"><span class="mono unsaved">${editor.draft !== editor.orig ? 'Unsaved' : ''}</span>
      <span class="mono ${over ? '' : 'muted'}" ${over ? 'style="color:var(--waiting-text)"' : ''}>${counter(length)}</span></div>`
}

/** Which warnings show; the live region is rewritten only when this changes. */
const warningKey = (editor: NonNullable<typeof ui.editor>): string =>
  `${truncated(editor) ? 'over' : ''}${editor.conflict ? 'conflict' : ''}`

function editorWarnings(editor: NonNullable<typeof ui.editor>): string {
  return `${
    truncated(editor)
      ? '<div class="status warn"><span>Agents get the first 16,000 characters with the prompt and a pointer to the rest.</span></div>'
      : ''
  }${
    editor.conflict
      ? '<div class="status warn"><span>INSTRUCTIONS.md changed on disk while you edited. <button class="link-btn" data-act="reload-instructions">Reload from disk</button> or Save to overwrite.</span></div>'
      : ''
  }`
}

const instructionsSaveDisabled = (editor: NonNullable<typeof ui.editor>, off: boolean): boolean =>
  ui.busy || off || (editor.draft === editor.orig && !editor.conflict)

function instructionsView(project: ProjectView, editor: NonNullable<typeof ui.editor>): string {
  const off = !project.enabled
  if (editor.mode === 'edit') {
    return `<div class="col">
      <div class="row">${square('var(--working)')}<span class="grow trunc" style="font-weight:600;color:var(--strong)">Edit instructions</span>
        <button class="btn quiet" data-act="cancel-edit">Cancel</button>
        <button class="btn" id="ins-save" data-act="save-instructions" ${instructionsSaveDisabled(editor, off) ? 'disabled' : ''}>Save <span class="kbd">⌘S</span></button></div>
      ${
        editor.pending
          ? `<div class="row" style="padding-left:22px"><span class="mono muted" role="status">Drop unsaved changes?</span><button class="btn danger" data-act="drop-draft">Drop</button><button class="btn quiet" data-act="keep-editing">Keep editing</button></div>`
          : ''
      }
      <div class="col" id="ins-meta">${editorMeta(editor)}</div>
      <!-- The newline after <textarea> is on purpose: the HTML parser drops exactly one there, so a draft that starts with a newline keeps it and no newline is added. -->
      <div class="col" id="ins-warn" role="status" data-key="${warningKey(editor)}">${editorWarnings(editor)}</div>
      <textarea class="editor" id="instructions-editor" data-model="ins" aria-label="INSTRUCTIONS.md" spellcheck="false" ${ui.busy ? 'readonly' : ''}>\n${esc(editor.draft)}</textarea>
    </div>`
  }
  const file = ui.instructions
  const text = stripComments(file?.content ?? '')
  const empty = !instructionsText(file?.content ?? '')
  return `<div class="col">
    <div class="row"><button class="icon-btn" data-act="close-instructions" aria-label="Back to Setup">${icons.back()}</button>${square('var(--working)')}
      <span class="grow trunc" style="font-weight:600;color:var(--strong)">Instructions</span>
      <button class="btn quiet" data-act="edit-instructions" ${ui.busy || off ? 'disabled' : ''}>Edit</button></div>
    <span class="mono muted" style="padding-left:22px">${counter(file?.content.length ?? 0)}${file && file.mtimeMs ? ` · updated ${ago(file.mtimeMs)}` : ''}</span>
    ${empty ? noInstructions(off) : `<div class="sec"><div class="md">${renderMarkdown(text)}</div></div>`}
  </div>`
}

function setupTab(project: ProjectView): string {
  if (ui.editor) return instructionsView(project, ui.editor)
  const draft = ui.goalDraft ?? project.goal
  const dirty = ui.goalDraft !== null && ui.goalDraft !== project.goal
  const off = !project.enabled
  const help = ui.importHelp
  return `<div>
    ${section(
      'Goal',
      'var(--working)',
      'every agent reads it first',
      `<div class="field"><input id="goal" data-model="goal" value="${attr(draft)}" maxlength="280" placeholder="One sentence every agent reads first" aria-label="Project goal" ${off ? 'disabled' : ''}>
        <button class="btn quiet save" data-act="save-goal" ${dirty && !ui.busy && !off ? '' : 'disabled'}>Save</button></div>
       ${dirty ? '<span class="mono unsaved">Unsaved · Enter to save</span>' : ''}`
    )}
    ${section(
      'Instructions',
      percent(project.instructionsLength) > 90 ? 'var(--waiting)' : 'var(--working)',
      counter(project.instructionsLength),
      instructionsBody(project)
    )}
    ${section(
      'Add to agents',
      project.enabled ? 'var(--ready)' : 'var(--idle)',
      ENABLED_BY[project.enabledBy],
      `<div class="row between"><span style="font-size:12px">Add to agents in this project</span>
        <button class="switch" role="switch" aria-checked="${project.enabled}" aria-label="Add to agents in this project" data-act="toggle" ${ui.busy ? 'disabled' : ''}></button></div>`
    )}
    ${section(
      'Storage',
      'var(--idle)',
      '',
      `<span class="mono dim trunc" title="${attr(project.homePath)}">${esc(shortPath(project.homePath))}</span>`
    )}
    ${section(
      'Import',
      'var(--resolved)',
      'a project brain from a bundle',
      `<div class="row between"><span class="note-text">Bring a project over from a bundle.</span>
        <button class="link-btn" data-act="import-help" aria-expanded="${help}" aria-controls="import-body">How to import</button></div>
       ${
         help
           ? `<div class="col" id="import-body"><span class="note-text">Put a bundle (a .zip or a folder with bundle.json) in <span class="mono">${esc(shortPath(project.inboxPath))}</span>. It shows up above the tabs; nothing is imported until you press Import.</span>
              <div class="row between"><span class="cap">Prompt for Claude</span><button class="btn quiet" data-act="copy-prompt">${icons.copy()}${ui.copied ? 'Copied' : 'Copy'}</button></div>
              <pre>${esc(BUNDLE_PROMPT)}</pre></div>`
           : ''
       }`
    )}
  </div>`
}

function noteView(note: Note, readOnly: boolean): string {
  const updated = Date.parse(note.updated)
  return `<div class="col">
    <div class="row"><button class="icon-btn" data-act="close-note" aria-label="All notes">${icons.back()}</button>${square('var(--working)')}
      <span class="grow trunc" style="font-weight:600;color:var(--strong)">${esc(note.title)}</span>
      ${ui.confirmDelete ? '' : `<button class="btn danger" data-act="ask-delete" ${ui.busy || readOnly ? 'disabled' : ''} aria-label="Delete note">${icons.trash()}</button>`}</div>
    ${
      ui.confirmDelete
        ? `<div class="row" style="padding-left:22px"><span class="mono muted" role="status">Delete this note?</span><button class="btn danger" data-act="delete-note" data-arg="${attr(note.name)}" aria-label="Yes, delete note" ${ui.busy || readOnly ? 'disabled' : ''}>Yes</button><button class="btn quiet" data-act="cancel-delete">No</button></div>`
        : ''
    }
    <span class="mono muted" style="padding-left:22px">${esc(note.description)}${Number.isFinite(updated) ? ` · updated ${ago(updated)}` : ''}</span>
    <div class="sec"><div class="md">${renderMarkdown(withoutTitleHeading(note.content, note.title))}</div></div>
  </div>`
}

function noteRow(note: NoteSummary): string {
  const updated = Date.parse(note.updated)
  return `<div class="r flush">
    <button class="link ti note-title" title="${attr(note.title)}" data-act="note" data-arg="${attr(note.name)}">${esc(note.title)}</button>
    <span class="br">${esc(note.description)}</span>
    <span class="tag">${Number.isFinite(updated) ? duration(updated) : ''}</span></div>`
}

function memoryTab(project: ProjectView): string {
  if (ui.note) return noteView(ui.note, !project.enabled)
  if (project.notes.length === 0) {
    return `<div class="card dashed"><span class="title" style="font-weight:500">No memory yet</span>
      <span class="text">Agents save what a later session needs. Notes show up here.</span></div>`
  }
  const filter = ui.noteQuery.trim().toLowerCase()
  const shown = filter
    ? project.notes.filter((note) => `${note.title} ${note.description}`.toLowerCase().includes(filter))
    : project.notes
  const percent = Math.max(1, Math.round((project.notes.length / NOTES_LIMIT) * 100))
  return `<div class="col">
      <div class="row between mono"><span class="muted">${project.notes.length} of ${NOTES_LIMIT} notes</span><span class="dim">Agents save notes here</span></div>
      <div class="bar"><span style="width:${percent}%;background:var(--working)"></span><span class="rest"></span></div>
    </div>
    ${searchField('nq', ui.noteQuery, `Search ${plural(project.notes.length, 'note')}`, false)}
    <div class="sec"><div class="gh">${square('var(--working)')}<span class="label">Notes</span>
      <span class="n">${filter ? plural(shown.length, 'match') : ''}</span></div>
      ${shown.length ? shown.map(noteRow).join('') : `<span class="muted" style="font-size:12px">No note matches “${esc(ui.noteQuery)}”.</span>`}
    </div>`
}

function turnOn(project: ProjectView): string {
  return `<div class="card">
    <span class="title">Give every agent this project's context</span>
    <span class="text">A goal, instructions and shared memory, added to each agent Orca starts in ${esc(project.name)}. Nothing changes until you turn it on.</span>
    <div class="row between"><button class="btn" data-act="turn-on" ${ui.busy ? 'disabled' : ''}>Turn on</button><span class="mono faint">${ENABLED_BY[project.enabledBy]}</span></div>
  </div>`
}

const skeleton = (): string =>
  `<div class="skeleton" role="status" aria-busy="true" aria-label="Loading"><span style="width:60%"></span><span style="width:85%"></span><span style="width:40%"></span></div>`

/** Always at the bottom of the panel: a bug or an idea goes to the repository's issue forms. */
const footer = (): string =>
  `<div class="foot"><a href="#" class="report" data-act="external" data-arg="${attr(REPORT_URL)}" title="Report a bug or suggest a feature on GitHub">${icons.flag()}Report${icons.external()}</a></div>`

const HOST_WORDS = { server: 'on Orca server', ssh: 'on SSH host', wsl: 'in WSL' } as const

/** Inline `code` in a step, the rest escaped. */
const stepHtml = (text: string): string =>
  esc(text).replace(/`([^`]+)`/g, '<code>$1</code>')

/**
 * A workspace on another Orca host: Project Brain for it runs there, so this panel shows where,
 * how to set it up, and the project's threads as Orca reports them.
 */
function remoteView(current: RemoteSnapshot): string {
  const where = current.host.name ?? (current.host.kind === 'server' ? 'a paired computer' : current.host.hostId.replace(/^ssh:/, ''))
  const all = current.groups.filter((group) => group.threads.length > 0)
  const steps = current.steps.length
    ? `<ol class="steps">${current.steps.map((step) => `<li>${stepHtml(step)}</li>`).join('')}</ol>`
    : ''
  const threads = all.length
    ? `<div>${all.map((group) => groupSection(group, false)).join('')}</div>`
    : `<span class="muted" style="font-size:12px">No workspaces of this project on ${esc(where)} yet.</span>`
  return `<div class="panel">
    <div class="head">
      <h1 class="trunc" title="${attr(current.projectName)}">${esc(current.projectName)}</h1>
      <span class="state remote" title="${attr(current.host.hostId)}">● ${esc(HOST_WORDS[current.host.kind])} ${esc(where)}</span>
    </div>
    <div class="card remote" role="note">
      <span class="title">Project Brain runs where the agents run</span>
      <span class="text">${esc(current.message)}</span>${steps}
    </div>
    ${searchField('q', ui.query, 'Search threads', true)}
    ${threads}
    <span class="legend">updated ${ago(current.updatedAt)} · states from Orca; pull requests show on the server</span>
    ${footer()}</div>`
}

function view(): string {
  const state = ui.panel
  if (state === null) return `<div class="panel">${skeleton()}</div>`
  if (!state.project && ui.overview?.kind === 'remote') return remoteView(ui.overview)
  if (!state.project) {
    return `<div class="panel"><div class="card dashed"><span class="title" style="font-weight:500">No project here</span>
      <span class="text">${esc(state.reason ?? 'Open a workspace to see its project.')}</span></div>${footer()}</div>`
  }
  const project = state.project
  // Off: the tabs stay, Threads holds the Turn on card, Setup and Memory are read-only.
  const content = `${tabs(project)}<div role="tabpanel" id="panel-${ui.tab}" aria-labelledby="tab-${ui.tab}">${
    ui.tab === 'threads' ? (project.enabled ? threadsTab(project) : turnOn(project)) : ui.tab === 'setup' ? setupTab(project) : memoryTab(project)
  }</div>`
  return `<div class="panel">${header(project)}${statusLine()}${importCard(project)}${content}${footer()}</div>`
}

// ---------- rendering ----------

const root = document.getElementById('root')!
/** CSS selector to focus after the next render (the focused element is rebuilt, so focus would fall to body). */
let focusAfter = ''

let pendingFocus: { act: string; arg: string } | null = null

function render(): void {
  const active = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null
  const focusId = active && root.contains(active) ? active.id : ''
  // Buttons have no id: remember which action they trigger and refocus that one.
  const focusAct = active && root.contains(active) && !focusId ? active.dataset.act : undefined
  const focusArg = active?.dataset.arg ?? ''
  const selection = focusId && 'selectionStart' in active! ? [active!.selectionStart, active!.selectionEnd] : null
  const scroll = document.scrollingElement?.scrollTop ?? 0
  const innerScroll = focusId && active!.tagName === 'TEXTAREA' ? active!.scrollTop : 0
  // The editor's textarea node stays: replacing it would cost undo history and a running IME composition.
  const editing = ui.editor?.mode === 'edit' ? (document.getElementById('instructions-editor') as HTMLTextAreaElement | null) : null
  const html = view()
  const next = document.createElement('div')
  next.innerHTML = html
  const fresh = next.querySelector('#instructions-editor')
  let redrawn = false
  if (editing && fresh && root.contains(editing)) {
    // From the textarea up to the root: keep the live node, replace everything around it with the fresh nodes.
    let live: Element = editing
    let target: Element = fresh
    while (live !== root) {
      const liveParent = live.parentElement!
      const targetParent = target.parentElement!
      const before = Array.from(targetParent.children).slice(0, Array.from(targetParent.children).indexOf(target))
      const after = Array.from(targetParent.children).slice(before.length + 1)
      Array.from(liveParent.children).forEach((child) => child !== live && child.remove())
      live.before(...before)
      live.after(...after)
      if (liveParent !== root) {
        Array.from(liveParent.attributes).forEach((attribute) => liveParent.removeAttribute(attribute.name))
        Array.from(targetParent.attributes).forEach((attribute) => liveParent.setAttribute(attribute.name, attribute.value))
      }
      live = liveParent
      target = targetParent
    }
    // The kept node does not take the fresh one's attributes: no typing while a save runs, it would be lost.
    editing.readOnly = ui.busy
    // Reload from disk then Drop sets a different draft: the text follows it (and the caret cannot be kept).
    if (editing.value !== ui.editor!.draft) {
      editing.value = ui.editor!.draft
      redrawn = true
    }
  } else {
    root.innerHTML = html
  }
  if (focusId) {
    const next = document.getElementById(focusId) as HTMLInputElement | HTMLTextAreaElement | null
    if (next) {
      next.focus()
      if (selection && selection[0] !== null && !redrawn) next.setSelectionRange(selection[0], selection[1])
      next.scrollTop = innerScroll
    }
  } else {
    // A button that is disabled while busy cannot take focus: remember it and retry on a later render.
    if (focusAct) pendingFocus = { act: focusAct, arg: focusArg }
    else if (active && root.contains(active)) pendingFocus = null
    if (pendingFocus) {
      const { act, arg } = pendingFocus
      const next = Array.from(root.querySelectorAll<HTMLElement>('[data-act]')).find(
        (element) => element.dataset.act === act && (element.dataset.arg ?? '') === arg
      )
      next?.focus()
      if (next && document.activeElement === next) pendingFocus = null
    }
  }
  if (focusAfter) {
    document.querySelector<HTMLElement>(focusAfter)?.focus()
    focusAfter = ''
  }
  if (document.scrollingElement) document.scrollingElement.scrollTop = scroll
}

// ---------- actions ----------

/** Runs `next` now, or after the person agrees to drop an unsaved draft of INSTRUCTIONS.md. */
function guarded(next: () => void): void {
  const editor = ui.editor
  if (editor?.mode === 'edit' && editor.draft !== editor.orig) {
    editor.pending = next
    focusAfter = '[data-act="keep-editing"]'
    render()
  } else {
    next()
  }
}

const actions: Record<string, (arg: string, element: HTMLElement) => void> = {
  tab: (arg) =>
    guarded(() => {
      ui.editor = null
      ui.tab = arg as Tab
      keep('tab', ui.tab)
      render()
    }),
  'dismiss-status': () => {
    ui.status = null
    render()
  },
  refresh: () => void loadOverview(true),
  history: () => {
    ui.historyOpen = !ui.historyOpen
    render()
  },
  group: (arg) => {
    const id = arg as GroupId
    const open = ui.folded[id] ?? !FOLDED_AT_START.has(id)
    ui.folded = { ...ui.folded, [id]: !open }
    keep('groups', ui.folded)
    render()
  },
  thread: (arg) => {
    ui.expanded = ui.expanded === arg ? null : arg
    keep('expanded', ui.expanded)
    render()
  },
  'open-workspace': (arg) => {
    const name = ui.overview?.kind === 'project'
      ? ui.overview.groups.flatMap((group) => group.threads).find((thread) => thread.workspaceId === arg)?.name
      : undefined
    request('overview.open', { workspaceId: arg })
      .then(() => {
        ui.opened = { id: arg, ok: true, text: `showing ${name ?? 'the workspace'} in Orca` }
        render()
      })
      .catch((error: unknown) => {
        ui.opened = { id: arg, ok: false, text: `could not open it: ${(error as Error).message}` }
        render()
      })
  },

  external: (arg) => {
    if (orca.shell) void orca.shell.openExternal(arg)
    else window.open(arg, '_blank', 'noopener')
  },
  extra: (arg) => {
    ui.extra = ui.extra === arg ? null : (arg as Extra)
    keep('extra', ui.extra)
    ensureAgents()
    render()
  },
  'bot-prepare': () =>
    void run(async () => {
      const result = (await request('bot.prepare', {})) as BotSetup
      ui.botSetup = result
      return result
    }),
  'bot-open': (arg) => void run(() => request('bot.open', { workspaceId: arg })),
  coordinator: () =>
    void run(async () => {
      const result = await request('coordinator.start', { task: ui.task, ...(ui.agent ? { agent: ui.agent } : {}) })
      ui.task = ''
      return result
    }),
  'turn-on': () => void run(() => request('project.setEnabled', { enabled: true })),
  toggle: () => {
    const enabled = ui.panel?.project?.enabled ?? false
    void run(() => request('project.setEnabled', { enabled: !enabled }))
  },
  'save-goal': () => {
    // Nothing edited: ui.goalDraft is null, and saving then would wipe the goal.
    if (ui.goalDraft === null) return
    void run(async () => {
      const result = await request('project.setGoal', { goal: ui.goalDraft ?? '' })
      ui.goalDraft = null
      return result
    })
  },
  'open-instructions': () => void run(() => request('instructions.open', {})),
  'view-instructions': () => {
    const text = ui.instructions?.content ?? ''
    ui.editor = { mode: 'view', projectId: ui.instructions?.projectId ?? '', draft: text, orig: text, base: ui.instructions?.mtimeMs ?? 0, conflict: false, pending: null }
    focusAfter = '[data-act="close-instructions"]'
    render()
  },
  'close-instructions': () => {
    ui.editor = null
    focusAfter = '[data-act="view-instructions"]'
    render()
  },
  'edit-instructions': () => {
    const text = ui.instructions?.content ?? ''
    ui.editor = { mode: 'edit', projectId: ui.instructions?.projectId ?? '', draft: text, orig: text, base: ui.instructions?.mtimeMs ?? 0, conflict: false, pending: null }
    focusAfter = '#instructions-editor'
    render()
  },
  // Cancel, Esc, a tab switch and Reload all leave through guarded(): a draft is never dropped silently.
  'cancel-edit': () =>
    guarded(() => {
      ui.editor = null
      focusAfter = '[data-act="edit-instructions"]'
      render()
    }),
  'reload-instructions': () =>
    guarded(() => {
      const file = ui.instructions
      if (!file || !ui.editor) return
      ui.editor = { ...ui.editor, draft: file.content, orig: file.content, base: file.mtimeMs, conflict: false, pending: null }
      focusAfter = '#instructions-editor'
      render()
    }),
  'drop-draft': () => {
    const next = ui.editor?.pending
    if (ui.editor) ui.editor.pending = null
    next?.()
  },
  'keep-editing': () => {
    if (ui.editor) ui.editor.pending = null
    focusAfter = '#instructions-editor'
    render()
  },
  'save-instructions': () => {
    const editor = ui.editor
    if (editor?.mode !== 'edit' || instructionsSaveDisabled(editor, !ui.panel?.project?.enabled)) return
    void run(async () => {
      const result = await request('instructions.save', { projectId: editor.projectId, content: editor.draft, baseMtimeMs: editor.base, force: editor.conflict })
      if (!result.saved) {
        // Changed on disk: the draft stays, the warning offers Reload or Save to overwrite.
        editor.conflict = true
        return { message: '' }
      }
      ui.editor = null
      return result
    })
  },
  'import-help': () => {
    ui.importHelp = !ui.importHelp
    render()
  },
  'copy-prompt': () => {
    void navigator.clipboard
      ?.writeText(BUNDLE_PROMPT)
      .then(() => {
        ui.copied = true
        render()
        setTimeout(() => {
          ui.copied = false
          render()
        }, 1500)
      })
      .catch(() => undefined)
  },
  'choose-import': (arg) => {
    ui.chosenImport = arg
    render()
  },
  import: (arg) =>
    void run(async () => {
      const result = await request('project.import', { id: arg })
      ui.chosenImport = null
      return result
    }),
  'dismiss-import': (arg) =>
    void run(async () => {
      const result = await request('project.dismissImport', { id: arg })
      ui.chosenImport = null
      return result
    }),
  note: (arg) => {
    request('memory.read', { name: arg })
      .then((note: Note) => {
        ui.note = note
        ui.confirmDelete = false
        render()
      })
      .catch((error: unknown) => {
        ui.status = { tone: 'danger', text: (error as Error).message }
        render()
      })
  },
  'close-note': () => {
    if (ui.note) focusAfter = `[data-act="note"][data-arg="${CSS.escape(ui.note.name)}"]`
    ui.note = null
    ui.confirmDelete = false
    render()
  },
  'ask-delete': () => {
    ui.confirmDelete = true
    focusAfter = '[data-act="cancel-delete"]'
    render()
  },
  'cancel-delete': () => {
    ui.confirmDelete = false
    focusAfter = '[data-act="ask-delete"]'
    render()
  },
  'delete-note': (arg) =>
    void run(async () => {
      const result = await request('memory.delete', { name: arg })
      ui.note = null
      ui.confirmDelete = false
      return result
    })
}

root.addEventListener('click', (event) => {
  const target = (event.target as HTMLElement).closest<HTMLElement>('[data-act]')
  if (!target || !root.contains(target)) return
  if (target.tagName === 'A') event.preventDefault()
  if ((target as HTMLButtonElement).disabled) return
  actions[target.dataset.act!]?.(target.dataset.arg ?? '', target)
})

root.addEventListener('input', (event) => {
  const target = event.target as HTMLInputElement | HTMLTextAreaElement
  switch (target.dataset.model) {
    case 'q':
      ui.query = target.value
      break
    case 'nq':
      ui.noteQuery = target.value
      break
    case 'goal':
      ui.goalDraft = target.value
      break
    case 'ins': {
      // Redrawn in place: a full render would cost the caret and the scroll position.
      const editor = ui.editor!
      editor.draft = target.value
      const meta = document.getElementById('ins-meta')
      if (meta) meta.innerHTML = editorMeta(editor)
      const warn = document.getElementById('ins-warn')
      if (warn && warn.dataset.key !== warningKey(editor)) {
        warn.dataset.key = warningKey(editor)
        warn.innerHTML = editorWarnings(editor)
      }
      const save = document.getElementById('ins-save') as HTMLButtonElement | null
      if (save) save.disabled = instructionsSaveDisabled(editor, !ui.panel?.project?.enabled)
      return
    }
    case 'task':
      ui.task = target.value
      return // The textarea keeps its own text; nothing else depends on it.
    default:
      return
  }
  render()
})

root.addEventListener('change', (event) => {
  const target = event.target as HTMLSelectElement
  if (target.dataset.model === 'agent') ui.agent = target.value
})

// Escape steps back one level: cancel a pending delete or drop, leave the note or instructions, then clear the notes filter.
document.addEventListener('keydown', (event) => {
  const editor = ui.tab === 'setup' ? ui.editor : null
  if (editor?.mode === 'edit' && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
    event.preventDefault()
    actions['save-instructions']!('', document.body)
    return
  }
  if (event.key === 'Escape' && editor) {
    if (editor.pending) actions['keep-editing']!('', document.body)
    else actions[editor.mode === 'edit' ? 'cancel-edit' : 'close-instructions']!('', document.body)
    return
  }
  if (event.key !== 'Escape' || ui.tab !== 'memory') return
  if (ui.note) {
    if (ui.confirmDelete) actions['cancel-delete']!('', document.body)
    else actions['close-note']!('', document.body)
  } else if (ui.noteQuery) {
    ui.noteQuery = ''
    focusAfter = '#nq'
    render()
  }
})

root.addEventListener('keydown', (event) => {
  const target = event.target as HTMLElement
  if (target.getAttribute('role') === 'tab') {
    const next = tabForKey<Tab>(['threads', 'setup', 'memory'], ui.tab, event.key)
    if (next) {
      event.preventDefault()
      actions.tab!(next, target)
      document.getElementById(`tab-${next}`)?.focus()
    }
    return
  }
  if (target.dataset.model === 'goal' && event.key === 'Enter') actions['save-goal']!('', target)
  if (target.dataset.model === 'task' && event.key === 'Enter' && (event.metaKey || event.ctrlKey)) actions.coordinator!('', target)
  if (target.dataset.model === 'q' && event.key === 'Escape') {
    ui.query = ''
    render()
  }
})

// ---------- start ----------

orca.plugin.on('project.changed', () => void loadProject())
orca.plugin.on('overview.changed', (next) => {
  ui.overview = next as OverviewSnapshot
  render()
})
// A pull request merged on GitHub sends no event: when the person comes back to the Threads tab,
// read pull requests again, past the 60 s cache (at most every 5 s, as focus can flip quickly).
const refreshOnReturn = (): void => {
  if (ui.tab !== 'threads' || ui.overview?.kind !== 'project' || ui.overviewLoading) return
  if (Date.now() - overviewLoadedAt < 5000) return
  void loadOverview(true, true)
}
window.addEventListener('focus', refreshOnReturn)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') refreshOnReturn()
})
// Fires once on subscribe with the current workspace, then on every focus change.
let lastWorkspaceId: string | null | undefined
orca.on('workspace.changed', (event) => {
  // Also fires when a terminal opens, closes or is renamed: then only refresh, keep drafts and views.
  const workspaceId = event?.context?.workspaceId ?? null
  if (workspaceId === lastWorkspaceId) {
    void loadProject()
    void loadOverview()
    return
  }
  lastWorkspaceId = workspaceId
  const projectId = ui.panel?.project?.projectId
  if (projectId && ui.editor?.mode === 'edit' && ui.editor.draft !== ui.editor.orig) {
    draftStash = { projectId, editor: { ...ui.editor, pending: null } }
  }
  ui.note = null
  ui.editor = null
  ui.instructions = null
  ui.confirmDelete = false
  ui.botSetup = null
  ui.goalDraft = null
  ui.agents = null
  ui.agentsFailed = false
  agentsTicket++
  agentsLoading = false
  ui.agent = ''
  ui.status = null
  ui.expanded = null
  void loadProject()
  void loadOverview()
})
// Durations and "updated … ago" stay current without a reload.
setInterval(() => {
  if (!document.activeElement || document.activeElement === document.body) render()
}, 30_000)

render()
void loadProject()
void loadOverview()
