import { defineConfig } from 'vitest/config';

// Pure unit tests for the web app (layout, helpers).
// From the repo root: npx vitest run --root apps/web   (or: npm test -w @technician/web)
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    // The mock-API tests import the whole demo (incl. the analysis packages) and use real delays.
    testTimeout: 15000,
  },
});
