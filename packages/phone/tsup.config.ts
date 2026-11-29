import { defineConfig } from 'tsup';

/**
 * Two public entries:
 *  - `index`      — core phone logic (countries/format/canonicalization), no react;
 *  - `components` — react components (jsx); react stays externalized
 *    (peerDependency — tsup keeps it external automatically, listed
 *    explicitly for clarity).
 */
export default defineConfig({
  entry: {
    index: 'src/index.ts',
    components: 'src/components.ts',
  },
  format: ['cjs', 'esm'],
  dts: true,
  sourcemap: true,
  clean: true,
  external: ['react', 'react-dom', 'react/jsx-runtime'],
});
