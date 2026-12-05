/**
 * individual-tariff-group.spec.ts — #676/#678/#679 web e2e: the tariff
 * TYPE (group / individual) splits the web surfaces. AUTHORED RED on the
 * branch — the run happens on the dev stack (the visual baselines and
 * the shard stack live there, not in the container).
 *
 * The factory service (fixtures/admin-activity.ts
 * createServiceWithIndividualTariff) carries TWO group tariffs
 * (2500/3500) and ONE individual (5000) — the mirroring of the seed
 * stand («Картина маслом»: 2500–3500 group + 8200 individual). The web
 * must show:
 *
 *   S1 (карточка): the price range block ([data-testid="price-range"])
 *        counts the GROUP tariffs only — «2500 – 3500 ₽», the
 *        individual 5000 never stretches it.
 *   S2 (детали): the detail overlay's «Стоимость» line reads the same
 *        group-only range («2 500 – 3 500 ₽» — the ru-RU separators).
 *   S3 (подсказка vs счётчики): the price-hint popup keeps the
 *        individual row («…ИНДИВИДУАЛЬНЫЙ: 5000₽» — реклама
 *        индивидуального формата), but the booking form's seat counters
 *        exist for the group tariffs ONLY.
 *   S4 (лимит суммы #634): capacity 3 — the SUM of the group counters
 *        is capped to the free slots (2+1 bookable, the third increment
 *        disabled on both), with no individual counter to bump.
 *   S5 (#679, приватный поток — санити): the private form (custom card
 *        on the home page) renders NO «Отправить детали записи в…»
 *        block; full private coverage lives in booking-error-l10n.
 *   S6 (переключение типа): flipping the premium tariff to individual
 *        through the admin API (setTariffType) leaves ONE group tariff —
 *        the card shows its single price «2500 ₽» (no degenerate
 *        «2500 – 2500 ₽» range) and loses its counter after a reload;
 *        flipping back restores the range and the counter — the admin
 *        select drives the web.
 *
 * Every test books NOTHING (S4's submit-free limit is the #634 US-4
 * mechanics minus the submit) — the cleanup drill is still full:
 * deleteTestActivity FIRST (the service is undeletable under a live
 * activity), then deleteTestService, then assertNoLeftoverRecords.
 * The storageState is the authenticated seed client c1 (the booking
 * form opens without an auth step), the timezone is pinned UTC.
 */
import { test, expect } from 'playwright/test';
import {
  createServiceWithIndividualTariff,
  createTomorrowActivity,
  deleteTestActivity,
  deleteTestService,
  setTariffType,
  INDIVIDUAL_SERVICE_TITLE,
  TARIFF_INDIVIDUAL_TITLE,
  TARIFF_INDIVIDUAL_PRICE,
  type TestActivity,
  type TestServiceWithTariffs,
} from './fixtures/admin-activity';
import {
  openTomorrowCard,
  openDetailOverlay,
  openBookingForm,
  tariffIncreaseButton,
  assertNoLeftoverRecords,
} from './fixtures/free-slots-flow';

/** ru-RU thousands separator (NBSP/общепринятые варианты) for the
 * detail overlay's formatted range. */
const SEPARATED = '[\\u00A0\\u202F ]';

test.describe('#676 — тип тарифа: групповые контексты web', () => {
  test('S1+S2: диапазон на карточке и в деталях — только групповые тарифы', async ({
    page,
  }) => {
    const service = await createServiceWithIndividualTariff();
    let activity: TestActivity | null = null;
    let bodyError: unknown = null;
    try {
      activity = await createTomorrowActivity({ capacity: 8, serviceId: service.id });

      // S1 — the card's range block counts group tariffs only.
      const card = await openTomorrowCard(page, activity.id);
      // Positive control: THIS card is the factory service's.
      await expect(card.locator('h3')).toHaveText(INDIVIDUAL_SERVICE_TITLE);
      const range = card.getByTestId('price-range');
      await expect(range).toBeVisible();
      await expect(range).toHaveText('2500 – 3500 ₽');

      // S2 — the detail overlay shows the same group-only range
      // (formatted with the ru-RU thousands separators).
      const detail = await openDetailOverlay(card);
      await expect(detail.getByText('Стоимость')).toBeVisible();
      await expect(
        detail.getByText(new RegExp(`^2${SEPARATED}500 – 3${SEPARATED}500 ₽$`)),
      ).toBeVisible();
    } catch (error) {
      bodyError = error;
      throw error;
    } finally {
      if (activity) await deleteTestActivity(activity.id);
      await deleteTestService(service.id);
      if (activity) assertNoLeftoverRecords(activity.id, bodyError);
    }
  });

  test('S3: индивидуальный тариф в подсказке цен, но не в счётчиках формы записи', async ({
    page,
  }) => {
    const service = await createServiceWithIndividualTariff();
    const groupA = service.tariffs.find((t) => t.title.endsWith('ГРУППОВОЙ БАЗОВЫЙ'));
    const groupB = service.tariffs.find((t) => t.title.endsWith('ГРУППОВОЙ ПРЕМИУМ'));
    const individual = service.tariffs.find((t) => t.title.endsWith('ИНДИВИДУАЛЬНЫЙ'));
    if (!groupA || !groupB || !individual) {
      throw new Error(
        `[individual-tariff] factory service lacks the canon tariffs: ` +
          `${JSON.stringify(service.tariffs)}`,
      );
    }
    let activity: TestActivity | null = null;
    let bodyError: unknown = null;
    try {
      activity = await createTomorrowActivity({ capacity: 8, serviceId: service.id });

      const card = await openTomorrowCard(page, activity.id);
      const detail = await openDetailOverlay(card);

      // The hint popup («i» next to «Стоимость») keeps ALL tariffs — the
      // individual row stays advertised (#676, подтверждено 01.12).
      await detail
        .getByRole('button', { name: new RegExp(`^Подробнее о 2${SEPARATED}500`) })
        .click();
      const popup = detail.getByText(
        `${TARIFF_INDIVIDUAL_TITLE}: ${TARIFF_INDIVIDUAL_PRICE}₽`,
      );
      await expect(popup).toBeVisible();

      // The booking form's seat counters: group tariffs only.
      const panel = await openBookingForm(detail);
      await expect(panel.getByTestId(`tariff-counter-${groupA.id}`)).toBeVisible();
      await expect(panel.getByTestId(`tariff-counter-${groupB.id}`)).toBeVisible();
      await expect(panel.getByTestId(`tariff-counter-${individual.id}`)).toHaveCount(0);
    } catch (error) {
      bodyError = error;
      throw error;
    } finally {
      if (activity) await deleteTestActivity(activity.id);
      await deleteTestService(service.id);
      if (activity) assertNoLeftoverRecords(activity.id, bodyError);
    }
  });

  test('S4: лимит суммы мест #634 — по групповым тарифам (без индивидуального)', async ({
    page,
  }) => {
    const service = await createServiceWithIndividualTariff();
    const groupA = service.tariffs.find((t) => t.title.endsWith('ГРУППОВОЙ БАЗОВЫЙ'));
    const groupB = service.tariffs.find((t) => t.title.endsWith('ГРУППОВОЙ ПРЕМИУМ'));
    if (!groupA || !groupB) {
      throw new Error(
        `[individual-tariff] factory service lacks the group tariffs: ` +
          `${JSON.stringify(service.tariffs)}`,
      );
    }
    let activity: TestActivity | null = null;
    let bodyError: unknown = null;
    try {
      activity = await createTomorrowActivity({ capacity: 3, serviceId: service.id });

      const card = await openTomorrowCard(page, activity.id);
      const detail = await openDetailOverlay(card);
      const panel = await openBookingForm(detail);

      await panel.locator('#contact-name').fill('Тест Лимит');

      // 2 + 1 = 3 seats = the whole capacity — bookable so far (the
      // «Итого» checkpoint: 2×2500 + 1×3500 = 8500 ₽).
      const aPlus = tariffIncreaseButton(panel, groupA.id);
      const bPlus = tariffIncreaseButton(panel, groupB.id);
      await aPlus.click();
      await aPlus.click();
      await bPlus.click();
      await expect(panel.getByText(/Итого:/)).toHaveText(
        new RegExp(`Итого: 8${SEPARATED}500 ₽`),
      );

      // #634: the SUM of the counters is capped to the free slots (3) —
      // the third increment is unavailable on EITHER group counter.
      // There is no individual counter to bypass the cap with (#678).
      await expect(aPlus).toBeDisabled();
      await expect(bPlus).toBeDisabled();
    } catch (error) {
      bodyError = error;
      throw error;
    } finally {
      if (activity) await deleteTestActivity(activity.id);
      await deleteTestService(service.id);
      if (activity) assertNoLeftoverRecords(activity.id, bodyError);
    }
  });

  test('S5: приватная форма (кастом-карточка) — блок «Отправить детали записи в…» скрыт (#679)', async ({
    page,
  }) => {
    // The seed schedule lives in the past — out of the box the home
    // carousel shows ONLY the custom booking card (the admin-activity
    // factory note), so on the default «Сегодня» tab it is the top card.
    await page.goto('/');
    const customCard = page.locator('[data-card-id="custom-booking"]');
    await expect(customCard).toBeVisible();
    await customCard.click();

    // The private overlay is the SAME overlay panel; the ContactForm
    // inside carries no confirmation block anymore (#679 hits both
    // forms — the full private booking coverage lives in
    // booking-error-l10n.spec.ts; this is the render sanity only).
    const panel = page.locator('[data-testid="overlay-panel"]');
    await expect(panel).toBeVisible();
    await expect(panel.locator('#contact-name')).toBeVisible();
    await expect(panel.getByText('Отправить детали записи в:')).toHaveCount(0);
  });

  test('S6: админ переключает тип тарифа — диапазон и счётчики web реагируют', async ({
    page,
  }) => {
    const service: TestServiceWithTariffs = await createServiceWithIndividualTariff();
    const groupB = service.tariffs.find((t) => t.title.endsWith('ГРУППОВОЙ ПРЕМИУМ'));
    if (!groupB) {
      throw new Error(
        `[individual-tariff] factory service lacks the premium tariff: ` +
          `${JSON.stringify(service.tariffs)}`,
      );
    }
    let activity: TestActivity | null = null;
    let bodyError: unknown = null;
    try {
      activity = await createTomorrowActivity({ capacity: 8, serviceId: service.id });

      // Baseline: both group tariffs in the range.
      const card = await openTomorrowCard(page, activity.id);
      await expect(card.getByTestId('price-range')).toHaveText('2500 – 3500 ₽');

      // ADMIN ACT: premium → individual (the admin «Тип тарифа» select's
      // wire equivalent — the same PUT the modal submits).
      await setTariffType(service.id, groupB.id, 'individual');

      // WEB REACTS after a reload: one group tariff is left, so the card
      // shows its single price — not a degenerate «2500 – 2500 ₽» range;
      // the premium counter is gone from the booking form.
      await page.reload();
      const cardAfter = await openTomorrowCard(page, activity.id);
      await expect(cardAfter.getByTestId('price-range')).toHaveText('2500 ₽');
      const detail = await openDetailOverlay(cardAfter);
      const panel = await openBookingForm(detail);
      await expect(panel.getByTestId(`tariff-counter-${groupB.id}`)).toHaveCount(0);

      // ADMIN ACT 2: back to group — the range and the counter return.
      await setTariffType(service.id, groupB.id, 'group');
      await page.reload();
      const cardRestored = await openTomorrowCard(page, activity.id);
      await expect(cardRestored.getByTestId('price-range')).toHaveText('2500 – 3500 ₽');
    } catch (error) {
      bodyError = error;
      throw error;
    } finally {
      if (activity) await deleteTestActivity(activity.id);
      await deleteTestService(service.id);
      if (activity) assertNoLeftoverRecords(activity.id, bodyError);
    }
  });
});
