# Releasing to the Orca catalog

The community catalog lists public, non-fork repositories with the `orca-plugin` topic and an
`orca-plugin.json` at the root. Each version is immutable: a fix is always a new tag. Adding a
capability, command or panel in an update asks every user to approve again.

1. All of [docs/spike.md](spike.md) is checked.
2. `npm test`, `orca plugin test . --json`, `orca plugin check . --json` and
   `orca plugin validate . --json` pass (validate exits 0).
3. Add `assets/cover.png` (1600×1000) and up to six screenshots (2560×1600, at most 1.5 MB
   each), and list them in the manifest's `cover` and `screenshots`. The panel is an html page
   (src/frame), so `node scripts/preview/serve.mjs --shot <dir>` renders it with demo data in
   every state (threads, details, context, memory, note, bot, import, off, light); `orca plugin
   shot .` shows the live panel in Orca.
   Add `assets/icon.png` (256×256) as `icon`.
4. Set `version` in `orca-plugin.json`, commit, then
   `git tag -a v0.1.0 -m v0.1.0 && git push origin v0.1.0`.
5. `gh repo edit bogusweb/orca-project-brain --add-topic orca-plugin`.
6. Check the entry at `orca.dev/plugins/bogusweb/orca-project-brain` (usually within an hour).

Catalog rules that shape the code: no binaries, native modules, archives or symlinks; source in
the open and free, no tracking; at most 2 000 files and 50 MiB.
