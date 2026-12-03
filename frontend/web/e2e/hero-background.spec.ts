/**
 * hero-background.spec.ts — #685: the first-page hero background comes
 * from the media-volume zone (/images/public/wallpaper/main.jpeg), not
 * from a repo-baked file. One URL for every environment (Gate A): in
 * dev/e2e next dev serves the public/ mirror at the same path, in prod
 * nginx aliases the volume over the same zone. The spec pins the URL
 * wiring (User Scenario 1), not the volume bytes — scenario 2 (owner
 * swaps the wallpaper without a deploy) stays a manual prod check.
 */
import { test, expect } from 'playwright/test';

/** The media-volume wallpaper URL (the repo mirror serves it in dev/e2e). */
const HERO_BG_SRC = '/images/public/wallpaper/main.jpeg';

test.describe('#685 hero background — volume wallpaper', () => {
  test('US-1: the hero background on / is the volume wallpaper — rendered and served as image/jpeg', async ({
    page,
  }) => {
    await page.goto('/');

    const heroBg = page.locator('img[data-testid="hero-bg"]');
    await expect(heroBg).toBeVisible();
    await expect(heroBg).toHaveAttribute('src', new RegExp(`${HERO_BG_SRC}$`));

    // The image really rendered (naturalWidth poll, canon #513).
    await expect
      .poll(() =>
        heroBg.evaluate((el) => (el as HTMLImageElement).naturalWidth),
      )
      .toBeGreaterThan(0);

    // The file is actually served from the volume zone: 200 + image/jpeg.
    const response = await page.request.get(HERO_BG_SRC);
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toBe('image/jpeg');
  });
});
