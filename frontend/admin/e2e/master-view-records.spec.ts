/**
 * master-view-records.spec.ts — GH #809, spec scenario 3 (desktop project).
 *
 * «Мастер открывает „Мои записи“: только свои записи, только просмотр;
 * карточка раскрывается в чтение (визиты, платежи), телефон в маске» —
 * the master variant of /records: the own records grouped by day FROM THE
 * NEAREST, the period pager, the empty state, and NO admin surface
 * (filters, deletion, table). The MOBILE half lives in
 * e2e/mobile/master-view-records.spec.ts.
 */
import { test, expect } from './fixtures/test';
import { useMasterSession } from './fixtures/master-session';
import { adminApiContext } from './fixtures/admin-context';
import { createTestClient, createTestActivity, createTestRecord, cleanup } from './fixtures/factories';
import { seedId } from './fixtures/seed-ids';

let M1 = '';

test.beforeAll(() => {
  M1 = seedId('staff', 'last_name', 'Середа');
});

/** The master screen pages by the CURRENT week — a factory record must land
 * in it to be visible (today always falls inside [Monday, Monday+6]). */
function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

test.describe('GH #809 scenario 3 — «Мои записи» (desktop)', () => {
  useMasterSession();

  test('own records grouped by day, read-only card opens composition', async ({
    page,
  }) => {
    const admin = await adminApiContext();
    const fullPhone = `+7999${String(Date.now()).slice(-7)}`;
    const client = await createTestClient(admin, {
      name: `Записи Клиент ${Date.now()}`,
      phone: fullPhone,
    });
    const activity = await createTestActivity(admin, {
      master_id: M1,
      start: `${todayIso()}T10:00:00`,
    });
    const record = await createTestRecord(admin, activity.id, client.id, {
      visitor_name: 'Гость Записей',
    });
    try {
      await page.goto('/records');
      const list = page.locator('[data-testid="master-records-list"]');
      await expect(list).toBeVisible({ timeout: 30_000 });

      // The master header — NOT the admin «Управление записями» screen.
      await expect(page.locator('h1')).toHaveText('Мои записи');
      await expect(page.locator('[data-testid="records-filters-section"]')).toHaveCount(0);
      await expect(page.locator('table')).toHaveCount(0);

      // The own record renders in its day group with the masked phone.
      const card = page.locator(`[data-testid="master-record-card-${record.id}"]`);
      await expect(card).toBeVisible({ timeout: 15_000 });
      await expect(card).toContainText(client.name!);
      await expect(card).not.toContainText(fullPhone);
      await expect(card).toContainText('Гость Записей');

      // The composition expands read-only: summary + payments (the by-id
      // contract), still masked, no delete/edit actions.
      await card.locator(`[data-testid="master-record-toggle-${record.id}"]`).click();
      await expect(page.locator('[data-testid="record-summary"]')).toBeVisible({
        timeout: 15_000,
      });
      await expect(card).not.toContainText(fullPhone);
      await expect(page.getByRole('button', { name: 'Удалить' })).toHaveCount(0);
    } finally {
      await cleanup(admin, `/api/v1/records/${record.id}`);
      await cleanup(admin, `/api/v1/activities/${activity.id}`);
      await cleanup(admin, `/api/v1/clients/${client.id}`);
      await admin.dispose();
    }
  });

  test('period paging works; an empty week shows «записей пока нет»', async ({ page }) => {
    await page.goto('/records');
    await expect(page.locator('[data-testid="master-records-list"]')).toBeVisible({
      timeout: 30_000,
    });

    // The period text normalizes across span boundaries (innerText keeps
    // element edges) — compare the collapsed form.
    const readPeriod = async (): Promise<string> =>
      (await page.locator('[data-testid="master-records-period"]').innerText())
        .replace(/\s+/g, ' ')
        .trim();

    // Step one week FORWARD from the current one — the factory-free future
    // week holds no records → the empty state (spec: «записей пока нет»).
    const initialFrom = await readPeriod();
    await page.locator('[data-testid="master-records-period-next"]').click();
    await expect
      .poll(readPeriod, { timeout: 15_000 })
      .not.toBe(initialFrom);
    await expect(page.locator('[data-testid="master-records-empty"]')).toHaveText(
      'Записей пока нет',
      { timeout: 15_000 },
    );

    // And back — the current week's state returns.
    await page.locator('[data-testid="master-records-period-prev"]').click();
    await expect
      .poll(readPeriod, { timeout: 15_000 })
      .toBe(initialFrom);
  });
});
