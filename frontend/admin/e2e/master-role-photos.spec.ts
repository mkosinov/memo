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
    // The photos UI never mounts; the guard replaces the WHOLE shell (the
    // sidebar is not rendered either — the page snapshot is the alert alone).
    await expect(page.getByText(/Управление фото|Загрузить фото/)).toHaveCount(0);
    await expect(page.locator('[data-testid="menubar"]')).toHaveCount(0);
  });
});
