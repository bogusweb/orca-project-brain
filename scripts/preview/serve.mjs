// Preview of the Projects panel outside Orca: transpiles the frame (src/frame) and the demo data
// (scripts/preview/demo.ts) the way Orca does, serves them with a stand-in `window.orca`, and with
// --shot saves one PNG per scenario. The page is the same HTML and CSS Orca loads in its frame.
//
//   node scripts/preview/serve.mjs                 # http://localhost:4417/?scenario=threads
//   node scripts/preview/serve.mjs --shot out/     # out/<scenario>.png, 420 px wide, 2x
//
// Needs `typescript` (dev dependency) and, for --shot, Playwright.
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { mkdir, readFile, readdir } from 'node:fs/promises'
import { dirname, extname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const args = process.argv.slice(2)
const shotDir = args.includes('--shot') ? resolve(args[args.indexOf('--shot') + 1] ?? 'shots') : null
const width = Number(args.includes('--width') ? args[args.indexOf('--width') + 1] : 420)
const port = Number(process.env.PORT ?? 4417)

const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.ts': 'text/javascript' }

const transpile = (source) =>
  ts
    .transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: false } })
    .outputText

const MOCK = `
const params = new URLSearchParams(location.search)
const { scenarios } = await import('/scripts/preview/demo.ts')
const scenario = scenarios[params.get('scenario') ?? 'threads']
const theme = scenario.theme ?? 'dark'
document.documentElement.classList.add(theme)
document.documentElement.style.setProperty('--orca-background', theme === 'light' ? '#ffffff' : '#121316')
localStorage.clear()
for (const [key, value] of Object.entries(scenario.storage ?? {})) localStorage.setItem('pb.' + key, JSON.stringify(value))
const none = { dispose() {} }
const calls = {}
const handlers = {}
window.orca = {
  api: { major: 1, minor: 10 },
  locale: 'en-GB',
  host: { call: async () => null, has: () => false },
  on: () => none,
  plugin: {
    request: async (name) => {
      const n = (calls[name] = (calls[name] ?? 0) + 1)
      return structuredClone(scenario.requests[name + '#' + n] ?? scenario.requests[name] ?? { message: 'Done.' })
    },
    on: (name, handler) => ((handlers[name] ??= []).push(handler), none)
  },
  storage: { get: async () => null, set: async () => {}, delete: async () => {}, keys: async () => [], onDidChange: () => none }
}
await import('/src/frame/app.ts')
// The scenario's steps: clicks, typing into the editor, panel events.
const pause = () => new Promise((done) => setTimeout(done, 60))
for (const step of scenario.steps ?? []) {
  await pause()
  if (typeof step === 'string') document.querySelector(step)?.click()
  else if ('emit' in step) (handlers[step.emit] ?? []).forEach((handler) => handler({}))
  else {
    const field = document.querySelector('textarea.editor')
    field.value += step.type
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }
}
await pause()
window.__stepsDone = true
`

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://localhost:${port}`)
  try {
    if (url.pathname === '/' || url.pathname === '/index.html') {
      const html = (await readFile(join(root, 'src/frame/index.html'), 'utf8'))
        .replace('href="panel.css"', 'href="/src/frame/panel.css"')
        .replace('<script type="module" src="app.ts"></script>', `<script type="module">${MOCK}</script>`)
      res.writeHead(200, { 'content-type': TYPES['.html'] }).end(html)
      return
    }
    const file = join(root, url.pathname)
    if (relative(root, file).startsWith('..')) throw new Error('outside')
    const ext = extname(file)
    const body = await readFile(file, 'utf8')
    res.writeHead(200, { 'content-type': TYPES[ext] ?? 'text/plain' }).end(ext === '.ts' ? transpile(body) : body)
  } catch {
    res.writeHead(404).end()
  }
})

await new Promise((done) => server.listen(port, done))

if (!shotDir) {
  console.log(`Preview: http://localhost:${port}/?scenario=threads`)
} else {
  // Playwright may be installed globally rather than in the project.
  const { chromium } = createRequire(import.meta.url)('playwright')
  const demo = await readFile(join(root, 'scripts/preview/demo.ts'), 'utf8')
  const names = [...demo.slice(demo.indexOf('export const scenarios')).matchAll(/^  (\w+): \{/gm)].map((match) => match[1])
  await mkdir(shotDir, { recursive: true })
  const browser = await chromium.launch()
  for (const name of names) {
    const page = await browser.newPage({ viewport: { width, height: 400 }, deviceScaleFactor: 2 })
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(`http://localhost:${port}/?scenario=${name}`)
    await page.waitForFunction(() => window.__stepsDone)
    await page.waitForTimeout(100)
    await page.screenshot({ path: join(shotDir, `${name}.png`), fullPage: true })
    if (errors.length) console.error(`${name}: ${errors.join('; ')}`)
    await page.close()
  }
  await browser.close()
  console.log(`Saved ${names.length} shots to ${shotDir}: ${(await readdir(shotDir)).join(', ')}`)
  server.close()
}
