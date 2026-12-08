// A small reader for .zip bundles, with no dependencies: stored and deflated entries only,
// no encryption, no Zip64. Bundles are a few Markdown files, so the whole archive is read into
// memory, within the limits below.

import { readFile } from 'node:fs/promises'
import { inflateRawSync } from 'node:zlib'

export const ZIP_LIMITS = Object.freeze({
  archiveBytes: 25 * 1024 * 1024,
  entries: 2_000,
  totalBytes: 50 * 1024 * 1024
})

export type ZipEntry = {
  /** Path inside the archive, always with forward slashes. */
  name: string
  directory: boolean
  read(): Buffer
}

export class ZipError extends Error {}

const EOCD = 0x06054b50
const CENTRAL = 0x02014b50
const LOCAL = 0x04034b50

/** Refuses paths that could leave the folder they are extracted to. */
export const safeEntryName = (name: string): string | null => {
  const unified = name.replace(/\\/g, '/')
  if (unified.startsWith('/') || /^[A-Za-z]:/.test(unified)) return null
  const parts = unified.split('/').filter((part) => part !== '' && part !== '.')
  if (parts.length === 0 || parts.some((part) => part === '..')) return null
  return parts.join('/') + (unified.endsWith('/') ? '/' : '')
}

export const readZip = (data: Buffer): ZipEntry[] => {
  if (data.length > ZIP_LIMITS.archiveBytes) throw new ZipError('The archive is too large.')
  let eocd = -1
  for (let at = data.length - 22; at >= Math.max(0, data.length - 22 - 0xffff); at -= 1) {
    if (data.readUInt32LE(at) === EOCD) {
      eocd = at
      break
    }
  }
  if (eocd < 0) throw new ZipError('Not a zip archive.')
  const count = data.readUInt16LE(eocd + 10)
  const offset = data.readUInt32LE(eocd + 16)
  if (count === 0xffff || offset === 0xffffffff) throw new ZipError('Zip64 archives are not supported.')
  if (count > ZIP_LIMITS.entries) throw new ZipError('The archive has too many files.')

  const entries: ZipEntry[] = []
  let total = 0
  let at = offset
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > data.length || data.readUInt32LE(at) !== CENTRAL) throw new ZipError('The archive is damaged.')
    const flags = data.readUInt16LE(at + 8)
    const method = data.readUInt16LE(at + 10)
    const compressedSize = data.readUInt32LE(at + 20)
    const size = data.readUInt32LE(at + 24)
    const nameLength = data.readUInt16LE(at + 28)
    const extraLength = data.readUInt16LE(at + 30)
    const commentLength = data.readUInt16LE(at + 32)
    const localOffset = data.readUInt32LE(at + 42)
    const rawName = data.toString(flags & 0x800 ? 'utf8' : 'latin1', at + 46, at + 46 + nameLength)
    at += 46 + nameLength + extraLength + commentLength

    const name = safeEntryName(rawName)
    if (!name || rawName.startsWith('__MACOSX/')) continue
    if (flags & 0x1) throw new ZipError(`"${name}" is encrypted.`)
    total += size
    if (total > ZIP_LIMITS.totalBytes) throw new ZipError('The archive unpacks to more than 50 MB.')
    const directory = name.endsWith('/')

    entries.push({
      name: directory ? name.slice(0, -1) : name,
      directory,
      read: () => {
        if (directory) return Buffer.alloc(0)
        if (data.readUInt32LE(localOffset) !== LOCAL) throw new ZipError(`"${name}" is damaged.`)
        const start =
          localOffset + 30 + data.readUInt16LE(localOffset + 26) + data.readUInt16LE(localOffset + 28)
        const raw = data.subarray(start, start + compressedSize)
        if (method === 0) return Buffer.from(raw)
        if (method === 8) {
          const out = inflateRawSync(raw, { maxOutputLength: Math.max(size, 1) })
          if (out.length !== size) throw new ZipError(`"${name}" is damaged.`)
          return out
        }
        throw new ZipError(`"${name}" uses an unsupported compression method.`)
      }
    })
  }
  return entries
}

export const readZipFile = async (path: string): Promise<ZipEntry[]> => readZip(await readFile(path))
