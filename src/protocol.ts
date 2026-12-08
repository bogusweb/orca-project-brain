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
  notes: NoteSummary[]
}

export type PanelState = { project: ProjectView | null; reason?: string }

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    'project.state': { input: Record<string, never>; output: PanelState }
    'project.setEnabled': { input: { enabled: boolean }; output: { message: string } }
    'project.setGoal': { input: { goal: string }; output: { message: string } }
    'memory.read': { input: { name: string }; output: NoteSummary & { content: string } }
    'memory.delete': { input: { name: string }; output: { message: string } }
    'coordinator.start': { input: { task?: string }; output: { message: string } }
  }
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginPanelEvents {
    'project.changed': { at: number }
  }
}
