/**
 * master-role-photos.spec.ts — GH #809 (rewritten from the GH #263 S5 shape).
 *
 * The «Фото» screen is NOT on the master whitelist anymore (owner decision
 * 18.12: the master menu carries exactly two items) — a master deep-linking
 * /photos gets the «Нет доступа» screen, the URL stays, and the photos UI
 * never mounts. The master's photo RIGHTS are untouched (the old admin
 * addresses still accept the master's scoped photo reads/writes — pinned
 * by backend scope tests); only the INTERFACE leaves.
 */
import { test, expect } from './fixtures/test';
import { useMasterSession } from './fixtures/master-session';

test.describe('GH #809 — «Фото» leaves the master interface', () => {
  useMasterSession();

  test('/photos answers «Нет доступа к разделу»', async ({ page }) => {
    await page.goto('/photos');
    const noAccess = page.locator('[data-testid="no-access"]');
    await expect(noAccess).toBeVisible({ timeout: 30_000 });
    await expect(noAccess).toContainText('Нет доступа к разделу');
    // No redirect — the URL stays on the deep link.
    expect(new URL(page.url()).pathname).toBe('/photos');
    // The photos UI never mounts.
    await expect(page.locator('[data-testid="menubar"]')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/Управление фото|Загрузить фото/)).toHaveCount(0);
    // No menu entry leads there either.
    const menubar = page.locator('[data-testid="menubar"]');
    await expect(menubar.locator('a[aria-label="Фото"]')).toHaveCount(0);
  });
});
