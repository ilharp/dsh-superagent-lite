import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const PRIMITIVES_STUB = fileURLToPath(new URL('./tests/primitives-stub.tsx', import.meta.url))

export default defineConfig({
  test: {
    include: ['tests/**/*.spec.ts', 'tests/**/*.spec.tsx'],
    environment: 'node',
  },
  resolve: {
    alias: [
      {
        find: /^@deepseek-ai\/dsh-client-ui-primitives\/client$/,
        replacement: PRIMITIVES_STUB,
      },
    ],
  },
})
