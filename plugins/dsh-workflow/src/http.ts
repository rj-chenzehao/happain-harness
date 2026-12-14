/** Bounded JSON transport shared by the gateway and the authenticated Worker. @module */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { WorkflowError, invalid } from './errors.ts'

export const api = '/api/workflows/v1'
export const internal = '/_happain/workflow-worker'

/** Limit JSON depth and request size before schema validation. */
export async function readJson(req: IncomingMessage, limit = 1024 * 1024): Promise<unknown> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    if (!Buffer.isBuffer(chunk)) invalid('Invalid request encoding')
    size += chunk.length
    if (size > limit) throw new WorkflowError(413, 'WORKFLOW_BODY_TOO_LARGE', 'Request exceeds the size limit')
    chunks.push(chunk)
  }
  let value: unknown
  try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')) }
  catch (error) { throw new WorkflowError(400, 'WORKFLOW_INVALID_JSON', 'Invalid JSON request', { cause: error }) }
  const pending: [unknown, number][] = [[value, 0]]
  while (pending.length) {
    const [item, depth] = pending.pop()!
    if (depth > 48) invalid('JSON nesting exceeds the limit')
    if (item !== null && typeof item === 'object') for (const child of Object.values(item)) pending.push([child, depth + 1])
  }
  return value
}

/** Send a non-cacheable JSON response. */
export function respond(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
  res.end(JSON.stringify(data))
}

/** Report safe domain errors and retain diagnostics for unexpected failures. */
export function failure(res: ServerResponse, error: unknown, warn: (error: unknown) => void): void {
  if (res.destroyed) return
  if (res.headersSent) { res.destroy(); return }
  if (error instanceof WorkflowError) { respond(res, error.status, { code: error.code, message: error.message }); return }
  warn(error)
  respond(res, 503, { code: 'WORKFLOW_UNAVAILABLE', message: 'Workflow service is temporarily unavailable' })
}
