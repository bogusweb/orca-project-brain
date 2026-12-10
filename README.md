<p align="center">
  <img src="assets/icon.png" width="96" height="96" alt="Project Brain icon">
</p>

<h1 align="center">Project Brain for Orca</h1>

<p align="center">
  <b>Give every agent in your project the same goal, rules and memory.</b><br>
  Claude-Projects-style instructions, shared memory and a coordinator for <a href="https://orca.dev">Orca</a>.
</p>

<p align="center">
  <img alt="Orca 1.4.276+" src="https://img.shields.io/badge/Orca-1.4.276%2B-5b4fd6">
  <img alt="Works with any Orca agent" src="https://img.shields.io/badge/agents-Claude%20Code%20%C2%B7%20Codex%20%C2%B7%20any-24242a">
  <img alt="MIT license" src="https://img.shields.io/badge/license-MIT-2e7d32">
  <img alt="No telemetry" src="https://img.shields.io/badge/telemetry-none-24242a">
</p>

<p align="center">
  <img src="assets/cover.png" width="860" alt="Project Brain: your project by state of work, with the Threads panel grouped from Waiting on you to Idle">
</p>

## Why use it

- **Stop repeating yourself.** Write the goal and team rules once. Every agent Orca starts in the
  project gets them with its first prompt, in every worktree.
- **Agents that remember.** Agents save what they learn (API conventions, flaky tests, release
  steps) as small notes and read them back next time, so new threads start where the last ones ended.
- **See what needs you.** One panel groups every workspace by what it needs: needs you,
  working, ready for review, merging, idle or done.
- **One coordinator, many workers.** Start a coordinator that plans the work and hands tasks to
  agents, each in its own worktree, with the model and effort you choose.
- **A standing project bot.** Set up an Orca bot as the project's coordinator: Orca gives it a
  chat, Needs you, workers, schedules and Slack, GitHub or Linear; Project Brain gives it the
  project's goal, instructions and memory.
- **Any agent, your files.** Works with Claude Code, Codex and any agent Orca runs. Everything is
  plain Markdown in `~/.orca-projects`, outside your repo, with no network calls and no telemetry.
- **Opt-in.** Nothing changes in a project until you turn it on.

## How it works

<p align="center">
  <img src="docs/images/how-it-works.svg" width="860" alt="Diagram: the project home (goal, instructions, memory notes, files) feeds Project Brain, which prepends a project-context block to the first prompt of every agent; agents save notes back through the project_context MCP tool">
</p>

<p align="center">
  <img src="docs/images/demo.gif" width="860" alt="Demo: the Projects panel in Orca switches from Threads to Setup and Memory and opens the api-conventions note; then a Claude agent launched in the storefront project receives a project-context block with the goal, instructions and memory index in front of its first prompt and answers from it">
</p>

## The panel

<p align="center">
  <img src="docs/images/panel-tabs.png" width="860" alt="The Projects panel's three tabs side by side: Threads, Setup and Memory">
</p>

| Tab | What you do there |
| --- | --- |
| **Threads** | Start a coordinator and see every workspace grouped by what it needs. Press one to open it. |
| **Setup** | Edit the goal, open the instructions file, add context to agents on or off, import a bundle. |
| **Memory** | Filter, read and delete the notes agents saved. |

<details>
<summary>More screenshots</summary>

| | |
| --- | --- |
| ![Threads grouped by state](assets/screenshots/01-threads.png) | ![An opened thread with its agents](assets/screenshots/02-details.png) |
| ![Setup tab](assets/screenshots/03-context.png) | ![Memory tab](assets/screenshots/04-memory.png) |
| ![Light and dark themes](assets/screenshots/05-light.png) | ![Opt-in per project](assets/screenshots/06-off.png) |

</details>

## Quick start

1. Install **Project Brain** from Orca's plugin catalog (Settings → Plugins).
2. Open a project and press **Turn on** in the Projects panel (or run *Projects: Enable in this
   project* from the palette).
3. Write a one-line goal in **Setup**, then add your team rules to `INSTRUCTIONS.md`.
4. Start any agent. Its first prompt now begins with the project context, and it can save and
   read notes with the `project_context` tool.
5. Optional: press **Start a coordinator** in **Threads** to let one agent plan and hand out the
   work. Pick its agent from the ones Orca has installed; it opens as a chat or a terminal per
   your Chat | CLI setting in Orca. This needs orchestration turned on in Settings → Experimental.
6. Optional: press **Set up** under **Project bot** in **Threads** for a coordinator that stays:
   see [Project bot](#project-bot).

## Project bot

Orca's [bots](https://orca.dev/docs/bots) already do what a project coordinator needs: a chat,
items under **Needs you**, workers in their own worktrees, schedules and events, and replies in
Slack, GitHub or Linear. Project Brain makes one of them the coordinator of a project:

1. In **Threads**, open **Project bot** and press **Set up** (or run **Projects: Set up project
   bot**). The plugin writes `~/.orca-projects/<project>/bot/SOUL.md`: the project, its goal,
   how to read its brain with `project_context`, and how to hand work to workers with the
   project's defaults.
2. In the sidebar's **Bots** section, select **+** → **New bot** → **Start from scratch**, name it
   (the panel suggests *<project> coordinator*) and select **Create**.
3. In the bot's settings, under **Project**, set **Bound project** to this project.
4. In the bot's first chat, send the message the panel shows: *Set yourself up from
   <path to SOUL.md>: copy it word for word as your SOUL.md and follow it.*

The bot works in its own folder, so it names the project by its repository path when it calls
`project_context`; SOUL.md says so. The panel shows the project while the bot's chat is focused: it finds the repository named
in the bot's SOUL.md, and the server also remembers the bot's folder in
`~/.orca-projects/aliases.json` the first time the bot names the project by path. If its agent does not see the `projects` MCP server, SOUL.md
tells it to add it with `orca bot tools add`. Press **Write SOUL.md again** after you change the
goal or the worker defaults, then ask the bot to read it again. The bot runs while your computer
is awake; see Orca's docs for schedules, connectors and who can ask it.

## Move a project in

Bring a project's brain from Claude Projects (or anywhere else) as a **bundle**: a `.zip` or a
folder with the same files as a project home plus a `bundle.json`:

```
bundle.json          {"version": 1, "repository": "owner/repo", "name": "My project"}
project.json         optional: goal and other settings, merged over yours
INSTRUCTIONS.md      optional: replaces the instructions
memory/<name>.md     optional: notes, same format as the plugin's own
files/...            optional: materials
```

1. Put it in `~/.orca-projects/inbox/` (outside every repository, so it is never committed).
2. Open the project in Orca. The Projects panel lists every bundle in the inbox, the ones whose
   `repository` (matched against the checkout's git remotes) or `path` names this project first.
3. Pick one and press **Import**. Turning a project on imports its bundle by itself when exactly
   one bundle names it.

Importing backs the current project home up to `~/.orca-projects/backups/`, copies the files in,
rebuilds the memory index and moves the bundle to `inbox/imported/`.

<details>
<summary>Prompt to make a bundle with Claude</summary>

Paste it into the Claude project you want to move (it is also in **Setup → Import**):

```text
Export everything you know about this project as a Project Brain bundle for Orca.

Create a zip file named <project>-brain.zip with this layout:

- bundle.json: {"version": 1, "repository": "<owner>/<repo>", "name": "<project name>"}
  ("repository" is the GitHub repository of the code; use "path": "~/path/to/checkout" instead if there is none.)
- project.json: {"goal": "<the project's goal in one sentence, at most 280 characters>"}
- INSTRUCTIONS.md: the standing rules every agent must follow in this project, at most 16,000 characters: conventions, preferences, what is already approved, how to communicate and in which language.
- memory/<short-name>.md: one note per subject (decisions, architecture, status, open questions, people's preferences). Lowercase names with hyphens, at most 200 notes. Each note starts with:
  ---
  title: <at most 64 characters>
  description: <one sentence on when to read it, at most 150 characters>
  updated: <ISO 8601 date>
  ---
  followed by the content, at most 8 KB.
- files/: longer material worth keeping whole, as Markdown: specs, plans, issue lists, and a dated summary of the conversation history with its decisions and open items.

Include the project's memory, knowledge files and documents. Leave out secrets, tokens and passwords. Give me the zip to download.
```

</details>

## What it does

- **Project instructions.** `INSTRUCTIONS.md` (up to 16 000 characters) and the goal go in front
  of the first prompt Orca sends to each agent session: a launch prompt, an orchestration
  dispatch, an automation or `orca terminal send`. Later prompts in the same session pass
  unchanged. Text you type into an agent yourself is not hooked by Orca; for those sessions the
  MCP server tells the agent to read the context itself.
- **Memory.** One Markdown note per subject in `memory/`, with an index (`MEMORY.md`) that goes
  into the same block. Agents use the `project_context` MCP tool: `read`, `memory_read`,
  `memory_save`, `memory_delete`. Limits: 200 notes, title 64 characters, description 150,
  content 8 KB.
- **Coordinator.** Starts an agent with the project context and Orca's orchestration skill; it
  hands tasks to workers, each in its own worktree. The panel offers the agents `orca agent
  installed` lists, with `project.json`'s agent picked first; model and effort come from
  `project.json` and go only with that agent. It starts through Orca's CLI (`orca agent launch`),
  so it opens as a chat when your Chat | CLI setting says so; the plugin host API can only open
  terminals, and the panel falls back to one when the CLI is not found.

> Tested on Orca 1.4.299 (macOS) with Claude Code. Tasks are tracked in
> [issues](https://github.com/bogusweb/orca-project-brain/issues).

## Turning it on

Three levels decide whether a project is on, most important first:

| Level | Where | Who sets it |
| --- | --- | --- |
| 1. Repository | `.orca/projects.json` in the main checkout | The team, by commit |
| 2. Local | `~/.orca-projects/<project>/project.json` | You, with the palette commands |
| 3. Default | Settings → Plugins → Project Brain → "Enable in new projects" | You (off by default) |

A project's home is named after its repository (the `origin` remote, `owner/name`), so the
memory stays when you remove the repository from Orca and add it again, or open another clone
of it. A home made by an earlier version, named after Orca's project id, moves there on its
own. A folder without a Git remote keeps a home named after Orca's project id.

Palette commands (with a workspace open):

- **Projects: Enable in this project** creates the project home with an empty `INSTRUCTIONS.md`.
- **Projects: Disable in this project** stops the injection; files stay on disk.
- **Projects: Show instructions file** prints where the instructions live.
- **Projects: Start coordinator** starts the coordinator in the focused workspace.
- **Projects: Set up project bot** writes the project bot's SOUL.md and prints the steps left.

`project.json` holds the whole configuration:

```json
{
  "enabled": true,
  "goal": "One-sentence project goal",
  "inject": { "instructions": true, "memoryIndex": true },
  "coordinator": { "agent": "claude", "model": "opus", "effort": "high" },
  "threads": { "agent": "codex", "worktree": "new-child" }
}
```

The repository file takes the same keys except the coordinator's `model`, which stays local
because it depends on each person's subscription. Unknown keys and wrong types are ignored.

## Threads groups

The Threads tab shows the workspaces of the focused project, grouped the way you act on them:

| Group | When |
| --- | --- |
| Needs you | An agent is blocked or waiting for an answer or a permission |
| Working | An agent is working |
| Ready for review | The branch has an open pull request (not a draft) |
| Merging | The pull request is approved or set to auto-merge |
| Idle | Nothing runs and there is no open pull request, or only a draft |
| Resolved | The pull request was merged or closed |

Agent states come from Orca and move a workspace between groups as they change. Pull requests
come from the GitHub CLI (`gh pr list`, one call per project, cached for a minute and read again
when an agent finishes or you press Refresh), so `gh` must be installed and signed in. Pressing a
workspace opens it in Orca.

## Where files live

The project home is outside the repository, so an agent never commits memory by mistake:

```
~/.orca-projects/
  workspaces.json        worktree path → project (kept current by the plugin)
  <project>-<hash>/
    project.json         local configuration
    INSTRUCTIONS.md      up to 16 000 characters
    memory/MEMORY.md     memory index (generated)
    memory/<name>.md     one note each
    files/               materials and thread results
    bot/SOUL.md          starting point for the project bot
  aliases.json           folders outside worktrees that belong to a project (bot homes)
  inbox/                 bundles waiting to be imported (.zip or folders)
  backups/               the project home as it was before each import
  bin/server.mjs         the MCP server, copied here by the plugin
```

### Why the MCP server lives in `bin/`

Orca starts a plugin's MCP server from the manifest's `command` and `args`, which cannot name a
file inside the plugin. The worker copies `mcp/server.mjs` and `mcp/memory.mjs` to
`~/.orca-projects/bin/` whenever they change, and the manifest starts it with `node -e`.
The server finds its project from its working directory (or a `path` the agent passes)
through `workspaces.json`.

## Projects on an Orca server

When a project lives on a [Remote Orca Server](https://www.onorca.dev/docs/remote-servers),
its agents run on that server, and Orca asks the **server's** plugins before they start. So
Project Brain runs where the agents run:

1. On the server, use the Orca desktop app, or `orca serve` on a Mac. A headless `orca serve`
   on Linux (orcad) loads no plugins at all, so Project Brain cannot run there.
2. Install Project Brain on the server: Settings → Plugins in Orca there, or from your laptop
   `orca plugin install bogusweb.project-brain --environment <server>`.
3. In Orca on the server, open the project and run **Projects: Enable in this project**. The
   project's home (`~/.orca-projects`, instructions, memory, bot) is on the server.

On your laptop the Projects panel recognises a workspace on a server: it names the server, shows
these steps, and lists the project's threads there with the state Orca reports (no pull requests,
since the checkout is not on the laptop). The laptop's own `~/.orca-projects` is not used for it.

<img src="docs/images/panel-remote.png" alt="The Projects panel for a workspace on the Orca server Mac mini: setup steps and the project's threads there" width="420">

SSH hosts and WSL are not served yet: the panel says so for their workspaces.

## Access it asks for

### Why "Full access"

Orca shows "Full access" for every plugin whose manifest says `"execution": "trusted-worker"`.
Orca has no narrower tier that could do this plugin's job. Hooks and event subscriptions run
only in a trusted worker, and so do commands without a built-in action. Orca's host API has no
file access, so the narrower tiers (`sandboxed-ui`, `declarative`, `data`) could not read the
instructions or memory either. Without a worker the plugin could add nothing to an agent's
prompt.

What the worker actually does outside Orca's host API:

- reads and writes `~/.orca-projects` (project homes, memory, instructions, the import inbox,
  the copied MCP server in `bin/`);
- reads `.orca/projects.json` in the repositories of your projects;
- runs `gh pr list` (read-only) for the PR state in Threads, when `gh` is installed; `gh` uses
  its own GitHub sign-in;
- runs Orca's own CLI: `orca agent launch` / `orca agent installed` for the coordinator, and
  `orca host list` (read-only) to name the server a workspace is on.

It does not read other files, open network connections itself, or touch SSH keys or other
saved logins.
The code is small and has no dependencies, so you can check this in `src/` and `mcp/`.

| Capability | Why |
| --- | --- |
| `workspace:read` | List projects, worktrees and terminals to know which project a prompt belongs to |
| `agent:launch` | Start the coordinator when you ask for it |
| `settings:own` | Read "Enable in new projects" |
| `agent:read` | Hear agent state changes for the Overview |
| `workspace:write` | Open a workspace when you press it in the Overview |

Hooks: `agent.launch.before` (remembers which workspace a terminal belongs to, puts the project
block in front of a launch prompt carried in the command, and adds model flags only to the
coordinator launch you started) and `agent.prompt.before` (adds the project block). Both pass the event unchanged on
any error. Local workspaces only: SSH, WSL and `runtime:` hosts are left alone (a server runs its
own copy of the plugin, see [Projects on an Orca server](#projects-on-an-orca-server)).

MCP server `projects`: runs `node` with the installed `server.mjs`; it reads and writes only
`~/.orca-projects`. No network, no telemetry, no dependencies.

## Development

No build step: Orca transpiles TypeScript when it loads the plugin.

```sh
npm test                          # unit tests, Node 22.18+
orca plugin dev watch . --check   # load into a running Orca
orca plugin validate . --json
```

## Contributing

Found a bug or have an idea? Use **Report** at the bottom of the Projects panel, or
[open an issue](https://github.com/bogusweb/orca-project-brain/issues/new/choose). Pull requests
are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT
