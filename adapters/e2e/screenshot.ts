import { randomUUID } from 'node:crypto'
import { closeSync, constants, mkdirSync, openSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'

const MAX_STEM_BYTES = 120
const MAX_SUFFIX_ATTEMPTS = 1000
const MAX_UUID_ATTEMPTS = 32
const RESERVED_WINDOWS_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i
const RESERVE_FLAGS = constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0)

export function sanitizeScreenshotStem(label: string | undefined): string | undefined {
  if (typeof label !== 'string') return undefined
  const stripped = label.normalize('NFC').trim().replace(/\.png$/i, '')
  if (!stripped) return undefined
  const cleaned = stripped
    .replace(/[^\p{L}\p{M}\p{N}._-]+/gu, '-')
    .replace(/\.{2,}/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-._\p{M}]+|[-._]+$/gu, '')
  if (!cleaned || RESERVED_WINDOWS_NAME.test(cleaned)) return undefined

  let out = ''
  let bytes = 0
  for (const ch of cleaned) {
    const len = Buffer.byteLength(ch, 'utf8')
    if (bytes + len > MAX_STEM_BYTES) break
    out += ch
    bytes += len
  }
  out = out.replace(/[-._]+$/g, '')
  if (!out || RESERVED_WINDOWS_NAME.test(out)) return undefined
  return out
}

function tryReserve(baseDir: string, file: string, data?: Uint8Array): string | undefined {
  if (!file || file === '.' || file === '..' || file.includes('/') || file.includes('\\') || file.includes('\0') || basename(file) !== file) {
    return undefined
  }
  const fullPath = resolve(baseDir, file)
  if (dirname(fullPath) !== baseDir) return undefined
  let fd: number
  try {
    fd = openSync(fullPath, RESERVE_FLAGS, 0o600)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code
    if (code === 'EEXIST' || code === 'ELOOP' || code === 'EISDIR') return undefined
    throw error
  }
  let closed = false
  try {
    if (data !== undefined) writeFileSync(fd, data)
    closeSync(fd)
    closed = true
    return fullPath
  } catch (error) {
    if (!closed) {
      try { closeSync(fd) } catch {}
    }
    rmSync(fullPath, { force: true })
    throw error
  }
}

export function reserveScreenshotFile(artifactsDir: string, label: string | undefined, data?: Uint8Array): { file: string, fullPath: string } {
  const baseDir = resolve(artifactsDir)
  mkdirSync(baseDir, { recursive: true })

  const stem = sanitizeScreenshotStem(label)
  if (stem) {
    for (let i = 1; i <= MAX_SUFFIX_ATTEMPTS; i++) {
      const file = i === 1 ? `${stem}.png` : `${stem}-${i}.png`
      const fullPath = tryReserve(baseDir, file, data)
      if (fullPath) return { file, fullPath }
    }
  }

  for (let i = 0; i < MAX_UUID_ATTEMPTS; i++) {
    const file = `${randomUUID()}.png`
    const fullPath = tryReserve(baseDir, file, data)
    if (fullPath) return { file, fullPath }
  }
  throw new Error('Could not reserve a unique screenshot filename in artifactsDir')
}
