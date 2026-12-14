import { defineTool } from '@deepseek-ai/dsh-tools'

export const inject = ['tools']

export function apply(ctx) {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'fixture_report',
    description: 'Echo a shared test report',
    parameters: { summary: { type: 'string', required: true } },
    output: { schema: { type: 'string' }, render: (_, result) => [{ type: 'text', text: result }] },
    execute: async ({ summary }) => summary,
  })))
}
