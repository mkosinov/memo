import { SEED_WEEK_MONDAY } from './fixtures/seed-week';
import { expect } from './fixtures/test';
import { waitForScheduleReady } from './fixtures/helpers';
import {
  createTestClient,
  createTestActivity,
  createTestRecord,
  cleanup,
  cleanupRecord,
} from './fixtures/factories';
import {
  serverPushPages as twoPages,
  expectUpdateToast,
  expectNoOwnEchoToast,
  openFrameLogger,
  uid,
  PUSH_WINDOW,
} from './fixtures/server-push';

/**
 * E2E — the activity card's occupied count `<n>/<capacity>` must refresh via
 * the server-push event after ANY record/visit write (GH #680, спека §6):
 * a booking from a phone (bare API write, no tab header — US-1/US-2) and the
 * staff member's own quick-add on the card (US-3). Until the invalidate
 * cascade adds the `['activities']` family, the week is never refetched and
 * the card stays stale. Красный до исправления: оба теста падают на
 * утверждении роста числа мест — карточка остаётся `0/20` дольше окна push.
 *
 * Requires: per-shard stack (backend :8021 / frontend :3021 in dev runs):
 *   SHARD_ID=9 SHARD_PORT=3021 BACKEND_URL=http://127.0.0.1:8021 \
 *     NEXT_PUBLIC_API_URL=http://127.0.0.1:8021 pnpm exec playwright test e2e/server-push-occupied.spec.ts
 */
twoPages.describe('Server push — occupied count on the activity card (GH #680, спека §6)', () => {
  // Худшая цепочка одного теста ≈4 push-окна × 10с + подготовка/уборка —
  // таймаут поднят, чтобы диагностика успела напечататься до внешнего
  // таймаута (образец — server-push-invalidation.spec.ts, #271).
  twoPages.setTimeout(120_000);

  // ── US-1/US-2: external record write (no tab header) → count 1/20 + toast,
  //    then 0/20 after the record is deleted ────────────────────────────────

  twoPages('US-1/US-2: bare API record write (no tab header) → card 1/20, then 0/20 after delete', async ({
    pageA,
    request,
  }) => {
    // SETUP via bare API: a full-level card (duration ≥ 90 min renders both
    // the occupied count and the quick-add button) with an EXPLICIT capacity
    // 20 — on short cards the count/button are hidden and the test would
    // depend on the seed dictionary order.
    const activity = await createTestActivity(request, { capacity: 20, duration: 120 });
    const client = await createTestClient(request);

    // A watches the reference week (С4 pattern) and sees the baseline card.
    await waitForScheduleReady(pageA, SEED_WEEK_MONDAY);
    const card = pageA.locator(`[data-testid="activity-${activity.id}"]`);
    await expect(card).toBeVisible({ timeout: 10_000 });
    await expect(card).toContainText('0/20');

    // Arm the week-refetch wait BEFORE the write: the push event must cause
    // GET /api/v1/activities (the card count is server-derived from records).
    const weekRefetch = pageA.waitForResponse(
      (r) => r.url().includes('/api/v1/activities') && r.request().method() === 'GET',
      { timeout: PUSH_WINDOW },
    );

    let record: { id: string } | null = null;
    let recordDeleted = false;
    try {
      // ACTION: bare request-level record write — NO X-Memo-Tab-Id header
      // (a phone booking): origin is null, so A's toast must NOT be
      // suppressed.
      const createdRecord = await createTestRecord(request, activity.id, client.id);
      record = createdRecord;

      // PUSH ASSERTIONS — all in-window.
      const refetch = await weekRefetch; // event-caused refetch, not a timer
      expect(refetch.status()).toBe(200);
      await expect(card).toContainText('1/20', { timeout: PUSH_WINDOW });
      await expectUpdateToast(pageA);

      // Delete the record — the card must fall back to 0/20 in-window too.
      await cleanupRecord(request, createdRecord.id);
      recordDeleted = true;
      await expect(card).toContainText('0/20', { timeout: PUSH_WINDOW });
    } finally {
      // Запись (если не удалена в шаге 6), клиент, занятие.
      if (record && !recordDeleted) await cleanupRecord(request, record.id);
      await cleanup(request, `/api/v1/clients/${client.id}`);
      await cleanup(request, `/api/v1/activities/${activity.id}`);
    }
  });

  // ── US-3: own quick-add write on the card → count grows, own-echo toast
  //    suppressed (frame-log probe) ─────────────────────────────────────────

  twoPages('US-3: own quick-add write on the card → count grows, own-echo toast suppressed', async ({
    pageA,
    browser,
    request,
  }) => {
    const marker = `Push Own ${uid()}`;
    // Same explicit values as the external test: capacity 20, duration 120.
    const activity = await createTestActivity(request, { capacity: 20, duration: 120 });

    // Grid + baseline 0/20.
    await waitForScheduleReady(pageA, SEED_WEEK_MONDAY);
    const card = pageA.locator(`[data-testid="activity-${activity.id}"]`);
    await expect(card).toBeVisible({ timeout: 10_000 });
    await expect(card).toContainText('0/20');

    // Журнал кадров для проверки подавления тоста (образец — С3).
    const log = await openFrameLogger(browser);

    // Каждый созданный объект попадает в список — хелпер подавления тоста
    // может повторить запись при помехе от параллельных тестов, поэтому
    // ожидаемое число ниже равно числу созданных записей.
    const created: { id: string; client_id: string }[] = [];

    /**
     * Собственная запись через быстрое добавление НА КАРТОЧКЕ тестового
     * занятия: действующий openAddTab берёт первую попавшуюся карточку и не
     * подходит. Открытие модалки повторяет механику openAddTab, заполнение и
     * создание — по образцу createRecordViaUI.
     */
    const doOwnWrite = async (markerSuffix: string): Promise<void> => {
      // До клика вооружить ожидание ответа, URL которого содержит
      // /api/v1/records и activity_id= (таймаут 10 с, ошибки проглатываются) —
      // дословно приём частной функции waitForModalRecords из
      // fixtures/helpers.ts; она сознательно НЕ экспортирована (экспорт
      // расширял бы поверхность правки общих фикстур — седьмой файл),
      // приём пишется строкой кода.
      const recordsWait = pageA
        .waitForResponse(
          (r) => r.url().includes('/api/v1/records') && r.url().includes('activity_id='),
          { timeout: 10_000 },
        )
        .then(() => {})
        .catch(() => {});
      const quickAdd = card.locator('[data-testid="btn-quick-add"]');
      try {
        await quickAdd.click({ timeout: 5_000 });
      } catch {
        await quickAdd.dispatchEvent('click');
      }
      await recordsWait;
      await pageA.waitForSelector('[data-testid="activity-details-modal"]', {
        state: 'visible',
        timeout: 10_000,
      });
      await expect(pageA.locator('[data-testid="new-record-tab"]')).toBeVisible();

      // GH #414: a «+»-fill into the composite phone field is a PASTE —
      // the input-phone anchor lives on the national remainder input.
      const phone = `+7999${Date.now().toString().slice(-7)}`;
      await pageA.getByTestId('input-phone').fill(phone);
      await pageA.getByTestId('input-client-name').fill(`${marker}${markerSuffix}`);

      const createResponse = pageA.waitForResponse(
        (r) => r.url().includes('/api/v1/records') && r.request().method() === 'POST',
        { timeout: 15_000 },
      );
      await pageA.getByTestId('btn-create-record').click();
      const resp = await createResponse;
      expect(resp.status()).toBe(201);
      created.push((await resp.json()) as { id: string; client_id: string });
    };

    try {
      await expectNoOwnEchoToast(pageA, log, doOwnWrite);

      // PUSH ASSERTION in-window: карточка содержит <число созданных
      // записей>/20 (обычно 1; 2 — только если сработал повтор от помехи).
      await expect(card).toContainText(`${created.length}/20`, { timeout: PUSH_WINDOW });
    } finally {
      await log.close().catch(() => {});
      for (const rec of created) {
        await cleanupRecord(request, rec.id);
        await cleanup(request, `/api/v1/clients/${rec.client_id}`);
      }
      await cleanup(request, `/api/v1/activities/${activity.id}`);
    }
  });
});
