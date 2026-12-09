# Contributing to Project Brain

Thanks for helping. Project Brain is a small plugin for [Orca](https://orca.dev): a goal,
instructions and file-based memory for every agent Orca starts in a project, plus the Projects
panel that shows its threads by state. This page says how to report a problem, propose a change
and send a pull request.

## Report a bug or ask for a feature

Use the **Report** link at the bottom of the Projects panel, or
[open a new issue](https://github.com/bogusweb/orca-project-brain/issues/new/choose) and pick:

- **Bug report** for something that does not work as it should. Add the Project Brain and Orca
  versions, your operating system, the steps to see it again, and the lines from Orca's plugin log
  that mention `project-brain`.
- **Feature request** for an idea. Start from the problem you have, not from the solution.

Search the [open issues](https://github.com/bogusweb/orca-project-brain/issues) first. Leave out
tokens, secrets and private project content: the issue tracker is public.

A security problem goes to the maintainer privately, through the repository's
[Security tab](https://github.com/bogusweb/orca-project-brain/security), not to a public issue.

## Before you write code

For anything larger than a small fix, open an issue first and say what you plan to change. The
plugin keeps a narrow scope on purpose (see [What it does](README.md#what-it-does)): it uses
Orca's own orchestration, automations and agents and does not build its own.

## Set up

You need Node 22.18 or newer and, to try the plugin, Orca 1.4.276 or newer.

```sh
git clone https://github.com/bogusweb/orca-project-brain
cd orca-project-brain
npm install
npm test                          # unit tests
orca plugin dev watch . --check   # load into a running Orca
orca plugin validate . --json     # the catalog's checks
```

There is no build step: Orca transpiles TypeScript when it loads the plugin.

## Where things live

| Path | What it is |
| --- | --- |
| `orca-plugin.json` | The manifest: hooks, events, commands, the panel and the MCP server. |
| `src/worker.ts` | The plugin's worker: hooks, events, commands and the panel's requests. |
| `src/frame/` | The Projects panel, a plain HTML page (`index.html`, `app.ts`, `panel.css`). |
| `src/protocol.ts`, `src/overview-protocol.ts` | The contract between the panel and the worker. |
| `mcp/server.mjs` | The `projects` MCP server agents use to read and save memory. Plain JavaScript, no dependencies. |
| `test/` | Unit tests, run with Node's test runner. |
| `scripts/preview/` | A preview of the panel outside Orca, with demo data. |

## Work on the panel

The panel follows a fixed design: one column, hairline sections, coloured squares and one line per
thread, in Orca's dark and light themes. Keep new UI in that style and reuse the classes in
`src/frame/panel.css`. To see a change without Orca:

```sh
node scripts/preview/serve.mjs              # http://localhost:4417/?scenario=threads
node scripts/preview/serve.mjs --shot out/  # one PNG per scenario (needs Playwright)
```

Add screenshots of the panel before and after to the pull request.

## Pull requests

1. Fork the repository and branch from `main`.
2. Keep one change per pull request, with tests for new behaviour in `test/`.
3. Run `npm test` and, if you have Orca, `orca plugin validate . --json`. CI runs `npm test` on
   every pull request.
4. Write the title as what the change does, in the imperative ("Show the PR state in the thread
   row"), and say why in the description.
5. Do not change `version` in `orca-plugin.json` or add tags: the maintainer does that when
   releasing.

UI text is in English. Write plainly, the way the panel already reads.

Adding a capability, command or panel asks every user to approve the plugin again, so say in the
pull request why it is needed.

## Code style

- TypeScript run as is by Orca and by Node's type stripping: no enums, namespaces or parameter
  properties.
- No runtime dependencies. The MCP server stays plain JavaScript.
- Hooks pass the event unchanged on any error: a plugin problem must never stop an agent.
- Comments say why, not what.

## License

By contributing you agree that your contributions are licensed under the
[MIT License](LICENSE).
