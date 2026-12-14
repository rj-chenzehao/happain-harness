/** Browser-safe workflow definitions, persisted run records, and HTTP data. @module */
import { z } from 'zod'

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
export const json: z.ZodType<Json> = z.lazy(() => z.union([z.null(), z.boolean(), z.number(), z.string(), z.array(json), z.record(z.string(), json)]))
export const values = z.record(z.string(), json)
export type Values = z.infer<typeof values>
const key = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/).refine(value => !['__proto__', 'prototype', 'constructor'].includes(value))
const label = z.string().trim().min(1).max(120)
export const binding = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('literal'), value: json }),
  z.object({ kind: z.literal('ref'), source: z.enum(['input', 'node', 'item', 'index', 'result']), node: key.optional(), path: z.array(key).max(20) }),
])
export type Binding = z.infer<typeof binding>
export const bindings = z.record(key, binding)
const operators = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'exists'] as const
export const condition = z.object({ left: binding, op: z.enum(operators), right: binding.optional() })
export type Condition = z.infer<typeof condition>
export const agentConfig = z.object({ preset: label, provider: label, model: label, prompt: z.string().trim().min(1).max(32000) })
export type AgentConfig = z.infer<typeof agentConfig>
const inlineDraft = z.object({ preset: z.string().max(120), provider: z.string().max(120), model: z.string().max(120), prompt: z.string().max(32000) })
export const agentDraft = agentConfig.extend({ name: label })
export const agentRow = agentDraft.extend({ id: key, owner: z.string(), revision: z.number().int(), archived: z.boolean() })
export type AgentRow = z.infer<typeof agentRow>
export const field = z.object({ name: key, type: z.enum(['string', 'number', 'boolean', 'object', 'array']), required: z.boolean() })
export type Field = z.infer<typeof field>
const fields = z.array(field).max(40)
const common = z.object({ id: key, name: label, x: z.number(), y: z.number() })
const end = common.extend({ kind: z.literal('end'), output: bindings })
const start = common.extend({ kind: z.literal('start'), fields })
const tool = common.extend({ kind: z.literal('tool'), tool: z.string().regex(/^[a-zA-Z0-9_.-]{0,120}$/), args: bindings })
const agent = common.extend({ kind: z.literal('agent'), agent: z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('inline'), config: inlineDraft }), z.object({ kind: z.literal('saved'), id: key.or(z.literal('')), config: agentConfig.optional() }),
]), input: bindings, output: fields })
const branch = common.extend({ kind: z.literal('branch'), rules: z.array(condition.extend({ edge: key.or(z.literal('')) })).max(40), fallback: key.or(z.literal('')) })
const join = common.extend({ kind: z.literal('join') })
const wait = common.extend({ kind: z.literal('wait'), message: z.string().trim().min(1).max(3000), input: bindings })
const edge = z.object({ id: key, from: key, to: key })
const bodyNode = z.discriminatedUnion('kind', [start, end, tool, agent, branch, join, wait])
const body = z.object({ nodes: z.array(bodyNode).max(100), edges: z.array(edge).max(300) })
const each = common.extend({ kind: z.literal('each'), array: binding, limit: z.number().int().min(1).max(100), body })
const repeat = common.extend({ kind: z.literal('repeat'), until: condition, limit: z.number().int().min(1).max(100), body })
export const graph = z.object({ nodes: z.array(z.discriminatedUnion('kind', [start, end, tool, agent, branch, join, wait, each, repeat])).max(100), edges: z.array(edge).max(300) })
export type Graph = z.infer<typeof graph>
export type GraphNode = Graph['nodes'][number]
export const draft = z.object({ name: label, description: z.string().max(2000), graph })
export type Draft = z.infer<typeof draft>
export interface Workflow extends Draft { id: string; revision: number; owner: string; editor: string; archived: boolean; published: string | null; latest?: RunSummary | undefined }
export interface Version extends Draft { id: string; workflowId: string; revision: number; publishedAt: number }
export type StepStatus = 'running' | 'waiting' | 'succeeded' | 'skipped' | 'failed' | 'rejected' | 'cancelled' | 'interrupted'
export type RunStatus = 'queued' | 'running' | 'waiting' | 'succeeded' | 'failed' | 'rejected' | 'cancelled' | 'interrupted'
export interface Step { key: string; node: string; status: StepStatus; started: number; ended?: number; input?: Json | undefined; output?: Json | undefined; edges?: string[]; error?: string | undefined; decision?: { user: string; approved: boolean; time: number } }
export interface RunSummary { id: string; workflowId: string; versionId: string; name: string; owner: string; status: RunStatus; created: number; ended?: number | undefined }
export interface Run extends RunSummary { version: Version; input: Values; output?: Json; stop?: 'failed' | 'rejected' | 'cancelled' | 'interrupted'; seq: number; steps: Record<string, Step>; fingerprint: string }
export interface RunEvent { seq: number; time: number; status: RunStatus | StepStatus; step?: string | undefined }
export interface Issue { message: string; node?: string | undefined; edge?: string | undefined; parent?: string | undefined }
export interface ToolInfo { id: string; description: string; parameters: Values }
export interface Catalog { tools: ToolInfo[]; presets: string[]; models: { provider: string; model: string }[] }

export const executeRequest = z.object({
  call: z.string().uuid(), run: z.string().uuid(),
  task: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('tool'), tool: z.string(), args: values }),
    z.object({ kind: z.literal('agent'), config: agentConfig, prompt: z.string(), output: fields }),
  ]),
})
export type ExecuteRequest = z.infer<typeof executeRequest>

/** Create the initial canvas and entry/exit nodes. */
export function newGraph(): z.infer<typeof body> {
  return { nodes: [
    { id: 'start', kind: 'start', name: 'Start', x: 20, y: 110, fields: [] },
    { id: 'end', kind: 'end', name: 'End', x: 520, y: 110, output: {} },
  ], edges: [{ id: 'start-end', from: 'start', to: 'end' }] }
}
