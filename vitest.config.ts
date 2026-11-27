import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // Integration tests (tests/integration/*.int.test.ts) hit the real dev database: `npm run test:int`.
    exclude: ['tests/integration/**', 'node_modules/**'],
    testTimeout: 30_000,
  },
});
