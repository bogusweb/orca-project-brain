# Spike: checks that need a running Orca

Everything here is covered by unit tests against a stand-in host, but not yet against Orca
itself. Run with Orca 1.4.276 or newer, orchestration on, the plugin loaded with
`orca plugin dev watch . --check`. Record the answer and the evidence under each item.

## Hooks and prompts

- [ ] `agent.prompt.before` fires for the first prompt of each way to start: new tab with a
      prompt, workspace create with an agent, `orca terminal send`, an automation, an
      orchestration dispatch.
- [ ] A 16 000-character block reaches Claude Code, Codex and OpenCode whole (no cut, no
      paste prompt that waits for Enter).
- [ ] The `workspaceId` in `agent.launch.before` is the id `workspace.list` gives, or else
      the `terminal.list` fallback finds the terminal within the 2 s hook budget.
- [ ] `workspace.readContext().workspaceId` is the `workspace.list` id (the commands and panel
      rely on it).
- [ ] The worker loads with relative `.ts` imports (`./config.ts`) and the `.mjs` import of
      `../mcp/memory.mjs`; `import.meta.url` points into the plugin folder.

## MCP server

- [ ] `~/.orca-projects/bin/server.mjs` appears after the plugin loads.
- [ ] The `projects` server shows under Settings → MCP servers → From plugins and starts with
      the manifest's `node -e` command on macOS, Linux and Windows.
- [ ] Its working directory is the agent's worktree (if not, agents must pass `path`).
- [ ] Which agents read the server's `instructions` field.
- [ ] A note saved by one agent shows in the next session's index of another agent.

## Coordinator

- [ ] "Projects: Start coordinator" starts the agent with the project block and role.
- [ ] `--model` / `--effort` added by the launch hook are accepted by Claude Code; `-m` and
      `-c model_reasoning_effort=` by Codex.
- [ ] The coordinator starts two workers in new child worktrees and gets a report from each.

## Panel

- [ ] `orca plugin check . --json` and `orca plugin validate . --json` pass.
- [ ] Shots of each tab look right in light and dark themes.
