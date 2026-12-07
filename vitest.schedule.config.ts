import { defineConfig } from 'vitest/config';

/** Node-based tests for the pure TypeScript scheduler and Python golden comparisons. */
export default defineConfig({
  test: {
    include: ['test/schedule/**/*.test.ts'],
  },
});
