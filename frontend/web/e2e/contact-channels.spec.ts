/**
 * contact-channels.spec.ts — #648 «Связаться»: the contact block in the
 * hamburger menu (US-2, US-4).
 *
 * A public static page (`/about`) — anonymous, no backend data. The
 * header's «Menu» button opens the overlay; the block sits under the two
 * menu items.
 */

import { test, expect, type Page } from 'playwright/test';

/** Anonymous flow: opt out of the project-level storageState (globalSetup). */
test.use({ storageState: { cookies: [], origins: [] } });

/** Mirrors app/lib/contacts.ts — the exact values, pinned independently
 *  (the e2e tree has no `@/` alias). */
const CHANNELS: ReadonlyArray<readonly [caption: string, href: string]> = [
  ['Max', 'https://max.ru/u/f9LHodD0cOJ1ba2LoN-nJvqyfZH0JkrJTeTeDgLhrGEwNb5Au9RpikY_pQ4'],
  ['Telegram', 'https://t.me/colourmountains'],
  ['Телефон', 'tel:+79996300900'],
  ['Почта', 'mailto:info@colourmountains.ru'],
];
const NEW_TAB = ['Max', 'Telegram'];

async function openContacts(page: Page) {
  await page.goto('/about');
  // exact: the close button is «Close menu» — a substring match hits it too.
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  const overlay = page.getByTestId('menu-overlay');
  await expect(overlay).toBeVisible();
  const block = overlay.getByTestId('menu-contact-channels');
  await expect(block).toBeVisible();
  return { overlay, block };
}

test('US-2: the open menu shows «Всегда на связи:» with the four channel links', async ({
  page,
}) => {
  const { block } = await openContacts(page);
  await expect(block.getByRole('group', { name: 'Всегда на связи:' })).toBeVisible();
  await expect(block.locator('a')).toHaveCount(4);
  for (const [caption, href] of CHANNELS) {
    const link = block.getByRole('link', { name: new RegExp(`^${caption}`) });
    await expect(link).toHaveAttribute('href', href);
    // The whole link is the touch target — at least 44×44 px.
    const box = await link.boundingBox();
    expect(box).not.toBeNull();
    // Chromium can report 43.99994 px for a CSS 44 px target.
    expect(box!.width).toBeGreaterThanOrEqual(43.99);
    expect(box!.height).toBeGreaterThanOrEqual(43.99);
  }
  for (const caption of NEW_TAB) {
    const link = block.getByRole('link', { name: new RegExp(`^${caption}`) });
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  }
  for (const caption of ['Телефон', 'Почта']) {
    await expect(
      block.getByRole('link', { name: new RegExp(`^${caption}`) }),
    ).not.toHaveAttribute('target', /.*/);
  }
});

test('US-4: Tab walks from the last menu item into the four icons, focus visible', async ({
  page,
}) => {
  const { overlay } = await openContacts(page);
  await overlay.getByRole('link', { name: 'Личный кабинет' }).focus();
  for (const [caption] of CHANNELS) {
    await page.keyboard.press('Tab');
    const link = overlay.getByRole('link', { name: new RegExp(`^${caption}`) });
    await expect(link).toBeFocused();
    const outline = await link.evaluate((el) => getComputedStyle(el).outlineStyle);
    expect(outline).not.toBe('none');
  }
});

test('the Max mark is served as a vector file and renders', async ({ page }) => {
  const { block } = await openContacts(page);
  const mark = block.locator('img[src="/images/contact-max.svg"]');
  await expect(mark).toBeVisible();
  expect(await mark.evaluate((img: HTMLImageElement) => img.naturalWidth > 0)).toBe(true);
  const response = await page.request.get('/images/contact-max.svg');
  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toContain('image/svg+xml');
});

test('the menu trigger over the hero photo sits on a light plate: ≥ 44×44, stripes contrast ≥ 3:1', async ({
  page,
}) => {
  await page.goto('/');
  const trigger = page.getByRole('button', { name: 'Menu', exact: true });
  await expect(trigger).toBeVisible();
  // The whole button is the touch target — at least 44×44 px. The box read is
  // retried: right after the load event a hydration commit can transiently
  // leave the resolved node without a layout box — a null is a measurement
  // artifact of Locator.boundingBox() (a single non-retried read), not an
  // invisible button.
  await expect(async () => {
    const box = await trigger.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThanOrEqual(44);
    expect(box!.height).toBeGreaterThanOrEqual(44);
  }).toPass();

  const colors = await trigger.evaluate((el) => {
    // Relative luminance of an sRGB color (WCAG 2.x); transparent → null.
    const luminance = (css: string) => {
      const [r = 0, g = 0, b = 0, a = 1] = css.match(/[\d.]+/g)!.map(Number);
      if (a === 0) return null;
      const channel = (c: number) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const style = getComputedStyle(el);
    return { plate: luminance(style.backgroundColor), stripes: luminance(style.color) };
  });
  // An opaque plate — and the stripes stand out from it (WCAG 1.4.11).
  expect(colors.plate).not.toBeNull();
  const [light, dark] = [colors.plate!, colors.stripes!].sort((x, y) => y - x);
  expect((light + 0.05) / (dark + 0.05)).toBeGreaterThanOrEqual(3);
});
