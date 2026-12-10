// The panel ↔ worker contract, declared once for both sides.
export {}

export type NoteSummary = { name: string; title: string; description: string; updated: string }

export type ProjectView = {
  projectId: string
  name: string
  enabled: boolean
  enabledBy: 'repository' | 'local' | 'default'
  goal: string
  homePath: string
  instructionsPath: string
  instructionsLength: number
  coordinatorAgent: string
  /** The project's Orca bot, once its home folder maps to this project; null before. */
  bot: ProjectBotView | null
  notes: NoteSummary[]
  /** Bundles in ~/.orca-projects/inbox/, the ones for this project first. */
  imports: PendingImport[]
  inboxPath: string
}

export type PendingImport = {
  /** File or folder name in the inbox; what `project.import` takes. */
  id: string
  kind: 'folder' | 'zip'
  /** True when the bundle names this project. */
  matches: boolean
  name: string
  notes: number
  files: number
  instructions: boolean
  config: boolean
}

/** An Orca bot whose home folder belongs to the project (found through its SOUL.md). */
export type ProjectBotView = { workspaceId: string; name: string; path: string }

/** What `bot.prepare` gives back: the SOUL.md it wrote and the steps left for the person. */
export type BotSetup = { message: string; botName: string; soulPath: string; steps: string[] }

export type PanelState = { project: ProjectView | null; reason?: string }

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    'project.state': { input: Record<string, never>; output: PanelState }
    'project.setEnabled': { input: { enabled: boolean }; output: { message: string } }
    'project.setGoal': { input: { goal: string }; output: { message: string } }
    'memory.read': { input: { name: string }; output: NoteSummary & { content: string } }
    'memory.delete': { input: { name: string }; output: { message: string } }
    'coordinator.start': { input: { task?: string; agent?: string }; output: { message: string } }
    /** The agents Orca can start here (`orca agent installed`), and the one picked by default. */
    'coordinator.agents': {
      input: Record<string, never>
      output: { agents: { id: string; name: string; default: boolean }[]; selected: string }
    }
    'instructions.read': { input: Record<string, never>; output: { projectId: string; content: string; mtimeMs: number } }
    /** A save against a file newer than `baseMtimeMs` is a conflict unless `force` is set. */
    'instructions.save': {
      input: { projectId: string; content: string; baseMtimeMs: number; force?: boolean }
      output: { saved: true; mtimeMs: number; message: string } | { saved: false; conflict: true; mtimeMs: number }
    }
    'bot.prepare': { input: Record<string, never>; output: BotSetup }
    'bot.open': { input: { workspaceId: string }; output: { message: string } }
    'project.import': { input: { id: string }; output: { message: string } }
    /** Moves a bundle to inbox/imported/ without importing it. */
    'project.dismissImport': { input: { id: string }; output: { message: string } }
  }
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginPanelEvents {
    'project.changed': { at: number }
  }
}
