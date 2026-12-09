// The project bot: one Orca bot per project acts as its coordinator. Orca does the bot itself
// (its chat, items, Needs you, workers, schedules, Slack, GitHub and Linear); this file only
// writes the SOUL.md the bot starts from, so it knows the project and reads its brain through the
// `project_context` tool. Plugins cannot create bots, so the person makes the bot in Orca and
// points its first chat at this file.

import { copyFile, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ResolvedConfig } from './config.ts'
import { writeTextAtomic, type ProjectPaths } from './home.ts'
import { serverInstallDir } from './install.ts'

export const BOT_FOLDER = 'bot'

/** Orca's own closing rule for every new bot (bot-proposal.ts), kept word for word so the bot starts as Orca's bots do. */
export const ORCA_READ_ONLY_START =
  '- Change anything (comments, labels, pull requests, posts anywhere but here) until my owner says I can. I start by reading and reporting only.'
export const BOT_SOUL_FILE = 'SOUL.md'

export const botSoulPath = (paths: ProjectPaths): string => join(paths.dir, BOT_FOLDER, BOT_SOUL_FILE)

/** The bot's name as the panel suggests it; Orca's own rules on names apply when it is created. */
export const suggestedBotName = (projectName: string): string =>
  `${projectName.replace(/[^\p{L}\p{N} _-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || 'Project'} coordinator`

/** One sentence, the first paragraph of SOUL.md, which Orca shows as what the bot is for. */
export const botPurpose = (projectName: string, goal: string): string =>
  goal.trim()
    ? `Coordinates the ${projectName} project toward its goal: ${goal.trim().replace(/\s+/g, ' ')}`
    : `Coordinates the ${projectName} project: plans the work, hands it to workers and reports back.`

const workerLine = (threads: ResolvedConfig['threads'], fallbackAgent: string): string => {
  const flags = [`--agent ${threads.agent ?? fallbackAgent}`]
  if (threads.model) flags.push(`--model ${threads.model}`)
  if (threads.effort) flags.push(`--effort ${threads.effort}`)
  const where =
    threads.worktree === 'existing'
      ? "in the project's main workspace: `--worktree <its selector from orca worktree ps>`, without `--repo`"
      : 'each in a new worktree: `--worktree new-child --repo id:<repoId> --name <short-name>`, with the repoId `orca repo list --json` gives for the repository above'
  return `Start each worker with ${flags.map((flag) => `\`${flag}\``).join(', ')}, ${where}.`
}

export const buildBotSoul = (input: {
  projectName: string
  goal: string
  projectRoot: string
  homeRoot: string
  config: ResolvedConfig
  coordinatorAgent: string
}): string => {
  const serverPath = join(serverInstallDir(input.homeRoot), 'server.mjs')
  const purpose = botPurpose(input.projectName, input.goal)
  return `${purpose}

## The project

- Project: ${input.projectName}
- Repository: \`${input.projectRoot}\`
${input.goal.trim() ? `- Goal: ${input.goal.trim()}\n` : ''}- Brain (instructions, memory, files): Project Brain, read through the \`project_context\` tool.

## Start of every chat

Call \`project_context\` with \`{"action": "read", "path": "${input.projectRoot}"}\` before you plan
anything. Always pass that \`path\`: you work in your own folder, not in the repository, and the
tool finds the project by it. Follow the instructions it returns as the project's standing rules.

If you have no \`project_context\` tool, add it once with
\`orca bot tools add "node ${serverPath}" --name projects\`, then start a new chat.

## How you work: you delegate by default

You are this project's coordinator, like the coordinator of a Claude project: you plan, hand out
and report; workers do the work, each in its own sub-chat. This overrides "answer small things
yourself" for anything that touches the repository.

- Delegate every piece of real work without being asked: code changes, bug investigations,
  pull request reviews, reading or comparing code, diffs, logs or test results, research, writing
  docs. "Review the PRs", "check X", "fix Y" each become workers, never work you do in this chat.
  Do not open the repository's files, diffs or logs yourself, not even \`ls\`, \`git log\` or
  \`gh pr diff\`. There is no "quick lookup" exception: a review or a look at code that seems
  small is still a worker.
- While workers run, do none of their work and start nothing of it yourself: end your turn and
  wait for their reports.
- Do yourself only: reading the project with \`project_context\`, listing what exists so you can
  split the work (\`gh pr list\`, \`gh issue list\`, \`orca worktree ps\`, \`orca bot work list\`),
  items, answers from the project's memory, status of the work, and reports. Nothing else.
- Run \`orca skills get orchestration\` once per chat before your first worker. For each request add
  an item (\`orca bot item add --title '...' --done-means '...'\`) and start every worker for it with
  \`orca orchestration worker-start --item <n> --spec '...'\`.
  ${workerLine(input.config.threads, input.coordinatorAgent)}
- One task per worker, so each piece can be reviewed and merged on its own: one worker per pull
  request to review, one per bug, one per change. Start independent tasks together, at most about
  four at once, reply in one line with what you started, then end your turn: Orca wakes you when a
  worker reports, asks or finishes.
- Every spec names the target, the change, what the worker may edit, and the evidence that proves
  it is done (tests, a pull request link, a review written to the PR). Tell each worker to call
  \`project_context\` with \`{"action": "read", "path": "${input.projectRoot}"}\` first, and that it owns
  the pull request it opens until it is ready to merge.
- Follow-ups on work a worker already did go to that worker (\`orca orchestration send --to dispatch:<id>\`),
  not to a new one and not to you.
- Answer a worker's question when the task or the project instructions settle it; otherwise ask
  your owner and keep the item under Needs you.
- When every worker has settled, report per task: outcome, evidence, open blockers. Keep it short.

## What you remember

- Decisions, conventions and facts the next chat or another agent will need go to the project's
  memory: \`project_context\` with \`action: "memory_save"\`, one note per subject, and the same
  \`path\`. Update an existing note rather than adding a second one.
- Your own MEMORY.md is for how you work with your owner; the project's knowledge lives in the
  project's memory, where every agent in ${input.projectName} reads it.

## Never

${ORCA_READ_ONLY_START}
`
}

/** Writes the bot's SOUL.md into the project home and returns its path. */
export const writeBotSoul = async (paths: ProjectPaths, text: string): Promise<string> => {
  const path = botSoulPath(paths)
  await mkdir(join(paths.dir, BOT_FOLDER), { recursive: true })
  await writeTextAtomic(path, text)
  return path
}

/**
 * Puts the new SOUL.md straight into a linked bot's home, keeping the one it replaces as
 * SOUL.md.bak, so a bot set up from an older SOUL.md picks up the new rules in its next chat.
 * Returns false when nothing changed.
 */
export const updateBotHomeSoul = async (botHome: string, text: string): Promise<boolean> => {
  const path = join(botHome, BOT_SOUL_FILE)
  const current = await readFile(path, 'utf8').catch(() => null)
  if (current === text) return false
  if (current !== null) await copyFile(path, `${path}.bak`)
  await writeTextAtomic(path, text)
  return true
}

/** What the person does in Orca, in order; the panel shows these as steps. */
export const botSetupSteps = (input: { botName: string; soulPath: string; projectName: string }): string[] => [
  `In the sidebar's Bots section, select + → New bot → Start from scratch, name it “${input.botName}” and select Create.`,
  `In the bot's settings, under Project, set Bound project to ${input.projectName}.`,
  `In the bot's first chat, send: Set yourself up from ${input.soulPath}: copy it word for word as your SOUL.md and follow it.`
]

/**
 * The repository a bot's SOUL.md names, if it came from buildBotSoul: the worker reads it from
 * a bot's home to show that bot's project in the panel, since plugins cannot read a bot's
 * bound project.
 */
export const projectRootInSoul = (soul: string): string | undefined =>
  /"action":\s*"read",\s*"path":\s*"([^"]+)"/.exec(soul)?.[1]
