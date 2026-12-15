import { describe, it, expect, beforeEach, vi } from 'vitest';

// #808 PWA (scenario 5, machine part — unit layer): app/manifest.ts must
// interpolate NEXT_PUBLIC_BASE_PATH into EVERY URL field (start_url, scope,
// every icon src). In prod the admin is baked with NEXT_PUBLIC_BASE_PATH=/admin
// and the manifest is generated statically at build — a missing prefix would
// 404 every manifest entry. In dev the env is unset: no field carries a prefix.
describe('app/manifest.ts — NEXT_PUBLIC_BASE_PATH interpolation', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllEnvs();
  });

  it('prefixes start_url, scope and every icon src with /admin when NEXT_PUBLIC_BASE_PATH=/admin', async () => {
    vi.stubEnv('NEXT_PUBLIC_BASE_PATH', '/admin');
    const manifest = (await import('../manifest')).default();

    expect(manifest.start_url).toBe('/admin/');
    expect(manifest.scope).toBe('/admin/');
    for (const icon of manifest.icons ?? []) {
      expect(icon.src.startsWith('/admin/'), `icon src ${icon.src} must carry the /admin prefix`).toBe(true);
    }
  });

  it('does not prefix URL fields when NEXT_PUBLIC_BASE_PATH is unset (dev)', async () => {
    vi.stubEnv('NEXT_PUBLIC_BASE_PATH', undefined);
    const manifest = (await import('../manifest')).default();

    expect(manifest.start_url).toBe('/');
    expect(manifest.scope).toBe('/');
    for (const icon of manifest.icons ?? []) {
      expect(icon.src.startsWith('/admin/'), `icon src ${icon.src} must be unprefixed in dev`).toBe(false);
    }
  });

  it('keeps brand fields constant regardless of the base path', async () => {
    vi.stubEnv('NEXT_PUBLIC_BASE_PATH', '/admin');
    const manifest = (await import('../manifest')).default();

    expect(manifest.name).toBe('Memo админка');
    expect(manifest.short_name).toBe('Memo');
    expect(manifest.display).toBe('standalone');
    expect(manifest.theme_color).toBe('#004D56');
    expect(manifest.background_color).toBe('#004D56');
  });

  it('declares exactly the icon set agreed with the generator subtask (incl. one maskable)', async () => {
    vi.stubEnv('NEXT_PUBLIC_BASE_PATH', '/admin');
    const manifest = (await import('../manifest')).default();

    expect(manifest.icons).toEqual([
      { src: '/admin/icon.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/admin/apple-icon.png', sizes: '180x180', type: 'image/png', purpose: 'any' },
      { src: '/admin/icons/icon-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ]);
  });
});
