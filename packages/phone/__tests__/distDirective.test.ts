// @vitest-environment node
// (esbuild/tsup cannot run under jsdom — TextEncoder invariant breaks)
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build, type UserConfig } from 'tsup';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import tsupConfig from '../tsup.config';

/**
 * GH #649: dist directive contract.
 *
 * React Server Components require `'use client'` as the very first
 * statement of a client module. In source the directive lives in
 * `src/components.ts` (and each component file), but bundling can drop or
 * bury it (interop helpers, `"use strict"` prologue), so the component
 * entry must carry a build banner. This test builds BOTH entries with the
 * PRODUCTION tsup config into a temp dir and asserts the directive
 * contract on the real artifacts — it never depends on a stale `dist/`.
 */
const USE_CLIENT = "'use client';";

let outDir = '';

beforeAll(async () => {
  outDir = await mkdtemp(path.join(tmpdir(), 'memo-phone-dist-'));
  const configs: UserConfig[] = Array.isArray(tsupConfig)
    ? tsupConfig
    : [tsupConfig];
  for (const cfg of configs) {
    // config: false — build() must use THIS element verbatim; without it
    // tsup re-loads tsup.config.ts and merges every array element into the
    // passed options (banner would bleed into the core entry build).
    await build({
      ...cfg,
      outDir,
      dts: false,
      sourcemap: false,
      silent: true,
      config: false,
    });
  }
}, 60_000);

afterAll(async () => {
  if (outDir) await rm(outDir, { recursive: true, force: true });
});

function firstNonEmptyLine(content: string): string {
  const line = content.split('\n').find((l) => l.trim() !== '') ?? '';
  return line.trim();
}

describe('dist directive contract (GH #649)', () => {
  it('component ESM bundle starts with the use client directive', async () => {
    const content = await readFile(path.join(outDir, 'components.mjs'), 'utf8');
    expect(firstNonEmptyLine(content)).toBe(USE_CLIENT);
  });

  it('component CJS bundle starts with the use client directive', async () => {
    const content = await readFile(path.join(outDir, 'components.js'), 'utf8');
    expect(firstNonEmptyLine(content)).toBe(USE_CLIENT);
  });

  it('core ESM bundle contains no use client directive', async () => {
    const content = await readFile(path.join(outDir, 'index.mjs'), 'utf8');
    expect(content).not.toContain("'use client'");
  });

  it('core CJS bundle contains no use client directive', async () => {
    const content = await readFile(path.join(outDir, 'index.js'), 'utf8');
    expect(content).not.toContain("'use client'");
  });
});
