// The coordinator: an agent Orca starts in the project's main workspace with the coordinator
// instructions, the project block and the defaults for its workers. Orca's orchestration does
// the dispatching and the waking; this file only builds what the launch needs, in one place,
// because orchestration is still experimental and its commands may change.

import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { AgentChoice, ResolvedConfig } from './config.ts'

export const DEFAULT_COORDINATOR_AGENT = 'claude'

/** Where a coordinator prompt too long for Orca's launch limit is written, in the project home. */
export const COORDINATOR_PROMPT_FILE = 'coordinator-prompt.md'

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

/** Orca refuses an `agent.launch` prompt longer than this. */
export const LAUNCH_PROMPT_LIMIT = 4096

/**
 * The coordinator's launch prompt: its role, the defaults for its workers and the first request.
 * The project block is not in it: the launch hook adds the block to the agent's command, which
 * has no such limit, as it does for every agent in the project.
 */
export const buildCoordinatorPrompt = (input: {
  skill: string
  config: ResolvedConfig
  task?: string
}): string => {
  const agent = input.config.coordinator.agent ?? DEFAULT_COORDINATOR_AGENT
  return [
    `## Your role\n\n${input.skill}`,
    `## Defaults for workers\n\n${workerDefaults(input.config.threads, agent)}`,
    input.task?.trim()
      ? `## First request\n\n${input.task.trim()}`
      : 'Greet the person in one line and ask what to work on.'
  ].join('\n\n')
}

/**
 * What goes to `agent.launch`: the prompt itself when it fits Orca's limit, otherwise a short
 * prompt that points at the file the whole prompt was written to.
 */
export const fitLaunchPrompt = async (
  prompt: string,
  write: (text: string) => Promise<string>
): Promise<string> => {
  if (prompt.length <= LAUNCH_PROMPT_LIMIT) return prompt
  const path = await write(`${prompt}\n`)
  return `You are this project's coordinator. Your role, the defaults for your workers and the first request are in ${path}: read that file in full now and follow it.`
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
