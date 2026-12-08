// Orca 1.4.299 hands agents whose CLI takes the prompt as an argument (Claude Code, Codex,
// Gemini and others) their launch prompt inside the launch command, and `agent.prompt.before`
// never sees it. `agent.launch.before` does, so the project block goes into that argument.
//
// Orca quotes the prompt for POSIX shells as a run of '…' literals, "'" quotes and "\\"
// backslashes (quotePortableUnixArg in Orca's tui-agent-startup-shell.ts); this file reads and
// writes exactly that form. Windows command lines (cmd, PowerShell) are left alone.

/** One POSIX-quoted argument as Orca writes it, at the very end of the command. */
const TRAILING_ARG = /(?:'[^']*'|"'"|"\\\\")+$/

/**
 * Flags after which Orca puts the prompt (argv separator, Gemini-style interactive prompt), bare
 * or quoted: Orca 1.4.299 quotes every argument, as in `claude '--permission-mode' 'auto' '--' '…'`.
 */
const PROMPT_LEADERS = ['--', '--prompt-interactive', '--prompt', '-i'].flatMap((flag) => [
  ` ${flag} `,
  ` '${flag}' `
])

export const quotePosix = (value: string): string => {
  if (!value) return "''"
  const parts: string[] = []
  let literal = ''
  const flush = (): void => {
    if (literal) parts.push(`'${literal}'`)
    literal = ''
  }
  for (const char of value) {
    if (char === "'") {
      flush()
      parts.push(`"'"`)
    } else if (char === '\\') {
      flush()
      parts.push('"\\\\"')
    } else {
      literal += char
    }
  }
  flush()
  return parts.join('')
}

const unquotePosix = (quoted: string): string =>
  (quoted.match(/'[^']*'|"'"|"\\\\"/g) ?? [])
    .map((part) => (part === `"'"` ? "'" : part === '"\\\\"' ? '\\' : part.slice(1, -1)))
    .join('')

export type LaunchPrompt = { head: string; leader: string; prompt: string }

/** Splits a launch command into the part before the prompt and the prompt itself. */
export const readLaunchPrompt = (command: string): LaunchPrompt | null => {
  const match = TRAILING_ARG.exec(command)
  if (!match) return null
  const before = command.slice(0, match.index)
  const leader = PROMPT_LEADERS.find((candidate) => before.endsWith(candidate))
  if (!leader) return null
  return { head: before.slice(0, -leader.length), leader, prompt: unquotePosix(match[0]) }
}

/** Rewrites the launch prompt, or returns the command unchanged when it holds none. */
export const rewriteLaunchPrompt = (
  command: string,
  change: (prompt: string) => string,
  platform: string = process.platform
): string => {
  if (platform === 'win32') return command
  const found = readLaunchPrompt(command)
  if (!found) return command
  const prompt = change(found.prompt)
  return prompt === found.prompt ? command : `${found.head}${found.leader}${quotePosix(prompt)}`
}
