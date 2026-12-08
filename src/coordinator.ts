// The coordinator: an agent Orca starts in the project's main workspace with the coordinator
// instructions, the project block and the defaults for its workers. Orca's orchestration does
// the dispatching and the waking; this file only builds what the launch needs, in one place,
// because orchestration is still experimental and its commands may change.

import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { AgentChoice, ResolvedConfig } from './config.ts'

export const DEFAULT_COORDINATOR_AGENT = 'claude'

export const coordinatorSkillPath = (): string =>
  fileURLToPath(new URL('../skills/coordinator.md', import.meta.url))

export const readCoordinatorSkill = async (): Promise<string> =>
  (await readFile(coordinatorSkillPath(), 'utf8')).trim()

const workerDefaults = (threads: ResolvedConfig['threads'], coordinatorAgent: string): string => {
  const lines = [
    `- Worker agent: \`--agent ${threads.agent ?? coordinatorAgent}\``,
    `- Worktree: \`--worktree ${threads.worktree === 'existing' ? 'current' : 'new-child --name <short-name>'}\``
  ]
  if (threads.model) lines.push(`- Worker model: \`--model ${threads.model}\``)
  if (threads.effort) lines.push(`- Worker effort: \`--effort ${threads.effort}\``)
  return lines.join('\n')
}

export const buildCoordinatorPrompt = (input: {
  skill: string
  block: string | null
  config: ResolvedConfig
  task?: string
}): string => {
  const agent = input.config.coordinator.agent ?? DEFAULT_COORDINATOR_AGENT
  return [
    input.block,
    `## Your role\n\n${input.skill}`,
    `## Defaults for workers\n\n${workerDefaults(input.config.threads, agent)}`,
    input.task?.trim()
      ? `## First request\n\n${input.task.trim()}`
      : 'Greet the person in one line and ask what to work on.'
  ]
    .filter(Boolean)
    .join('\n\n')
}

const quote = (value: string): string =>
  /^[\w.:/=@+-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`

/**
 * Command-line flags that pick a model and effort, per agent CLI. Agents not listed here
 * start with their own defaults: better than a flag the CLI refuses.
 */
export const modelFlags = (agent: string, choice: AgentChoice): string[] => {
  const flags: string[] = []
  switch (agent) {
    case 'claude':
      if (choice.model) flags.push('--model', quote(choice.model))
      if (choice.effort) flags.push('--effort', quote(choice.effort))
      break
    case 'codex':
      if (choice.model) flags.push('-m', quote(choice.model))
      if (choice.effort) flags.push('-c', quote(`model_reasoning_effort=${choice.effort}`))
      break
    case 'opencode':
    case 'gemini':
    case 'qwen-code':
      if (choice.model) flags.push('--model', quote(choice.model))
      break
    default:
      break
  }
  return flags
}

/** Adds the flags after the executable, before any arguments Orca put there. */
export const withModelFlags = (command: string, agent: string, choice: AgentChoice): string => {
  const flags = modelFlags(agent, choice)
  if (flags.length === 0) return command
  const match = /^(\s*(?:"[^"]*"|'[^']*'|\S+))(.*)$/s.exec(command)
  if (!match) return command
  return `${match[1]} ${flags.join(' ')}${match[2]}`
}
