// Workspaces on another Orca host. Orca reports where each workspace runs: `local` (this
// computer), `ssh:<target>` (an SSH host) or `runtime:<environment>` (a paired Orca server, or a
// WSL distro). Project Brain keeps its files on the computer whose plugin serves the agents:
//
// - On a paired Orca server, Orca asks the server's plugins before its agents start, and they get
//   the server's MCP servers. So the server runs its own Project Brain, with its own
//   ~/.orca-projects, and this computer only shows the project's threads and says where it lives.
// - SSH hosts and WSL are not served yet.
//
// Plugins run only in the Orca desktop app: a headless `orca serve` (orcad, the default on Linux)
// loads none, so the project needs the desktop app, or `orca serve` on macOS, on the server.

import type { RunCli } from './orca-cli.ts'

export type RemoteHostKind = 'server' | 'ssh' | 'wsl'

export type RemoteHost = {
  kind: RemoteHostKind
  /** Orca's host id, as `workspace.list` gives it. */
  hostId: string
  /** The name the person gave the host in Orca, when Orca's CLI told us; else null. */
  name: string | null
}

const decode = (part: string): string => {
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}

/** Where a workspace runs, or null when it is on this computer. */
export const remoteHostOf = (row: { hostId: string | null; path: string }): Omit<RemoteHost, 'name'> | null => {
  const hostId = row.hostId
  const lower = row.path.toLowerCase().replace(/\\/g, '/')
  if (lower.startsWith('//wsl.localhost/') || lower.startsWith('//wsl$/')) return { kind: 'wsl', hostId: hostId ?? 'local' }
  if (hostId === null || hostId === 'local') return null
  if (hostId.startsWith('ssh:')) return { kind: 'ssh', hostId }
  if (hostId.startsWith('runtime:')) {
    const environment = decode(hostId.slice('runtime:'.length))
    return { kind: environment.toLowerCase().startsWith('wsl:') ? 'wsl' : 'server', hostId }
  }
  // A host kind this version does not know: treat it as elsewhere, never as this computer.
  return { kind: 'server', hostId }
}

/** Orca host id → name, from `orca host list --json`. */
export const parseHostNames = (stdout: string): Map<string, string> => {
  const start = stdout.indexOf('{')
  const answer = JSON.parse(start > 0 ? stdout.slice(start) : stdout) as any
  const rows: unknown[] = answer?.hosts ?? answer?.result?.hosts ?? []
  const names = new Map<string, string>()
  for (const row of rows) {
    const r = row as { kind?: unknown; id?: unknown; name?: unknown }
    if (typeof r.id !== 'string' || typeof r.name !== 'string' || !r.name) continue
    if (r.kind === 'environment') names.set(`runtime:${encodeURIComponent(r.id)}`, r.name)
    else if (r.kind === 'ssh') names.set(`ssh:${r.id}`, r.name)
  }
  return names
}

const NAMES_TTL_MS = 60_000

/**
 * Names of the hosts Orca reaches, read through its CLI and kept for a minute. Any failure (no
 * CLI, an older Orca) gives no names: the panel then says "an Orca server".
 */
export const createHostNames = (
  runCli: () => Promise<RunCli | undefined>,
  now: () => number = Date.now
): ((hostId: string) => Promise<string | null>) => {
  let cached: { at: number; names: Promise<Map<string, string>> } | undefined
  const read = async (): Promise<Map<string, string>> => {
    const run = await runCli()
    if (!run) return new Map()
    return parseHostNames(await run(['host', 'list', '--json']))
  }
  return async (hostId) => {
    if (!cached || now() - cached.at > NAMES_TTL_MS) {
      cached = { at: now(), names: read().catch(() => new Map<string, string>()) }
    }
    const names = await cached.names
    // `runtime:` ids may be spelled encoded or not.
    return names.get(hostId) ?? names.get(`runtime:${encodeURIComponent(decode(hostId.slice('runtime:'.length)))}`) ?? null
  }
}

/** One sentence for a workspace Project Brain does not serve from this computer. */
export const remoteReason = (host: RemoteHost): string => {
  const name = host.name ? `“${host.name}”` : null
  if (host.kind === 'server') {
    return `This project lives on the Orca server ${name ?? '(a paired computer)'}. Its agents run there, so Project Brain must be installed on that server.`
  }
  if (host.kind === 'ssh') {
    return `This workspace is on the SSH host ${name ?? host.hostId.slice('ssh:'.length)}. Project Brain does not serve SSH hosts yet.`
  }
  return 'This workspace is in WSL. Project Brain does not serve WSL yet.'
}

/** What to do on the server, in order; shown under the reason. */
export const SERVER_STEPS: readonly string[] = [
  'On the server, open the Orca desktop app (or run `orca serve` on a Mac). A headless `orca serve` on Linux cannot run plugins.',
  'Install Project Brain there from Settings → Plugins, or from this computer: `orca plugin install bogusweb.project-brain --environment <server>`.',
  'In Orca on the server, open this project and run “Projects: Enable in this project”. Instructions and memory live in ~/.orca-projects on the server.'
]
