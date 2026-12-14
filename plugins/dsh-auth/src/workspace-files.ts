import { createReadStream, createWriteStream } from 'node:fs'
import { lstat, mkdir, readdir, realpath, rm } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join, relative, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'

const maxUploadBytes = 25 * 1024 * 1024

/** Parse Windows-safe file names before consulting the filesystem. */
export function parts(input: string): string[] | undefined {
  if (!input) return []
  const names = input.split('/')
  for (const name of names) {
    if (!name || name === '.' || name === '..' || /[\\:\x00-\x1f<>"|?*]/.test(name) || /[ .]$/.test(name)) return undefined
    const base = name.split('.')[0].toUpperCase()
    if (/^(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[0-9¹²³]|LPT[0-9¹²³])$/.test(base)) return undefined
  }
  return names
}

function below(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !rel.includes(':'))
}

async function existing(root: string, names: string[]): Promise<string> {
  let path = root
  for (const name of ['', ...names]) {
    path = join(path, name)
    const stat = await lstat(path)
    if (stat.isSymbolicLink() || stat.isFile() && stat.nlink !== 1) throw new Error('Workspace links are unavailable')
    const canonical = await realpath(path)
    if (!below(root, canonical) || relative(path, canonical) !== '') throw new Error('Workspace path leaves its root')
  }
  return path
}

/** File operations available to an authenticated worker Peer. */
export async function workspaceFiles(root: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const names = parts(url.searchParams.get('path') ?? '')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  if (!names) { res.writeHead(400).end(); return }
  try {
    if (req.method === 'GET') {
      const target = await existing(root, names)
      const stat = await lstat(target)
      if (stat.isDirectory()) {
        const entries = (await readdir(target, { withFileTypes: true }))
          .filter(entry => (entry.isDirectory() || entry.isFile()) && parts(entry.name) !== undefined)
          .map(entry => ({ name: entry.name, kind: entry.isDirectory() ? 'directory' : 'file' }))
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ entries }))
      } else if (stat.isFile()) {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': stat.size,
          'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(names.at(-1) ?? 'download').replace(/['()]/g, value => '%' + value.charCodeAt(0).toString(16)) })
        await pipeline(createReadStream(target), res)
      } else res.writeHead(404).end()
      return
    }
    const name = names.pop()
    if (!name || !['POST', 'PUT'].includes(req.method ?? '')) { res.writeHead(405).end(); return }
    const target = join(await existing(root, names), name)
    if (req.method === 'POST') await mkdir(target)
    else {
      const declared = Number(req.headers['content-length'])
      if (!Number.isSafeInteger(declared) || declared < 0 || declared > maxUploadBytes) { res.writeHead(413).end(); return }
      const stream = createWriteStream(target, { flags: 'wx' })
      let opened = false
      stream.once('open', () => { opened = true })
      try {
        await pipeline(req, stream)
      } catch (error) {
        if (opened) await rm(target, { force: true })
        throw error
      }
    }
    res.writeHead(201).end()
  } catch (error) {
    if (res.headersSent) { res.destroy(); return }
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    res.writeHead(code === 'ENOENT' ? 404 : code === 'EEXIST' ? 409 : 403).end()
  }
}
