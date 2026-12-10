// The project block put in front of the first prompt of each agent session. Fixed order:
// goal, instructions, memory index, one sentence about the `project_context` tool.

import type { InjectOptions } from './config.ts'

export const INSTRUCTIONS_MAX_LENGTH = 16_000
export const MEMORY_INDEX_MAX_LENGTH = 4_000

export const BLOCK_OPEN = '<project-context>'
export const BLOCK_CLOSE = '</project-context>'

export type BlockInput = {
  projectName: string
  goal: string
  instructions: string | null
  memoryIndex: string | null
  inject: InjectOptions
}

/** Cuts text at a line break near `max` and says where the rest is. */
export const truncate = (text: string, max: number, rest: string): string => {
  if (text.length <= max) return text
  const cut = text.lastIndexOf('\n', max)
  const end = cut > max * 0.8 ? cut : max
  return `${text.slice(0, end).trimEnd()}\n\n[Truncated: read the rest with ${rest}.]`
}

/** Drops the HTML comments the instructions template uses for hints to the person. */
export const stripComments = (text: string): string => text.replace(/<!--[\s\S]*?-->/g, '').trim()

/** What agents get of the file: hint comments and the file's own top heading (the block has its own) removed. */
export const instructionsText = (raw: string | null): string =>
  stripComments(raw ?? '').replace(/^#\s+Project instructions\s*\n*/i, '').trim()

/** Returns the block, or null when there is nothing worth sending. */
export const buildProjectBlock = (input: BlockInput): string | null => {
  const sections: string[] = []

  if (input.goal) sections.push(`Project goal: ${input.goal}`)

  const instructions = input.inject.instructions ? instructionsText(input.instructions) : ''
  if (instructions) {
    sections.push(
      `## Project instructions\n\n${truncate(
        instructions,
        INSTRUCTIONS_MAX_LENGTH,
        "project_context action 'read'"
      )}`
    )
  }

  const memoryIndex = input.inject.memoryIndex
    ? (input.memoryIndex ?? '')
        .replace(/^#\s+Project memory\s*/i, '')
        .replace(/^_No notes yet\._$/m, '')
        .trim()
    : ''
  if (memoryIndex) {
    sections.push(
      `## Project memory (index)\n\n${truncate(
        memoryIndex,
        MEMORY_INDEX_MAX_LENGTH,
        "project_context action 'memory_read'"
      )}`
    )
  }

  if (sections.length === 0) return null

  sections.push(
    'Use the MCP tool `project_context` to read the full instructions and memory notes, and to save facts a later session will need.'
  )

  return [`${BLOCK_OPEN}`, `Project: ${input.projectName}`, ...sections, BLOCK_CLOSE].join('\n\n')
}

/** Puts the block in front of a prompt, once: a prompt that already holds one is left alone. */
export const prependBlock = (prompt: string, block: string | null): string => {
  if (!block || prompt.includes(BLOCK_OPEN)) return prompt
  return `${block}\n\n${prompt}`
}
