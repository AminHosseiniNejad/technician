import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/api/test/**/*.test.ts', 'apps/gateway/test/**/*.test.ts', 'apps/plcsim/test/**/*.test.ts'],
    testTimeout: 30000,
    // Embedded Postgres start-up and the OPC UA simulator are slow when every suite runs in parallel.
    hookTimeout: 60000,
  },
});
