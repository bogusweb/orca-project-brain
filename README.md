# Project Brain for Orca

Projects for [Orca](https://orca.dev): shared instructions, file-based memory and project context
for every agent Orca launches, in the spirit of Claude Projects. It works with any agent Orca
runs and stays off until you turn it on for a project.

> Status: early development (v0.1, stage P1). Tasks are tracked in
> [issues](https://github.com/bogusweb/orca-project-brain/issues).

## What it does today

- **Opt-in per project.** Nothing changes in a project until it is enabled.
- **Project instructions.** `INSTRUCTIONS.md` (up to 16 000 characters) and the project goal are
  put in front of the first prompt Orca sends to each agent session: a launch prompt, an
  orchestration dispatch, an automation, or `orca terminal send`. Later prompts in the same
  session pass unchanged. Text you type into an agent yourself is never hooked by Orca.
- **Memory index.** If `memory/MEMORY.md` exists, its index goes in the same block. Reading and
  writing notes through the `project_context` MCP tool is the next stage.

Coming next: the `project_context` MCP server (P2), the Projects panel, a coordinator command
(P3) and an overview of thread states (P4).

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
    memory/MEMORY.md     memory index
    files/               materials and thread results
```

## Access it asks for

| Capability | Why |
| --- | --- |
| `workspace:read` | List projects, worktrees and terminals to know which project a prompt belongs to |
| `settings:own` | Read "Enable in new projects" |
| `agent:read` | Hear agent state changes for the Overview |
| `workspace:write` | Open a workspace when you press it in the Overview |

Hooks: `agent.launch.before` (only remembers which workspace a terminal belongs to, never changes
the launch) and `agent.prompt.before` (adds the project block). Both pass the event unchanged on
any error. Local workspaces only: SSH, WSL and `runtime:` hosts are left alone.

## Development

No build step: Orca transpiles TypeScript when it loads the plugin.

```sh
npm test                          # unit tests, Node 22.18+
orca plugin dev watch . --check   # load into a running Orca
orca plugin validate . --json
```

## License

MIT
