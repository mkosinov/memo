import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./vitest.setup.ts'],
    include: ['__tests__/**/*.test.{ts,tsx}'],
    // 'forks' pool — sandbox compatibility (same as both apps).
    pool: 'forks',
  },
  oxc: {
    jsx: {
      runtime: 'automatic',
    },
  },
});
