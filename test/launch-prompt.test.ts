import assert from 'node:assert/strict'
import { test } from 'node:test'
import { quotePosix, readLaunchPrompt, rewriteLaunchPrompt } from '../src/launch-prompt.ts'

const tricky = "it's a \\ test\nwith 'quotes' and $HOME `ticks`"

test('reads back what Orca quoted, for each prompt position', () => {
  for (const leader of [' -- ', ' --prompt-interactive ']) {
    const found = readLaunchPrompt(`claude --flag${leader}${quotePosix(tricky)}`)
    assert.deepEqual(found, { head: 'claude --flag', leader, prompt: tricky })
  }
  assert.equal(quotePosix(''), "''")
})

test('commands without a trailing prompt are left alone', () => {
  assert.equal(readLaunchPrompt('claude'), null)
  assert.equal(readLaunchPrompt("claude --model 'opus'"), null)
  assert.equal(rewriteLaunchPrompt('claude', () => 'x'), 'claude')
})

test('rewrites the prompt and keeps the rest of the command', () => {
  const command = `codex -c a=b -- ${quotePosix('fix it')}`
  const rewritten = rewriteLaunchPrompt(command, (p) => `CTX\n${p}`, 'darwin')
  assert.equal(rewritten, `codex -c a=b -- ${quotePosix('CTX\nfix it')}`)
  assert.equal(readLaunchPrompt(rewritten)!.prompt, 'CTX\nfix it')
})

test('Windows command lines are not touched', () => {
  const command = `claude -- 'fix it'`
  assert.equal(rewriteLaunchPrompt(command, () => 'x', 'win32'), command)
})

test('a real POSIX shell reads the rewritten prompt back unchanged', async () => {
  const { execFileSync } = await import('node:child_process')
  const command = rewriteLaunchPrompt(`printf %s -- ${quotePosix('x')}`, () => tricky, 'darwin')
  const printed = execFileSync('sh', ['-c', command.replace('printf %s -- ', 'printf %s ')], { encoding: 'utf8' })
  assert.equal(printed, tricky)
})

test('reads the commands Orca 1.4.299 really sends, with every argument quoted', () => {
  const claude = `claude '--permission-mode' 'auto' '--' ${quotePosix('Czy na początku…')}`
  assert.deepEqual(readLaunchPrompt(claude), {
    head: "claude '--permission-mode' 'auto'",
    leader: " '--' ",
    prompt: 'Czy na początku…'
  })
  const codex = `codex '-c' 'disable_paste_burst=true' '--approve-for-me' '--' ${quotePosix("Czy widzisz? It's")}`
  assert.equal(readLaunchPrompt(codex)?.prompt, "Czy widzisz? It's")
  // A quoted flag value at the end is not a prompt.
  assert.equal(readLaunchPrompt("claude '--permission-mode' 'auto'"), null)
})
