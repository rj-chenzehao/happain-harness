/** Transport for the same-origin workflow API. @module */
import type { Issue } from '../model.ts'

export const base = '/api/workflows/v1'
export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly issues: Issue[] = []) { super(message) }
}

/** Send a workflow request and preserve the node issues reported by publication. */
export async function request<T>(path: string, method = 'GET', value?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(base + path, { method, headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, ...(value !== undefined && { body: JSON.stringify(value) }), ...(signal && { signal }) })
  const data = response.headers.get('content-type')?.includes('application/json') ? await response.json() : undefined
  if (!response.ok) throw new ApiError(data?.message ?? 'Workflow service unavailable (' + response.status + ')', response.status, data?.issues)
  return data as T
}
