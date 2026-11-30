import { defineConfig } from 'tsup';

/**
 * Two public entries, built as two tsup configs:
 *  - `index`      — core phone logic (countries/format/canonicalization), no react;
 *    no directive — server-safe.
 *  - `components` — react components (jsx); react stays externalized
 *    (peerDependency — tsup keeps it external automatically, listed
 *    explicitly for clarity). Carries a `'use client'` banner: React Server
 *    Components require the directive as the very FIRST statement of a
 *    client module, and bundling cannot guarantee that (interop helpers /
 *    "use strict" prologue may precede the source directive, or esbuild may
 *    re-quote it). The banner is the deterministic guarantee in dist mode.
 *
 * `__tests__/distDirective.test.ts` asserts this contract by building with
 * these exact configs into a temp dir — keep them in sync via this file only.
 *
 * clean is DISABLED in both configs: tsup runs array configs in parallel
 * (Promise.all) into the same outDir, so a config-level clean races the
 * other config's writes. The `build` script wipes `dist/` once up front
 * instead (deterministic; the two configs write disjoint files).
 */
export default defineConfig([
  {
    entry: { index: 'src/index.ts' },
    format: ['cjs', 'esm'],
    dts: true,
    sourcemap: true,
    clean: false,
    external: ['react', 'react-dom', 'react/jsx-runtime'],
  },
  {
    entry: { components: 'src/components.ts' },
    format: ['cjs', 'esm'],
    dts: true,
    sourcemap: true,
    clean: false,
    banner: { js: "'use client';" },
    external: ['react', 'react-dom', 'react/jsx-runtime'],
  },
]);
