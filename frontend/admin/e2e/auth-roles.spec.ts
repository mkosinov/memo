/**
 * auth-roles.spec.ts — GH #247 User Scenario 2, G2-revised (spec §6);
 * forbidden-write assertion re-targeted by GH #263 T8; nav expectations
 * re-targeted by GH #809: the master menu is EXACTLY two items
 * («Расписание» + «Мои записи») — every admin-only section AND the
 * «Справочники» collapsible are gone (the detailed pins live in
 * master-role-menu.spec.ts; #809 supersedes the #263 T9 partial menu).
 *
 * The user block shows the master's name. A forbidden write surfaces as
 * the standard error toast / API 403 — the enforcing layer.
 *
 * GH #263 T1 granted the master `payments:write` (scoped to own records),
 * so the original «payment POST → 403» expectation is obsolete BY DESIGN.
 * The scenario keeps its intent (master writes are LIMITED) via D7: client
 * mutations (PATCH /clients/{id}) stay admin-only → 403 AUTH_FORBIDDEN.
 */
import { resolveBackendUrl } from './lib/backend-url';
import { test, expect } from './fixtures/test';
import { queryDBRow } from './fixtures/db-query';

const BACKEND = resolveBackendUrl();

test.describe('User Scenario 2 — master signs in (role menu)', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('master signs in: role menu, own user block, client mutation rejected', async ({ page }) => {
    await page.goto('/login');
    // GH #414: RU remainder of «+79990000002» (compact rebuilt on submit).
    await page.locator('#login-phone').fill('9990000002');
    await page.locator('#login-password').fill('master12345');
    await page.getByRole('button', { name: 'Войти' }).click();

    // Same app shell, role-filtered nav (GH #263 T9). Post-login URL: "/"
    // (soft nav, warm server) or its resolved redirect "/schedule" (cold
    // server) — GH #389; the menubar check below is the shell assertion.
    await expect(page).toHaveURL(/\/(schedule)?$/);
    const menubar = page.locator('[data-testid="menubar"]');
    await expect(menubar).toBeVisible({ timeout: 30_000 });

    // Role-filtered nav (GH #809): the master menu carries EXACTLY two
    // items — «Расписание» + «Мои записи» (role-dependent label on the
    // /records route). Клиенты/Фото/Журнал and the «Справочники»
    // collapsible are ADMIN-ONLY — absent for the master (the full
    // whitelist pins live in master-role-menu.spec.ts).
    for (const label of ['Расписание', 'Мои записи']) {
      await expect(menubar.locator(`a[aria-label="${label}"]`)).toHaveCount(1);
    }
    for (const label of ['Записи', 'Клиенты', 'Фото', 'Журнал']) {
      await expect(menubar.locator(`a[aria-label="${label}"]`)).toHaveCount(0);
    }
    await expect(menubar.getByRole('button', { name: 'Справочники' })).toHaveCount(0);

    // User block: linked staff card (m1) → display name «Ольга Середа»
    // (snapshot first+last name, GH #262 §5.1). NO role label — removed by
    // the cabinet spec rev 3 (D1: the plate shows avatar + name only).
    const userBlock = page.locator('[data-testid="user-avatar"]').locator('..');
    await expect(userBlock).toContainText('Ольга Середа');

    // Forbidden write (GH #263 D7): a CLIENT mutation stays admin-only —
    // the master session PATCHing an existing client is rejected 403
    // AUTH_FORBIDDEN. API-level via page.request (shares the context's
    // session cookie + correct fetch metadata), same style as
    // auth-session.spec.ts. The target is a seeded client (former alias c1,
    // «Анна Иванова» — GH #491 resolves the id by phone), so the master
    // legitimately reads it (200 scoped+masked) but may not mutate.
    // (#584: the liveness gate is the whoami — /auth/me is deleted.)
    const who = await page.request.get(`${BACKEND}/api/v1/my`);
    expect(who.ok()).toBeTruthy();
    expect((await who.json())?.roles).toContain('master');

    const seed = queryDBRow(
      `SELECT id FROM clients WHERE phone='+79001234567'`,
    ) as unknown as { id: string } | null;
    test.skip(!seed, 'seed client «Анна Иванова» missing (DB reset drifted)');

    const patchResp = await page.request.patch(`${BACKEND}/api/v1/clients/${seed!.id}`, {
      data: { name: 'Взлом имени' },
      headers: { 'Content-Type': 'application/json' },
    });
    expect(patchResp.status()).toBe(403);
    const errBody = await patchResp.json();
    expect(errBody?.detail?.code ?? errBody?.code).toBe('AUTH_FORBIDDEN');
    expect(errBody?.detail?.message ?? errBody?.message).toBe('Недостаточно прав');

    // The DB is unchanged — the forbidden write never landed.
    const row = queryDBRow(
      `SELECT name FROM clients WHERE id='${seed!.id}'`,
    ) as unknown as { name: string };
    expect(row?.name).not.toBe('Взлом имени');
  });
});
