import { defineConfig } from 'tsup';

// Single entry — the useTableUrlState hook, a 'use client' module. The banner
// keeps the directive the FIRST statement of both dist bundles (the
// @memo/phone components contract; __tests__/distDirective.test.ts asserts it).
export default defineConfig({
  entry: { index: 'src/index.ts' },
  format: ['cjs', 'esm'],
  dts: true,
  sourcemap: true,
  clean: true,
  banner: { js: "'use client';" },
  external: ['react', 'react-dom', 'react/jsx-runtime', 'next', 'next/navigation'],
});
