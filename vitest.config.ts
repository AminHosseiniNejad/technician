import { defineConfig } from 'vitest/config';

/**
 * Test files that start the OPC UA simulator (and usually a gateway and an embedded Postgres). Each one
 * depends on live timing, so they run one file at a time after the rest: run in parallel with each other
 * they compete for the CPU and the end-to-end waits become flaky.
 */
const ONLINE = [
  'apps/gateway/test/**/*.test.ts',
  'apps/plcsim/test/**/*.test.ts',
  'apps/api/test/r3.test.ts',
  'apps/api/test/sync.test.ts',
  'apps/api/test/hmi.test.ts',
];

const shared = {
  testTimeout: 30000,
  // Embedded Postgres start-up and the OPC UA simulator are slow on a loaded machine.
  hookTimeout: 60000,
};

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          ...shared,
          name: 'offline',
          include: ['packages/*/test/**/*.test.ts', 'apps/api/test/**/*.test.ts', 'tools/*/test/**/*.test.ts'],
          exclude: ['**/node_modules/**', ...ONLINE],
          sequence: { groupOrder: 0 },
        },
      },
      {
        test: {
          ...shared,
          name: 'online',
          include: ONLINE,
          fileParallelism: false,
          sequence: { groupOrder: 1 },
        },
      },
    ],
  },
});
