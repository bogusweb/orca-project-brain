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
