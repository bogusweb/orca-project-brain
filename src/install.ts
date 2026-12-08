// Orca gives a plugin's MCP server no way to name a file inside the plugin, so the worker
// copies the server to a fixed place in the home folder and the manifest starts it from there:
//   node -e "import(pathToFileURL(join(homedir(), '.orca-projects', 'bin', 'server.mjs')))"

import { copyFile, mkdir, readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const SERVER_FILES = ['server.mjs', 'memory.mjs'] as const

export const serverSourceDir = (): string => fileURLToPath(new URL('../mcp/', import.meta.url))

export const serverInstallDir = (homeRoot: string): string => join(homeRoot, 'bin')

const sameContent = async (a: string, b: string): Promise<boolean> => {
  try {
    const [left, right] = await Promise.all([readFile(a), readFile(b)])
    return left.equals(right)
  } catch {
    return false
  }
}

/** Copies the server files that changed; returns the names it wrote. */
export const installServer = async (
  homeRoot: string,
  sourceDir: string = serverSourceDir()
): Promise<string[]> => {
  const target = serverInstallDir(homeRoot)
  await mkdir(target, { recursive: true })
  const written: string[] = []
  for (const name of SERVER_FILES) {
    const from = join(sourceDir, name)
    const to = join(target, name)
    if (await sameContent(from, to)) continue
    const temporary = `${to}.${process.pid}.tmp`
    await copyFile(from, temporary)
    await rename(temporary, to)
    written.push(name)
  }
  return written
}
