import { clientBundle } from '../../packages/client/tsdown.client.ts'

export default clientBundle(import.meta.dirname, ['src/index.ts', 'src/worker.ts', 'src/gateway.ts'], {
  lib: { deps: { neverBundle: [/^@deepseek-ai\//, /^ajv$/, /^zod$/] } },
})
