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

    // OFFLINE (mid-session): REST requests start failing. The refetch
    // trigger stays WITHIN the loaded page: ANY router.push offline (even a
    // same-route ?date= change) fetches an RSC payload, dies into a full
    // reload, and the shell without a service worker cannot boot — that
    // boundary is the offline-LAUNCH wave (v1.5), not this task. So the
    // screen-under-outage assertion is exactly the spec's: the LIVE session
    // keeps its data and the banner explains the source.
    await context.setOffline(true);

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
});

test.describe('GH #809 scenario 5 — the exit cleans up (throwaway session)', () => {
  // The backend logout REVOKES the presented session row (instant — the
  // auth service deletes it). The SHARED master storageState must survive
  // this file: sibling specs in the shard read the same cookie. So the
  // exit runs on a fresh UI login of the SAME demo master
  // (+79990000002/master12345, #247 §3.11) — a second login creates a new
  // session row and revokes nothing (revocation rides user deletion /
  // password setup only).
  test.use({ storageState: { cookies: [], origins: [] } });

  test('logout clears the persisted cache — the next user reads nothing', async ({
    page,
  }) => {
    // UI login as the demo master (RU remainder, GH #414 widget).
    await page.goto('/login');
    await expect(page.getByRole('button', { name: 'Войти' })).toBeVisible({
      timeout: 60_000,
    });
    // The widget is a controlled component: a fill landing before hydration
    // silently reverts — pin the FORMATTED value (template «999 123-45-67»)
    // before submitting, retrying the fill while it hasn't taken.
    await expect(async () => {
      await page.locator('#login-phone').fill('9990000002');
      await expect(page.locator('#login-phone')).toHaveValue('999 000-00-02');
    }).toPass({ timeout: 15_000 });
    await page.locator('#login-password').fill('master12345');
    await page.getByRole('button', { name: 'Войти' }).click();

    // The session cookie arrives with the login response — WAIT for the
    // post-login navigation before driving the schedule (auth-roles
    // pattern): an immediate goto would abort the in-flight login POST and
    // the next load would see a guest.
    await expect(page).toHaveURL(/\/(schedule)?$/, { timeout: 30_000 });
    await expect(page.locator('[data-testid="menubar"]')).toBeVisible({
      timeout: 30_000,
    });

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
