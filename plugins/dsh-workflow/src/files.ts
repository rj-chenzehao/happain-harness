/** Manage bounded UTF-8 files in one shared run directory. @module */
import { constants } from 'node:fs'
import { lstat, mkdir, open, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { invalid } from './errors.ts'
import type { ToolInfo } from './model.ts'

export const readTool = 'workflow_read_file'
export const writeTool = 'workflow_write_artifact'
export const readDescription = 'Read a UTF-8 shared input file from this run'
export const writeDescription = 'Write a UTF-8 artifact visible to workflow members'
export const fileLimit = 512 * 1024
const leaf = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,100}$/
const nameSchema = { type: 'string', pattern: leaf.source }
export const fileTools: [ToolInfo, ToolInfo] = [
  { id: readTool, description: readDescription, parameters: { type: 'object', properties: { name: nameSchema }, required: ['name'], additionalProperties: false } },
  { id: writeTool, description: writeDescription, parameters: { type: 'object', properties: { name: nameSchema, content: { type: 'string' } }, required: ['name', 'content'], additionalProperties: false } },
]

/** Only admit portable single file names. */
export function fileName(value: unknown): string {
  if (typeof value !== 'string' || !leaf.test(value) || value.endsWith('.') || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value)) invalid('Invalid shared file name')
  return value
}

/** Resolve a server-owned run directory and reject links and junctions. */
export async function runDirectory(root: string, id: string): Promise<string> {
  if (!/^[a-f0-9-]{36}$/i.test(id)) invalid('Invalid run ID')
  const path = resolve(root, id)
  await mkdir(path, { recursive: true })
  const info = await lstat(path)
  if (!info.isDirectory() || info.isSymbolicLink() || await realpath(path) !== path) invalid('Shared run directory is unavailable')
  return path
}

/** Read regular bounded text; workflow file tools never create links. */
export async function readFileText(directory: string, name: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted()
  const path = join(directory, fileName(name))
  const status = await lstat(path)
  if (!status.isFile() || status.isSymbolicLink() || status.nlink !== 1 || status.size > fileLimit) invalid('Shared file is unavailable or too large')
  const handle = await open(path, constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW ?? 0))
  try {
    const bytes = Buffer.alloc(fileLimit + 1)
    const read = await handle.read(bytes, 0, bytes.length, 0)
    if (read.bytesRead > fileLimit) invalid('Shared file is too large')
    signal?.throwIfAborted()
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, read.bytesRead))
  } finally { await handle.close() }
}

/** Write a unique artifact and return its stable relative name. */
export async function writeArtifact(directory: string, name: string, content: string, signal: AbortSignal): Promise<string> {
  const filename = randomUUID() + '-' + fileName(name).slice(0, 60)
  if (Buffer.byteLength(content) > fileLimit) invalid('Shared file is too large')
  signal.throwIfAborted()
  const handle = await open(join(directory, filename), 'wx')
  try { await handle.writeFile(content, { signal }); await handle.sync() }
  finally { await handle.close() }
  return filename
}
