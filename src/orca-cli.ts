// Orca's own CLI, for what the plugin host API cannot do: `agent.launch` always opens a terminal
// and there is no host call that lists the installed agents, while `orca agent launch` starts an
// agent as a chat (per the person's Chat | CLI setting) and `orca agent installed` lists agents.
// The worker runs inside Orca, whose PATH may not hold the CLI, so it is looked up next to the
// app first.

import { execFile } from 'node:child_process'
import { access, constants } from 'node:fs/promises'
import { delimiter, dirname, join } from 'node:path'

const CLI_TIMEOUT_MS = 20_000

export type InstalledAgent = { id: string; name: string; default: boolean }

/** Where the CLI may be, most specific first. */
export const orcaCliCandidates = (
  execPath: string = process.execPath,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): string[] => {
  const name = platform === 'win32' ? 'orca.cmd' : 'orca'
  const list: string[] = []
  if (env.ORCA_CLI) list.push(env.ORCA_CLI)
  // macOS: <App>.app/Contents/MacOS/<exe> → <App>.app/Contents/Resources/bin/orca
  list.push(join(dirname(execPath), '..', 'Resources', 'bin', name))
  // Windows and Linux builds keep resources beside the executable.
  list.push(join(dirname(execPath), 'resources', 'bin', name))
  for (const dir of (env.PATH ?? '').split(delimiter).filter(Boolean)) list.push(join(dir, name))
  if (platform === 'darwin') {
    list.push('/usr/local/bin/orca', '/opt/homebrew/bin/orca', '/Applications/Orca.app/Contents/Resources/bin/orca')
  }
  return [...new Set(list)]
}

export const findOrcaCli = async (candidates: readonly string[] = orcaCliCandidates()): Promise<string | undefined> => {
  for (const path of candidates) {
    try {
      await access(path, constants.X_OK)
      return path
    } catch {
      // next
    }
  }
  return undefined
}

export type RunCli = (args: readonly string[]) => Promise<string>

export const cliRunner = (cli: string): RunCli => (args) =>
  new Promise((resolve, reject) => {
    execFile(cli, [...args], { timeout: CLI_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const detail = String(stderr || stdout || error.message).trim().split('\n').slice(-3).join(' ')
        reject(new Error(detail || error.message))
      } else resolve(String(stdout))
    })
  })

const parseJson = (text: string): any => {
  const start = text.indexOf('{')
  return JSON.parse(start > 0 ? text.slice(start) : text)
}

/** The agents Orca can start here, as `orca agent installed --json` lists them. */
export const parseInstalledAgents = (stdout: string): InstalledAgent[] => {
  const answer = parseJson(stdout)
  const rows: unknown[] = answer?.agents ?? answer?.result?.agents ?? []
  return rows.flatMap((row) => {
    const r = row as { id?: unknown; name?: unknown; label?: unknown; default?: unknown }
    if (typeof r.id !== 'string' || !r.id) return []
    const name = typeof r.name === 'string' ? r.name : typeof r.label === 'string' ? r.label : r.id
    return [{ id: r.id, name, default: r.default === true }]
  })
}

export const listInstalledAgents = async (run: RunCli): Promise<InstalledAgent[]> =>
  parseInstalledAgents(await run(['agent', 'installed', '--json']))

export type ChatLaunch = {
  agent: string
  workspacePath: string
  prompt: string
  model?: string | null
  effort?: string | null
}

/** Arguments for `orca agent launch`: the person's Chat | CLI setting picks the surface. */
export const chatLaunchArgs = (launch: ChatLaunch): string[] => {
  const args = ['agent', 'launch', '--agent', launch.agent, '--worktree', `path:${launch.workspacePath}`, '--prompt', launch.prompt]
  if (launch.model) {
    args.push('--model', launch.model)
    if (launch.effort) args.push('--effort', launch.effort)
  }
  args.push('--focus', '--json')
  return args
}

/** Starts the agent and says how it opened (chat or terminal), as far as the receipt tells. */
export const launchAgent = async (run: RunCli, launch: ChatLaunch): Promise<{ surface: string | null }> => {
  const stdout = await run(chatLaunchArgs(launch))
  let surface: string | null = null
  try {
    const answer = parseJson(stdout)
    const outcome = answer?.outcome ?? answer?.result?.outcome
    surface = typeof outcome?.kind === 'string' ? outcome.kind : null
  } catch {
    // An answer we cannot read still means the CLI exited 0.
  }
  return { surface }
}
