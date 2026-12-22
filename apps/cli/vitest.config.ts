import os from 'node:os'
import { defineConfig } from 'vitest/config'

// Many of these tests start the real CLI under a time limit. On a computer already
// busy with other work, a worker per core only makes each start slower.
const busy = os.loadavg()[0]! > os.cpus().length * 2

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    setupFiles: ['./vitest.setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    pool: 'forks',
    ...(busy ? { maxWorkers: Math.max(2, Math.floor(os.cpus().length / 3)) } : {}),
  },
})
