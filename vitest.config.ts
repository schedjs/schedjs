import { defineConfig } from 'vitest/config';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  plugins: [vue()],
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.{ts,tsx}', 'scripts/*.test.mjs'],
    // Timing-sensitive happy-dom UI tests (5s budgets) starve when 12+ workers run at once.
    maxWorkers: 2,
    testTimeout: 15000,
  },
});
