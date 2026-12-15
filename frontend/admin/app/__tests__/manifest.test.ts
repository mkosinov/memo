import { describe, it, expect, afterEach, vi } from 'vitest';

import { buildAppManifest } from '../lib/manifest';
import { GET } from '../manifest.webmanifest/route';

// #808 PWA (scenario 5, machine part — unit layer): the manifest builder must
// interpolate NEXT_PUBLIC_BASE_PATH into EVERY URL field (start_url, scope,
// every icon src). In prod the admin is baked with NEXT_PUBLIC_BASE_PATH=/admin
// and the manifest route is evaluated statically at build — a missing prefix
// would 404 every manifest entry. In dev the env is unset: no field carries a
// prefix.
//
// Why a plain module + route handler and not the app/manifest.ts file
// convention: Next 14's mergeStaticMetadata unconditionally overwrites the
// explicit layout `metadata.manifest` with the file convention's route
// (unprefixed — vercel/next.js#56687 family), so the rendered <link> lost the
// /admin prefix in prod. The explicit metadata.manifest in layout.tsx wins
// only when no file convention exists.
describe('app/lib/manifest.ts — NEXT_PUBLIC_BASE_PATH interpolation', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('prefixes start_url, scope and every icon src with /admin when NEXT_PUBLIC_BASE_PATH=/admin', () => {
    vi.stubEnv('NEXT_PUBLIC_BASE_PATH', '/admin');
    const manifest = buildAppManifest();

    expect(manifest.start_url).toBe('/admin/');
    expect(manifest.scope).toBe('/admin/');
    for (const icon of manifest.icons ?? []) {
      expect(icon.src.startsWith('/admin/'), `icon src ${icon.src} must carry the /admin prefix`).toBe(true);
    }
  });

  it('does not prefix URL fields when NEXT_PUBLIC_BASE_PATH is unset (dev)', () => {
    vi.stubEnv('NEXT_PUBLIC_BASE_PATH', undefined);
    const manifest = buildAppManifest();

    expect(manifest.start_url).toBe('/');
    expect(manifest.scope).toBe('/');
    for (const icon of manifest.icons ?? []) {
      expect(icon.src.startsWith('/admin/'), `icon src ${icon.src} must be unprefixed in dev`).toBe(false);
    }
  });

  it('keeps brand fields constant regardless of the base path', () => {
    vi.stubEnv('NEXT_PUBLIC_BASE_PATH', '/admin');
    const manifest = buildAppManifest();

    expect(manifest.name).toBe('Memo админка');
    expect(manifest.short_name).toBe('Memo');
    expect(manifest.display).toBe('standalone');
    expect(manifest.theme_color).toBe('#004D56');
    expect(manifest.background_color).toBe('#004D56');
  });

  it('declares exactly the icon set the generator subtask committed (incl. one maskable)', () => {
    vi.stubEnv('NEXT_PUBLIC_BASE_PATH', '/admin');
    const manifest = buildAppManifest();

    expect(manifest.icons).toEqual([
      { src: '/admin/icon.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/admin/apple-icon.png', sizes: '180x180', type: 'image/png', purpose: 'any' },
      { src: '/admin/icons/icon-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ]);
  });
});

describe('app/manifest.webmanifest/route.ts — GET handler', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('answers 200 manifest+json with the builder body (prefixed)', async () => {
    vi.stubEnv('NEXT_PUBLIC_BASE_PATH', '/admin');
    const res = GET();

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/manifest+json');
    const body = await res.json(); // a Response body is single-read
    expect(body).toEqual(buildAppManifest());
    expect(body.start_url).toBe('/admin/');
  });
});
