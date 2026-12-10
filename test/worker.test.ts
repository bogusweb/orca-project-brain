// Drives the worker through a small stand-in for the Orca host, as `orca plugin test`'s
// mountWorker would, so it runs in plain Node and in CI.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { projectIdFor, projectPaths, repositoryHomeId } from '../src/home.ts'
import { quotePosix, readLaunchPrompt } from '../src/launch-prompt.ts'
import { BLOCK_OPEN } from '../src/prompt.ts'
import { createWorker } from '../src/worker.ts'

type Handler = (...args: any[]) => any

const botHome = (repo: string): string => join(dirname(repo), '.orca', 'bots', 'coordinator')

const fakeOrca = (options: { repo: string; settings?: Record<string, unknown>; focused?: string }) => {
  const hooks = new Map<string, Handler>()
  const events = new Map<string, Handler>()
  const commands = new Map<string, Handler>()
  const requests = new Map<string, Handler>()
  const launches: any[] = []
  const calls: string[] = []
  const results: Record<string, unknown> = {
    'project.list': { projects: [{ id: 'orca-p1', name: 'Brain', path: options.repo, hostId: 'local' }], truncated: false },
    'workspace.list': {
      workspaces: [
        { id: 'ws-1', kind: 'worktree', name: 'feat', projectId: 'orca-p1', path: `${options.repo}-feat`, branch: 'feat', hostId: 'local' },
        { id: 'ws-ssh', kind: 'worktree', name: 'remote', projectId: 'orca-p1', path: '/srv/x', branch: 'x', hostId: 'ssh:box' },
        { id: 'ws-bot', kind: 'folder', name: 'coordinator', projectId: null, path: botHome(options.repo), hostId: 'local' }
      ],
      truncated: false
    },
    'terminal.list': { terminals: [{ id: 't-found' }], truncated: false },
    'workspace.readContext': { workspaceId: options.focused ?? 'ws-1', branch: 'feat', displayName: 'feat', terminals: [] }
  }
  const orca = {
    host: {
      call: async (method: string, params?: any) => {
        calls.push(method)
        if (method === 'agent.launch') {
          launches.push(params)
          const decision = hooks.get('agent.launch.before')!(
            // As Orca does for argv agents: the prompt rides in the command, the id is repoId::path.
            { agent: params.agent, workspaceId: `repo-1::${options.repo}-feat`, terminalId: 't-coord', command: `${params.agent} -- ${quotePosix(params.prompt)}`, env: {} },
            (event: unknown) => event
          )
          launches.push(decision)
          return { terminalId: 't-coord' }
        }
        // Orca opens only files of a workspace; the project home is not one.
        if (method === 'editor.open') throw new Error('path is outside the workspace')
        return results[method]
      }
    },
    hooks: { on: (name: string, handler: Handler) => hooks.set(name, handler) },
    events: { on: (name: string, handler: Handler) => events.set(name, handler) },
    commands: { register: (id: string, handler: Handler) => commands.set(id, handler) },
    panels: { handle: (name: string, handler: Handler) => requests.set(name, handler), post: () => undefined },
    settings: { get: async (key: string) => options.settings?.[key] ?? null },
    log: () => undefined
  }
  const prompt = (terminalId: string, text = 'fix the bug') =>
    hooks.get('agent.prompt.before')!(
      { agent: 'claude', terminalId, prompt: text, inputKind: 'launch' },
      (event: unknown) => event
    ) as Promise<{ prompt: string }>
  return { orca: orca as any, hooks, events, commands, calls, prompt, requests, launches }
}

const setup = async (settings?: Record<string, unknown>, focused?: string, orcaCli: ((args: readonly string[]) => Promise<string>) | null = null) => {
  const root = await mkdtemp(join(tmpdir(), 'pb-w-'))
  const repo = join(root, 'repo')
  const home = join(root, 'home')
  await mkdir(repo, { recursive: true })
  const fake = fakeOrca({ repo, settings, focused })
  const worker = createWorker(fake.orca, { homeRoot: home, watchFiles: false, installServer: false, orcaCli })
  await worker.refresh()
  const projectId = projectIdFor({ id: 'orca-p1', name: 'Brain' })
  const paths = projectPaths(home, projectId)
  return { ...fake, worker, home, repo, paths, projectId }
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

test('the panel sees the project, its notes, and can start the coordinator', async () => {
  const { requests, paths, launches, prompt } = await setup()
  const off = await requests.get('project.state')!({})
  assert.equal(off.project.enabled, false)
  assert.match((await requests.get('coordinator.start')!({})).message, /Turn Projects on/)

  await requests.get('project.setEnabled')!({ enabled: true })
  await requests.get('project.setGoal')!({ goal: '  Ship v1  ' })
  await writeFile(join(paths.memoryDir, 'style.md'), '---\ntitle: Style\ndescription: Tabs.\nupdated: x\n---\nUse tabs.\n')
  await writeFile(join(paths.dir, 'project.json'), JSON.stringify({ enabled: true, goal: 'Ship v1', coordinator: { agent: 'claude', model: 'opus' } }))
  await requests.get('project.setGoal')!({ goal: 'Ship v1' })

  const on = await requests.get('project.state')!({})
  assert.equal(on.project.goal, 'Ship v1')
  assert.deepEqual(on.project.notes.map((n: { name: string }) => n.name), ['style'])
  assert.equal((await requests.get('memory.read')!({ name: 'style' })).content, 'Use tabs.')

  const started = await requests.get('coordinator.start')!({ task: 'Plan P3' })
  assert.match(started.message, /claude coordinator/)
  assert.match(launches[0].prompt, /^## Your role[\s\S]*Plan P3/)
  assert.ok(launches[0].prompt.length <= 4096, 'Orca refuses longer launch prompts')
  assert.ok(launches[1].command.startsWith('claude --model opus -- '), launches[1].command)
  const sent = readLaunchPrompt(launches[1].command)!.prompt
  assert.equal(sent.split(BLOCK_OPEN).length, 2, 'one block, not two')
  assert.ok(sent.endsWith('Greet the person in one line and ask what to work on.') || sent.includes('Plan P3'))
  // The coordinator's own first prompt is not wrapped a second time.
  assert.equal((await prompt('t-coord', 'hi')).prompt, 'hi')

  await requests.get('memory.delete')!({ name: 'style' })
  assert.deepEqual((await requests.get('project.state')!({})).project.notes, [])
})

test('a launch prompt in the command gets the block; ids may be repoId::path or ~ paths', async () => {
  const { commands, hooks, prompt, paths, repo } = await setup()
  await commands.get('projects.enable')!()
  await writeFile(paths.instructions, 'Say BANAN first.')
  await commands.get('projects.enable')!()
  const launch = (workspaceId: string, terminalId: string, command: string) =>
    hooks.get('agent.launch.before')!({ agent: 'claude', workspaceId, terminalId, command, env: {} }, (e: unknown) => e)

  const decided = launch(`repo-1::${repo}-feat`, 't-argv', `claude --verbose -- ${quotePosix("what's \\ up?")}`)
  const sent = readLaunchPrompt(decided.command)!
  assert.match(sent.prompt, /^<project-context>[\s\S]*Say BANAN first\.[\s\S]*<\/project-context>\n\nwhat's \\ up\?$/)
  assert.ok(decided.command.startsWith('claude --verbose -- '))
  // Later prompts in that terminal pass unchanged.
  assert.equal((await prompt('t-argv', 'next')).prompt, 'next')

  // No prompt in the command (stdin agents): the first prompt hook adds it instead.
  const plain = launch(`repo-1::${repo}-feat`, 't-stdin', 'aider')
  assert.equal(plain.command, 'aider')
  assert.match((await prompt('t-stdin')).prompt, /Say BANAN/)

  // An id the registry does not know is not cached: the terminal.list lookup still runs.
  launch('other::/nowhere', 't-found', 'claude')
  assert.match((await prompt('t-found')).prompt, /Say BANAN/)
})

test('a launch prompt that only mentions the tag still gets the block, once', async () => {
  const { commands, hooks, prompt, paths, repo } = await setup()
  await commands.get('projects.enable')!()
  await writeFile(paths.instructions, '# Project instructions\n\nSay BANAN first.')
  await commands.get('projects.enable')!()
  const decided = hooks.get('agent.launch.before')!(
    { agent: 'claude', workspaceId: `repo-1::${repo}-feat`, terminalId: 't-q', command: `claude '--permission-mode' 'auto' '--' ${quotePosix('Do you see <project-context>?')}`, env: {} },
    (e: unknown) => e
  )
  const sent = readLaunchPrompt(decided.command)!.prompt
  assert.ok(sent.startsWith(BLOCK_OPEN), sent)
  assert.equal(sent.match(/Project instructions/g)?.length, 1, 'the file heading is not repeated')
  assert.ok(sent.endsWith('Do you see <project-context>?'))
  assert.equal((await prompt('t-q', 'again')).prompt, 'again')
})

test('turning on imports the one bundle for this project; the panel lists and imports by id', async () => {
  const { commands, requests, home, repo } = await setup()
  await mkdir(join(repo, '.git'), { recursive: true })
  await writeFile(join(repo, '.git', 'config'), '[remote "origin"]\n\turl = https://github.com/acme/brain.git\n')
  // With a remote the project lives in the repository's home, not the one named by Orca's id.
  const paths = projectPaths(home, repositoryHomeId('acme/brain'))
  const bundle = join(home, 'inbox', 'brain')
  await mkdir(join(bundle, 'memory'), { recursive: true })
  await writeFile(join(bundle, 'bundle.json'), JSON.stringify({ repository: 'acme/brain', name: 'Brain export' }))
  await writeFile(join(bundle, 'INSTRUCTIONS.md'), 'Imported rules.')
  await writeFile(join(bundle, 'memory', 'deploy.md'), '---\ntitle: Deploy\ndescription: Read before deploying.\nupdated: x\n---\nRun it.\n')

  const before = await requests.get('project.state')!({})
  assert.deepEqual(before.project.imports.map((b: any) => [b.id, b.matches, b.notes]), [['brain', true, 1]])

  const message = await commands.get('projects.enable')!()
  assert.match(message, /Imported instructions, 1 notes into Brain/)
  assert.equal(await readFile(paths.instructions, 'utf8'), 'Imported rules.')

  const after = await requests.get('project.state')!({})
  assert.deepEqual(after.project.imports, [])
  assert.equal(after.project.notes.length, 1)

  await mkdir(join(home, 'inbox', 'second'), { recursive: true })
  await writeFile(join(home, 'inbox', 'second', 'bundle.json'), JSON.stringify({ path: repo }))
  await writeFile(join(home, 'inbox', 'second', 'INSTRUCTIONS.md'), 'Second rules.')
  const imported = await requests.get('project.import')!({ id: 'second' })
  assert.match(imported.message, /Imported instructions into Brain/)
  assert.equal(await readFile(paths.instructions, 'utf8'), 'Second rules.')
  assert.match((await requests.get('project.import')!({ id: 'gone' })).message, /no longer in the inbox/)
})

test('the project bot: refused while off, then SOUL.md in the project home and the steps', async () => {
  const { requests, commands, paths, repo } = await setup()
  await assert.rejects(requests.get('bot.prepare')!({}), /Turn Projects on/)
  await requests.get('project.setEnabled')!({ enabled: true })
  await requests.get('project.setGoal')!({ goal: 'Ship v1' })
  const result = await requests.get('bot.prepare')!({})
  assert.equal(result.soulPath, join(paths.dir, 'bot', 'SOUL.md'))
  assert.equal(result.botName, 'Brain coordinator')
  assert.equal(result.steps.length, 3)
  const soul = await readFile(result.soulPath, 'utf8')
  assert.match(soul, /^Coordinates the Brain project toward its goal: Ship v1/)
  assert.ok(soul.includes(`"path": "${repo}"`))
  assert.match(await commands.get('projects.bot')!(), /1\. In the sidebar's Bots section/)
})

test('a focused workspace outside every project refreshes once, not on every panel load', async () => {
  const { requests, calls } = await setup(undefined, 'ws-bot')
  const before = calls.filter((m) => m === 'workspace.list').length
  for (let i = 0; i < 5; i++) {
    const state = await requests.get('project.state')!({})
    assert.equal(state.project, null)
  }
  assert.equal(calls.filter((m) => m === 'workspace.list').length - before, 1)
})

test('a bot home the MCP server learned shows its project in the panel', async () => {
  const { requests, worker, home, repo, commands } = await setup(undefined, 'ws-bot')
  await commands.get('projects.enable')!() // focused on the bot home: no project yet
  const projectId = projectIdFor({ id: 'orca-p1', name: 'Brain' })
  await writeFile(join(home, 'aliases.json'), JSON.stringify({ version: 1, aliases: [{ path: botHome(repo), projectId }] }))
  await worker.refresh()
  const state = await requests.get('project.state')!({})
  assert.equal(state.project?.name, 'Brain')
  const saved = JSON.parse(await readFile(join(home, 'workspaces.json'), 'utf8'))
  assert.ok(saved.workspaces.some((row: any) => row.workspaceId === 'ws-bot' && row.projectId === projectId))
})

test('the watcher skips the registry and temporary files; an unchanged refresh writes nothing', async () => {
  const { ignoredByWatcher } = await import('../src/worker.ts')
  assert.equal(ignoredByWatcher('workspaces.json'), true)
  assert.equal(ignoredByWatcher('workspaces.json.123.456.tmp'), true)
  assert.equal(ignoredByWatcher('proj/memory/note.md.1.2.tmp'), true)
  assert.equal(ignoredByWatcher('proj/memory/note.md'), false)
  assert.equal(ignoredByWatcher('aliases.json'), false)

  const { worker, home } = await setup()
  const { stat } = await import('node:fs/promises')
  const before = (await stat(join(home, 'workspaces.json'))).mtimeMs
  await new Promise((resolve) => setTimeout(resolve, 20))
  await worker.refresh()
  assert.equal((await stat(join(home, 'workspaces.json'))).mtimeMs, before)
})

test("a bot home whose SOUL.md names the repository shows that project, with no alias yet", async () => {
  const { requests, commands, repo, worker } = await setup(undefined, 'ws-bot')
  await mkdir(botHome(repo), { recursive: true })
  await writeFile(join(botHome(repo), 'SOUL.md'), `Coordinates Brain.\n\nCall \`project_context\` with \`{"action": "read", "path": "${repo}"}\` first.\n`)
  await commands.get('projects.enable')!()
  await worker.refresh()
  const state = await requests.get('project.state')!({})
  assert.equal(state.project?.name, 'Brain')
  assert.deepEqual(state.project?.bot, { workspaceId: 'ws-bot', name: 'coordinator', path: botHome(repo) })
})

test('a reworded SOUL.md that mentions only the repository path still maps', async () => {
  const { requests, repo, worker } = await setup(undefined, 'ws-bot')
  await mkdir(botHome(repo), { recursive: true })
  await writeFile(join(botHome(repo), 'SOUL.md'), `Koordynuję projekt w ${repo}, zawsze z tą ścieżką.\n`)
  await worker.refresh()
  assert.equal((await requests.get('project.state')!({})).project?.name, 'Brain')
})

test('the panel names the project bot once its home maps to the project', async () => {
  const { isBotHome } = await import('../src/worker.ts')
  assert.equal(isBotHome('/Users/p/.orca/bots/store-coordinator'), true)
  assert.equal(isBotHome('/Users/p/.orca/bots'), false)
  assert.equal(isBotHome('/Users/p/projects/store'), false)
})

test('with Orca\'s CLI the coordinator starts through orca agent launch, with the chosen agent and the project block', async () => {
  const cli: string[][] = []
  const run = async (args: readonly string[]) => {
    cli.push([...args])
    if (args[1] === 'installed') return JSON.stringify({ ok: true, agents: [{ id: 'claude', name: 'Claude', default: true }, { id: 'codex', name: 'Codex' }] })
    return JSON.stringify({ ok: true, outcome: { kind: 'chat' } })
  }
  const { requests, paths, launches } = await setup(undefined, undefined, run)
  await requests.get('project.setEnabled')!({ enabled: true })
  await writeFile(join(paths.dir, 'project.json'), JSON.stringify({ enabled: true, goal: 'Ship v1', coordinator: { agent: 'claude', model: 'opus' } }))
  await requests.get('project.setGoal')!({ goal: 'Ship v1' })

  const offered = await requests.get('coordinator.agents')!({})
  assert.deepEqual(offered.agents.map((a: { id: string }) => a.id), ['claude', 'codex'])
  assert.equal(offered.selected, 'claude')

  const started = await requests.get('coordinator.start')!({ task: 'Plan P3', agent: 'codex' })
  assert.match(started.message, /codex coordinator .* as a chat/)
  const launch = cli.find((args) => args[1] === 'launch')!
  assert.equal(launch[launch.indexOf('--agent') + 1], 'codex')
  assert.ok(!launch.includes('--model'), "claude's model is not passed to codex")
  const prompt = launch[launch.indexOf('--prompt') + 1]!
  assert.match(prompt, /Project goal: Ship v1[\s\S]*## Your role[\s\S]*Plan P3/)
  assert.equal(launches.length, 0, 'no terminal launch')
})

test('Open instructions names the file when Orca refuses to open it', async () => {
  const { requests, paths } = await setup()
  await requests.get('project.setEnabled')!({ enabled: true })
  await assert.rejects(requests.get('instructions.open')!({}), (error: Error) => error.message.includes(paths.instructions))
})

test('instructions.read gives the text and the mtime, and works while Projects is off', async () => {
  const { requests, paths } = await setup()
  await requests.get('project.setEnabled')!({ enabled: true })
  await writeFile(paths.instructions, 'Be brief.')
  await requests.get('project.setEnabled')!({ enabled: false })
  const read = await requests.get('instructions.read')!({})
  assert.equal(read.content, 'Be brief.')
  assert.ok(read.mtimeMs > 0)
})

test('instructions.save writes the file, and a stale base is a conflict unless forced', async () => {
  const { requests, paths, projectId } = await setup()
  await requests.get('project.setEnabled')!({ enabled: true })
  const base = (await requests.get('instructions.read')!({})).mtimeMs
  const saved = await requests.get('instructions.save')!({ projectId, content: 'One.', baseMtimeMs: base })
  assert.equal(saved.saved, true)
  assert.equal(saved.message, 'Saved INSTRUCTIONS.md.')
  assert.equal(await readFile(paths.instructions, 'utf8'), 'One.')
  // The panel's own save is not a conflict: its next save starts from the returned mtime.
  assert.equal((await requests.get('instructions.save')!({ projectId, content: 'Two.', baseMtimeMs: saved.mtimeMs })).saved, true)

  // Someone else wrote the file after the panel read it.
  await writeFile(paths.instructions, 'Theirs.')
  await utimes(paths.instructions, new Date(), new Date(Date.now() + 5_000))
  const conflict = await requests.get('instructions.save')!({ projectId, content: 'Mine.', baseMtimeMs: saved.mtimeMs })
  assert.equal(conflict.saved, false)
  assert.equal(conflict.conflict, true)
  assert.equal(await readFile(paths.instructions, 'utf8'), 'Theirs.')
  const forced = await requests.get('instructions.save')!({ projectId, content: 'Mine.', baseMtimeMs: saved.mtimeMs, force: true })
  assert.equal(forced.saved, true)
  assert.equal(await readFile(paths.instructions, 'utf8'), 'Mine.')
})

test('instructions.save is refused while Projects is off', async () => {
  const { requests, paths, projectId } = await setup()
  await assert.rejects(requests.get('instructions.save')!({ projectId, content: 'x', baseMtimeMs: 0 }), /Turn Projects on/)
})

test('instructions.save refuses a project that is not the focused one', async () => {
  const { requests } = await setup()
  await requests.get('project.setEnabled')!({ enabled: true })
  await assert.rejects(
    requests.get('instructions.save')!({ projectId: 'someone-else', content: 'x', baseMtimeMs: 0 }),
    /focused project changed/
  )
})

test('two saves from the same base: one is saved, the other is a conflict', async () => {
  const { requests, paths, projectId } = await setup()
  await requests.get('project.setEnabled')!({ enabled: true })
  const { mtimeMs } = await requests.get('instructions.read')!({})
  const results = await Promise.all(
    ['A', 'B'].map((content) => requests.get('instructions.save')!({ projectId, content, baseMtimeMs: mtimeMs }))
  )
  assert.deepEqual(results.map((result) => result.saved).sort(), [false, true])
  assert.equal(await readFile(paths.instructions, 'utf8'), 'A')
})
