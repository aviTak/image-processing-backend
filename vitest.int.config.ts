import { defineConfig } from 'vitest/config';

// Integration tests hit the real dev Postgres + Bucket. Stop any locally running API first
// (its workers would otherwise pick up the jobs these tests create).
export default defineConfig({
  test: {
    include: ['tests/integration/**/*.int.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
