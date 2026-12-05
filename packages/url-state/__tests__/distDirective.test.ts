// @vitest-environment node
// (esbuild/tsup cannot run under jsdom — TextEncoder invariant breaks)
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build, type UserConfig } from 'tsup';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import tsupConfig from '../tsup.config';

/**
 * dist directive contract (the @memo/phone model, GH #649).
 *
 * `useTableUrlState` is a 'use client' module: React Server Components
 * require the directive as the very FIRST statement of a client module,
 * and bundling cannot guarantee that (interop helpers / "use strict"
 * prologue may precede the source directive, or esbuild may re-quote it).
 * The production tsup config carries the banner as the deterministic
 * guarantee in dist mode. This test builds the package with that exact
 * config into a temp dir and asserts the contract on the real artifacts —
 * it never depends on a stale `dist/`.
 */
const USE_CLIENT = "'use client';";

let outDir = '';

beforeAll(async () => {
  outDir = await mkdtemp(path.join(tmpdir(), 'memo-url-state-dist-'));
  const configs: UserConfig[] = Array.isArray(tsupConfig)
    ? tsupConfig
    : [tsupConfig];
  for (const cfg of configs) {
    // config: false — build() must use THIS element verbatim; without it
    // tsup re-loads tsup.config.ts and merges the passed options into it.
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

describe('dist directive contract', () => {
  it('ESM build index.mjs starts with the use client directive', async () => {
    const content = await readFile(path.join(outDir, 'index.mjs'), 'utf8');
    expect(firstNonEmptyLine(content)).toBe(USE_CLIENT);
  });

  it('CJS build index.js starts with the use client directive', async () => {
    const content = await readFile(path.join(outDir, 'index.js'), 'utf8');
    expect(firstNonEmptyLine(content)).toBe(USE_CLIENT);
  });
});
