# Spike: checks that need a running Orca

First run: 2026-12-08 on macOS with Orca 1.4.299 (results inline). Findings fixed since:
launch prompts and the `repoId::path` workspace id (see below). Run with Orca 1.4.276 or newer, orchestration on, the plugin loaded with
`orca plugin dev watch . --check`. Record the answer and the evidence under each item.

## Hooks and prompts

- [ ] `agent.prompt.before` fires for the first prompt of each way to start: new tab with a
      prompt, workspace create with an agent, `orca terminal send`, an automation, an
      orchestration dispatch.
      Found: it does **not** fire for `orca agent launch --prompt` with Claude Code: argv agents
      get the prompt inside the launch command. Fixed by rewriting that argument in
      `agent.launch.before` (`src/launch-prompt.ts`); re-check. `terminal send`: fires
      (`inputKind` "driving", `agent` null). Others: not checked yet.
- [ ] A 16 000-character block reaches Claude Code, Codex and OpenCode whole (no cut, no
      paste prompt that waits for Enter).
- [x] The `workspaceId` in `agent.launch.before` is the id `workspace.list` gives.
      Found: **no**, it is `<repoId>::<path>` (path may start with `~`), while `workspace.list`
      gives `identity:wt2:local:…`. Fixed: the worker resolves either form by path, and no longer
      caches ids it cannot resolve (that cache hid the `terminal.list` fallback).
- [x] `workspace.readContext().workspaceId` is the `workspace.list` id: yes.
- [x] The worker loads with relative `.ts` imports and `../mcp/memory.mjs`: yes.

## MCP server

- [x] `~/.orca-projects/bin/server.mjs` appears after the plugin loads: yes.
- [ ] The `projects` server shows under Settings → MCP servers → From plugins and starts with
      the manifest's `node -e` command: yes on macOS (`orca mcp list`). Linux, Windows: not checked.
- [x] Its working directory is the agent's worktree: yes (found without `path`).
- [ ] Which agents read the server's `instructions` field: Claude Code yes (it called
      `project_context` read on its own). Others: not checked.
- [ ] A note saved by one agent shows in the next session's index of another agent.

## Coordinator

- [ ] "Projects: Start coordinator" starts the agent with the project block and role.
- [ ] `--model` / `--effort` added by the launch hook are accepted by Claude Code; `-m` and
      `-c model_reasoning_effort=` by Codex.
- [ ] The coordinator starts two workers in new child worktrees and gets a report from each.

## Panel

- [x] `orca plugin check . --json` and `orca plugin validate . --json` pass: yes, no issues.
- [ ] Shots of each tab look right in light and dark themes. Dark Overview: fine. At 349 px
      the tab row overflowed ("Coordinator" cut): label shortened to "Lead"; re-check. Light
      theme shots need the Orca window hidden (`themeApplied: false` otherwise).

## Type check

`npm install && npm run typecheck` (needs the Orca CLI for `orca plugin types`). The first run
failed only on missing `@types/node`, now a dev dependency.
