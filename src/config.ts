// Project configuration on three levels, most important first:
//   1. `.orca/projects.json` committed in the repository (shared by the team),
//   2. `project.json` in the project's home folder (this person only),
//   3. the plugin setting "Enable in new projects" (default for everything else).
// Pure functions only: reading files is the caller's job, so the hook never touches the disk.

export type WorktreeMode = 'new-child' | 'existing'

export type AgentChoice = {
  agent?: string
  model?: string
  effort?: string
}

export type InjectOptions = {
  instructions: boolean
  memoryIndex: boolean
}

/** What one level may say. Every key is optional: a missing key defers to the level below. */
export type ConfigLayer = {
  enabled?: boolean
  goal?: string
  inject?: Partial<InjectOptions>
  coordinator?: AgentChoice
  threads?: AgentChoice & { worktree?: WorktreeMode }
}

export type EnabledSource = 'repository' | 'local' | 'default'

export type ResolvedConfig = {
  enabled: boolean
  enabledBy: EnabledSource
  goal: string
  inject: InjectOptions
  coordinator: AgentChoice
  threads: AgentChoice & { worktree: WorktreeMode }
}

export const GOAL_MAX_LENGTH = 280

const DEFAULT_INJECT: InjectOptions = { instructions: true, memoryIndex: true }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const optionalString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined

const optionalBoolean = (value: unknown): boolean | undefined =>
  typeof value === 'boolean' ? value : undefined

const parseAgentChoice = (value: unknown): AgentChoice | undefined => {
  if (!isRecord(value)) return undefined
  const choice: AgentChoice = {}
  const agent = optionalString(value.agent)
  const model = optionalString(value.model)
  const effort = optionalString(value.effort)
  if (agent) choice.agent = agent
  if (model) choice.model = model
  if (effort) choice.effort = effort
  return choice
}

/**
 * Reads one level from parsed JSON, keeping only keys of the right type.
 * Unknown keys and wrong types are dropped rather than failing the whole file,
 * so one typo never switches a project off.
 */
export const parseLayer = (value: unknown): ConfigLayer => {
  if (!isRecord(value)) return {}
  const layer: ConfigLayer = {}

  const enabled = optionalBoolean(value.enabled)
  if (enabled !== undefined) layer.enabled = enabled

  const goal = optionalString(value.goal)
  if (goal) layer.goal = goal.slice(0, GOAL_MAX_LENGTH)

  if (isRecord(value.inject)) {
    const inject: Partial<InjectOptions> = {}
    const instructions = optionalBoolean(value.inject.instructions)
    const memoryIndex = optionalBoolean(value.inject.memoryIndex)
    if (instructions !== undefined) inject.instructions = instructions
    if (memoryIndex !== undefined) inject.memoryIndex = memoryIndex
    layer.inject = inject
  }

  const coordinator = parseAgentChoice(value.coordinator)
  if (coordinator) layer.coordinator = coordinator

  const threads = parseAgentChoice(value.threads)
  if (threads) {
    const worktree = isRecord(value.threads) ? value.threads.worktree : undefined
    layer.threads =
      worktree === 'new-child' || worktree === 'existing' ? { ...threads, worktree } : threads
  }

  return layer
}

/** Parses a JSON file's text into a layer; invalid JSON counts as an empty layer. */
export const parseLayerText = (text: string | null | undefined): ConfigLayer => {
  if (!text) return {}
  try {
    return parseLayer(JSON.parse(text))
  } catch {
    return {}
  }
}

/**
 * The coordinator's model depends on each person's subscription, so the repository
 * file may not set it: it stays local.
 */
const withoutCoordinatorModel = (layer: ConfigLayer): ConfigLayer => {
  if (!layer.coordinator?.model) return layer
  const { model: _model, ...coordinator } = layer.coordinator
  return { ...layer, coordinator }
}

const pickEnabled = (
  repository: ConfigLayer,
  local: ConfigLayer,
  enableByDefault: boolean
): { enabled: boolean; enabledBy: EnabledSource } => {
  if (repository.enabled !== undefined) {
    return { enabled: repository.enabled, enabledBy: 'repository' }
  }
  if (local.enabled !== undefined) return { enabled: local.enabled, enabledBy: 'local' }
  return { enabled: enableByDefault, enabledBy: 'default' }
}

export const resolveConfig = (input: {
  repository?: ConfigLayer
  local?: ConfigLayer
  enableByDefault?: boolean
}): ResolvedConfig => {
  const repository = withoutCoordinatorModel(input.repository ?? {})
  const local = input.local ?? {}

  return {
    ...pickEnabled(repository, local, input.enableByDefault ?? false),
    goal: repository.goal ?? local.goal ?? '',
    inject: { ...DEFAULT_INJECT, ...local.inject, ...repository.inject },
    coordinator: { ...local.coordinator, ...repository.coordinator },
    threads: { worktree: 'new-child', ...local.threads, ...repository.threads }
  }
}
