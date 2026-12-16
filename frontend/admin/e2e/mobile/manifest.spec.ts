import { expect, test } from '@playwright/test';

/**
 * #808 scenario 5 (machine part): the admin PWA is installable — the
 * manifest, the apple links and the icons are all served correctly.
 *
 * Dev stack (this project): NO base-path prefix — every URL field resolves
 * at the origin root. The base-path interpolation itself is covered by the
 * vitest unit of app/lib/manifest.ts and by the prod-smoke check.
 *
 * Sources under test:
 *   - app/manifest.webmanifest/route.ts → app/lib/manifest.ts (content)
 *   - app/layout.tsx metadata (explicit manifest link + appleWebApp) and
 *     the file-convention icon links (app/icon.png, app/apple-icon.png)
 *   - public/icons/icon-maskable.png (plain asset)
 *
 * The manifest link renders with crossorigin="use-credentials" — asserted
 * via the `link[rel="manifest"]` locator + href, never by markup matching.
 * File-convention icon links carry a cache-hash query (/apple-icon.png?<h>),
 * so their hrefs are matched by path.
 */

interface ManifestIcon {
  src: string;
  sizes?: string;
  type?: string;
  purpose?: string;
}

interface AppManifest {
  name: string;
  short_name: string;
  display: string;
  start_url: string;
  scope: string;
  icons: ManifestIcon[];
}

test.describe('#808 PWA manifest (scenario 5, machine part)', () => {
  test('serves the web app manifest with standalone fields (dev, no base-path prefix)', async ({ request }) => {
    const response = await request.get('/manifest.webmanifest');
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toContain('application/manifest+json');

    const manifest: AppManifest = await response.json();
    expect(manifest.name.length).toBeGreaterThan(0);
    expect(manifest.short_name.length).toBeGreaterThan(0);
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('/');
    expect(manifest.scope).toBe('/');
    expect(manifest.icons.length).toBeGreaterThan(0);
    expect(
      manifest.icons.some((icon) => icon.purpose === 'maskable'),
      'manifest declares a purpose: maskable icon',
    ).toBe(true);
  });

  test('page head carries the manifest link, apple-touch-icon link and appleWebApp metas', async ({ page }) => {
    await page.goto('/');

    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest');

    const appleTouchHref = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href');
    expect(appleTouchHref).toContain('/apple-icon.png');

    await expect(page.locator('meta[name="apple-mobile-web-app-capable"]')).toHaveAttribute('content', 'yes');
    await expect(page.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute('content', 'Memo');
    await expect(page.locator('meta[name="apple-mobile-web-app-status-bar-style"]')).toHaveAttribute(
      'content',
      'black-translucent',
    );
  });

  test('every manifest icon URL answers 200 with an image/png content type', async ({ request }) => {
    const response = await request.get('/manifest.webmanifest');
    expect(response.ok()).toBe(true);
    const manifest: AppManifest = await response.json();
    expect(manifest.icons.length).toBeGreaterThan(0);

    for (const icon of manifest.icons) {
      const iconResponse = await request.get(icon.src);
      expect(iconResponse.status(), `icon ${icon.src}`).toBe(200);
      expect(iconResponse.headers()['content-type'], `icon ${icon.src}`).toContain('image/png');
    }
  });
});
