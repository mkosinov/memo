/**
 * master-view-offline.spec.ts — GH #809, spec scenario 5 (offline layer 1).
 *
 * «При потере сети ВНУТРИ живой сессии расписание показывает последние
 * сохранённые данные с плашкой „Данные от <дата, время>“; после выхода
 * мастера кэш недоступен следующему пользователю. Перезагрузка страницы
 * без сети — вне этой задачи» (оболочка без service worker не грузится).
 *
 * Precedent: server-push-offline.spec.ts — the outage vehicle is
 * context-level setOffline (route.abort does not affect an established
 * SSE socket either way; REST requests fail with TypeError offline).
 *
 * Steps: load the schedule ONLINE (the persister writes the list entries
 * into localStorage) → go offline → SPA-navigate away and BACK (the
 * remount refetch fails offline; the in-memory/restored cache serves the
 * screen) → the banner shows «Нет сети» + «Данные от …» while the cards
 * stay visible. Logout clears the persisted entries (the next user of the
 * device reads nothing).
 *
 * SERIAL: the offline churn disturbs concurrently running siblings (the
 * server-push precedent) — the file runs serially.
 */
import { SEED_WEEK_MONDAY } from './fixtures/seed-week';
import { test, expect } from './fixtures/test';
import { useMasterSession } from './fixtures/master-session';
import { waitForScheduleReady } from './fixtures/helpers';

test.describe.configure({ mode: 'serial' });

test.describe('GH #809 scenario 5 — master offline layer 1', () => {
  useMasterSession();

  test('live session loses the network → cached schedule + «Данные от …» banner', async ({
    page,
    context,
  }) => {
    // ONLINE: load the schedule; the master's list query succeeds → the
    // offline persister writes its entry into localStorage (account-prefixed).
    await waitForScheduleReady(page, SEED_WEEK_MONDAY);
    await expect
      .poll(() =>
        page.evaluate(() =>
          Object.keys(window.localStorage).filter((k) =>
            k.startsWith('memo-master-offline:'),
          ).length,
        ),
      )
      .toBeGreaterThan(0);

    // OFFLINE (mid-session): REST requests fail; the SSE socket survives
    // (the server-push probe) but nothing masks that — the banner owns it.
    await context.setOffline(true);

    // SPA navigation AWAY and BACK — the remount refetch fails offline and
    // the cache serves the screen (in-memory + the restored entries).
    await page.locator('a[aria-label="Мои записи"]').click();
    await expect(page.locator('h1')).toHaveText('Мои записи', { timeout: 15_000 });
    await page.locator('a[aria-label="Расписание"]').click();

    // The banner: the offline marker + the freshness mark (date AND time).
    const banner = page.locator('[data-testid="offline-banner"]');
    await expect(banner).toBeVisible({ timeout: 30_000 });
    await expect(banner).toContainText('Нет сети');
    await expect(banner).toContainText('Данные от');
    await expect(banner).toContainText(/\d{2}\.\d{2}\.\d{4}/);
    // The cached cards are still on the screen (no empty state).
    await expect(page.locator('[data-testid^="activity-"]').first()).toBeVisible();

    // The persisted entries survive the outage (they ARE the source).
    const entries = await page.evaluate(() =>
      Object.keys(window.localStorage).filter((k) =>
        k.startsWith('memo-master-offline:'),
      ),
    );
    expect(entries.length).toBeGreaterThan(0);
  });

  test('logout clears the persisted cache — the next user reads nothing', async ({
    page,
  }) => {
    // A logged-in master session with cached entries…
    await waitForScheduleReady(page, SEED_WEEK_MONDAY);
    await expect
      .poll(() =>
        page.evaluate(() =>
          Object.keys(window.localStorage).filter((k) =>
            k.startsWith('memo-master-offline:'),
          ).length,
        ),
      )
      .toBeGreaterThan(0);

    // …then the master exits (UserMenu → «Выйти»).
    await page.locator('[data-testid="user-avatar"]').first().click();
    await page.getByRole('menuitem', { name: 'Выйти' }).click();
    await expect(page).toHaveURL(/\/login/, { timeout: 30_000 });

    // The persisted entries are gone — nothing leaks to the next user.
    await expect
      .poll(() =>
        page.evaluate(() =>
          Object.keys(window.localStorage).filter((k) =>
            k.startsWith('memo-master-offline:'),
          ).length,
        ),
      )
      .toBe(0);
  });
});
