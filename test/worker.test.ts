// Drives the worker through a small stand-in for the Orca host, as `orca plugin test`'s
// mountWorker would, so it runs in plain Node and in CI.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { projectIdFor, projectPaths } from '../src/home.ts'
import { BLOCK_OPEN } from '../src/prompt.ts'
import { createWorker } from '../src/worker.ts'

type Handler = (...args: any[]) => any

const fakeOrca = (options: { repo: string; settings?: Record<string, unknown>; focused?: string }) => {
  const hooks = new Map<string, Handler>()
  const events = new Map<string, Handler>()
  const commands = new Map<string, Handler>()
  const calls: string[] = []
  const results: Record<string, unknown> = {
    'project.list': { projects: [{ id: 'orca-p1', name: 'Brain', path: options.repo, hostId: 'local' }], truncated: false },
    'workspace.list': {
      workspaces: [
        { id: 'ws-1', kind: 'worktree', name: 'feat', projectId: 'orca-p1', path: `${options.repo}-feat`, branch: 'feat', hostId: 'local' },
        { id: 'ws-ssh', kind: 'worktree', name: 'remote', projectId: 'orca-p1', path: '/srv/x', branch: 'x', hostId: 'ssh:box' }
      ],
      truncated: false
    },
    'terminal.list': { terminals: [{ id: 't-found' }], truncated: false },
    'workspace.readContext': { workspaceId: options.focused ?? 'ws-1', branch: 'feat', displayName: 'feat', terminals: [] }
  }
  const orca = {
    host: {
      call: async (method: string) => {
        calls.push(method)
        return results[method]
      }
    },
    hooks: { on: (name: string, handler: Handler) => hooks.set(name, handler) },
    events: { on: (name: string, handler: Handler) => events.set(name, handler) },
    commands: { register: (id: string, handler: Handler) => commands.set(id, handler) },
    settings: { get: async (key: string) => options.settings?.[key] ?? null },
    log: () => undefined
  }
  const prompt = (terminalId: string, text = 'fix the bug') =>
    hooks.get('agent.prompt.before')!(
      { agent: 'claude', terminalId, prompt: text, inputKind: 'launch' },
      (event: unknown) => event
    ) as Promise<{ prompt: string }>
  return { orca: orca as any, hooks, events, commands, calls, prompt }
}

const setup = async (settings?: Record<string, unknown>) => {
  const root = await mkdtemp(join(tmpdir(), 'pb-w-'))
  const repo = join(root, 'repo')
  const home = join(root, 'home')
  await mkdir(repo, { recursive: true })
  const fake = fakeOrca({ repo, settings })
  const worker = createWorker(fake.orca, { homeRoot: home, watchFiles: false })
  await worker.refresh()
  const paths = projectPaths(home, projectIdFor({ id: 'orca-p1', name: 'Brain' }))
  return { ...fake, worker, home, repo, paths }
}

test('a project nobody enabled passes prompts unchanged', async () => {
  const { prompt } = await setup()
  assert.equal((await prompt('t1')).prompt, 'fix the bug')
})

test('enabling creates the home and the first prompt of a session gets the block', async () => {
  const { commands, hooks, prompt, paths } = await setup()
  const message = await commands.get('projects.enable')!()
  assert.match(message, /on in Brain/)
  await writeFile(paths.instructions, '# Rules\nAlways write tests.')
  await commands.get('projects.enable')!() // refresh picks up the new text

  hooks.get('agent.launch.before')!({ agent: 'claude', workspaceId: 'ws-1', terminalId: 't1', command: 'claude', env: {} }, (e: unknown) => e)
  const first = await prompt('t1')
  assert.ok(first.prompt.startsWith(BLOCK_OPEN))
  assert.match(first.prompt, /Always write tests\./)
  assert.ok(first.prompt.endsWith('fix the bug'))

  const second = await prompt('t1', 'and another')
  assert.equal(second.prompt, 'and another')
})

test('a terminal Orca did not announce is found through terminal.list', async () => {
  const { commands, prompt, paths, calls } = await setup()
  await commands.get('projects.enable')!()
  await writeFile(paths.instructions, 'Be brief.')
  await commands.get('projects.enable')!()
  const result = await prompt('t-found')
  assert.match(result.prompt, /Be brief\./)
  assert.ok(calls.includes('terminal.list'))
})

test('the repository file wins over a local disable', async () => {
  const { commands, repo } = await setup()
  await mkdir(join(repo, '.orca'))
  await writeFile(join(repo, '.orca', 'projects.json'), '{"enabled": true, "goal": "Team goal"}')
  const message = await commands.get('projects.disable')!()
  assert.match(message, /\.orca\/projects\.json/)
})

test('the setting enables projects by default; workspaces.json lists local worktrees only', async () => {
  const { worker, home, repo } = await setup({ enableByDefault: true })
  assert.equal(worker.projectForWorkspace('ws-1')?.config.enabled, true)
  const saved = JSON.parse(await readFile(join(home, 'workspaces.json'), 'utf8'))
  assert.deepEqual(
    saved.workspaces.map((row: { path: string }) => row.path),
    [`${repo}-feat`]
  )
})

test('a removed workspace leaves workspaces.json', async () => {
  const { events, home } = await setup()
  await events.get('workspace.removed')!({ workspaceId: 'x', kind: 'worktree', path: `${join(home, '..', 'repo')}-feat` })
  await new Promise((resolve) => setTimeout(resolve, 20))
  const saved = JSON.parse(await readFile(join(home, 'workspaces.json'), 'utf8'))
  assert.deepEqual(saved.workspaces, [])
})
