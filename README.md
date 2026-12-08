# Project Brain for Orca

Projects for [Orca](https://orca.dev): shared instructions, file-based memory and project context
for every agent Orca launches, in the spirit of Claude Projects. It works with any agent Orca
runs and stays off until you turn it on for a project.

> Status: v0.1, tested on Orca 1.4.299 (macOS) with Claude Code. Tasks are tracked in
> [issues](https://github.com/bogusweb/orca-project-brain/issues); test notes are in
> [docs/spike.md](docs/spike.md).

## What it does

- **Opt-in per project.** Nothing changes in a project until it is enabled.
- **Project instructions.** `INSTRUCTIONS.md` (up to 16 000 characters) and the project goal are
  put in front of the first prompt Orca sends to each agent session: a launch prompt, an
  orchestration dispatch, an automation, or `orca terminal send`. Agents whose CLI takes the
  launch prompt as an argument (Claude Code, Codex) get it in that argument, through
  `agent.launch.before`, because Orca does not run `agent.prompt.before` for it. Later prompts in the same
  session pass unchanged. Text you type into an agent yourself is never hooked by Orca; for
  those sessions the MCP server tells the agent to read the context itself.
- **Memory.** One Markdown note per subject in `memory/`, with an index (`MEMORY.md`) that goes
  into the same block. Agents read and write notes through the `project_context` MCP tool:
  `read`, `memory_read`, `memory_save`, `memory_delete`. Limits: 200 notes, title 64
  characters, description 150, content 8 KB.
- **Projects panel.** One sidebar panel for the focused workspace's project, in three tabs:
  **Threads** (start the coordinator, and an overview of every workspace grouped by what it
  needs: waiting on you, working, ready for review, landing, idle, resolved), **Context** (goal,
  instructions, on/off for agents, storage) and **Memory** (search, read and delete notes).
- **Coordinator.** "Projects: Start coordinator" (or the panel) starts an agent in the
  workspace with the project context and Orca's orchestration skill; it hands tasks to workers,
  each in its own worktree. Agent, model and effort come from `project.json`. Needs
  orchestration turned on in Settings → Experimental.

## Turning it on

Three levels decide whether a project is on, most important first:

| Level | Where | Who sets it |
| --- | --- | --- |
| 1. Repository | `.orca/projects.json` in the main checkout | The team, by commit |
| 2. Local | `~/.orca-projects/<project>/project.json` | You, with the palette commands |
| 3. Default | Settings → Plugins → Project Brain → "Enable in new projects" | You (off by default) |

Palette commands (with a workspace open):

- **Projects: Enable in this project** creates the project home with an empty `INSTRUCTIONS.md`.
- **Projects: Disable in this project** stops the injection; files stay on disk.
- **Projects: Show instructions file** prints where the instructions live.
- **Projects: Start coordinator** starts the coordinator in the focused workspace.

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

## Overview

The Overview tab shows the workspaces of the focused project, grouped the way you act on them:

| Group | When |
| --- | --- |
| Waiting on you | An agent is blocked or waiting for an answer or a permission |
| Working | An agent is working |
| Ready for review | The branch has an open pull request (not a draft) |
| Landing | The pull request is approved or set to auto-merge |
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
  bin/server.mjs         the MCP server, copied here by the plugin
```

### Why the MCP server lives in `bin/`

Orca starts a plugin's MCP server from the manifest's `command` and `args`, which cannot name a
file inside the plugin. The worker copies `mcp/server.mjs` and `mcp/memory.mjs` to
`~/.orca-projects/bin/` whenever they change, and the manifest starts it with `node -e`.
The server finds its project from its working directory (or a `path` the agent passes)
through `workspaces.json`.

## Access it asks for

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
any error. Local workspaces only: SSH, WSL and `runtime:` hosts are left alone.

MCP server `projects`: runs `node` with the installed `server.mjs`; it reads and writes only
`~/.orca-projects`. No network, no telemetry, no dependencies.

## Development

No build step: Orca transpiles TypeScript when it loads the plugin.

```sh
npm test                          # unit tests, Node 22.18+
orca plugin dev watch . --check   # load into a running Orca
orca plugin validate . --json
```

## License

MIT
