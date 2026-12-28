/**
 * free-slots-visual.spec.ts — GH #634 Task 9: VISUAL REFERENCE BASELINES
 * for the free-slots states (user decision at gate G4.5: the four states
 * are verified by real Playwright toHaveScreenshot baselines, not a
 * manual checklist). Snapshot directory: ./free-slots-visual.spec.ts-snapshots/.
 *
 * ── BASELINES ARE APPROVED ARTIFACTS ────────────────────────────────────
 * Recorded on the CI runner image via the update-snapshots.yml workflow
 * (`gh workflow run update-snapshots.yml -f scope=web` — it commits the
 * regenerated PNGs back to the dispatched branch). The PR CI job
 * web-e2e-tests runs the visual project on linux as a gate. A pixel
 * mismatch is a STOP, not a re-record: re-capture ONLY by an explicit
 * decision, through that workflow — never silently. On any other
 * platform the tests SKIP with a reason (skipped ≠ green). On linux a
 * missing baseline FAILS the test ("A snapshot doesn't exist … writing
 * actual") — the default updateSnapshots mode, deliberately not
 * overridden.
 *
 * The four states (each test creates its own data, asserts the state's
 * behavioural facts BEFORE the shot, then screenshots):
 *   1. card-free-7-of-10   — capacity 10, 3 seats pre-booked via
 *      bookViaApi → the «Завтра» card reads «Свободно 7 из 10»; the
 *      card ELEMENT ([data-card-id]) is the frame.
 *   2. card-sold-out       — capacity 0 → the card reads «Мест нет»
 *      with «Подробнее» still enabled; card element frame.
 *   3. detail-sold-out     — the same closed activity's detail window
 *      (opened via «Подробнее»): «Участвовать» natively disabled next
 *      to a «Мест нет» label, the booking form never opens; overlay
 *      panel ([data-testid="overlay-panel"]) frame.
 *   4. form-sum-cap        — capacity 3 on the two-tariff service,
 *      counters raised 2 + 1 → BOTH «+» buttons disabled (the counter
 *      SUM is capped by the free slots); booking panel
 *      ([data-testid="booking-panel"], #697) frame.
 *
 * Every finally runs the shared leftover-records drill
 * (assertNoLeftoverRecords, fixtures/free-slots-flow.ts) after the
 * deletions — a failed delete cascade can never silently leak the
 * shared test DB, and a cleanup finding never masks a body failure
 * (bodyError gate, the behavioural spec's semantics).
 *
 * ── DETERMINISM (test-side only; frontend/web/app/** is untouched) ─────
 *   - Element-scoped screenshots: the calendar day strip («Сегодня»
 *     highlight, day numbers) and everything outside the element stays
 *     out of frame.
 *   - Tomorrow's DATE (the detail window's date span, the form's date
 *     line) changes daily → masked (white maskColor on the white panel)
 *     with a locator built from the exact app format (see
 *     free-slots-flow.ts activityDateLabel/activityDateLineLabel).
 *     Masks are only trusted together with the visibility guard
 *     (assertMaskTargets): Playwright silently IGNORES a zero-match
 *     mask locator, so every mask target is asserted visible BEFORE
 *     the shot — a drifted/missing date fails the test, never the
 *     baseline.
 *   - The Next dev-mode indicator (nextjs-portal) is hidden by the
 *     injected stylesheet (expect.toHaveScreenshot.stylePath in
 *     playwright.config.ts — pierces the shadow DOM).
 *   - Fonts (document.fonts.ready) and images are awaited with a bounded
 *     race before the shot; the mouse is parked at (0, 0) so no hover
 *     style leaks in. NO fixed sleeps: toHaveScreenshot's
 *     two-identical-frames wait is the settle mechanism for framer-motion
 *     springs (CSS animations are killed by `animations: 'disabled'`).
 *   - maxDiffPixels 2000 — the admin visual precedent's modal ceiling
 *     (frontend/admin/e2e/visual-regression.spec.ts); never loosened to
 *     make a test pass — a non-deterministic state is fixed test-side.
 */
import { test, expect } from 'playwright/test';
import type { Page } from 'playwright/test';
import {
  createTomorrowActivity,
  deleteTestActivity,
  createTwoTariffService,
  deleteTestService,
  TARIFF_BASIC_TITLE,
  TARIFF_PREMIUM_TITLE,
  TWO_TARIFF_SERVICE_TITLE,
  type TestActivity,
} from './fixtures/admin-activity';
import { bookViaApi } from './fixtures/api-booking';
import {
  openTomorrowCard,
  openDetailOverlay,
  openBookingForm,
  tariffIncreaseButton,
  assertNoLeftoverRecords,
  assertMaskTargets,
  activityDateLabel,
  activityDateLineLabel,
} from './fixtures/free-slots-flow';

/** Platform guard reason — visible in the skipped-test output. */
const LINUX_ONLY =
  'visual baselines are approved artifacts recorded on linux ' +
  '(e2e container; CI #637 has no web-e2e consumer yet) — ' +
  'skipped on other platforms, never silently re-recorded';

/** The pixel ceiling shared with the admin visual precedent (modal shots). */
const MAX_DIFF_PIXELS = 2000;

/**
 * Fonts + images readiness with a bounded race: await document.fonts.ready,
 * then every not-yet-complete image on the page — but never longer than
 * `ceilingMs`. The ceiling exists ONLY so a below-fold lazy image that
 * never starts loading cannot hang the test (a race-out is fine: such an
 * image is out of every element frame). This is readiness with a circuit
 * breaker, not a fixed sleep — the locator screenshot's two-identical-
 * frames wait remains the final settle mechanism.
 */
async function waitForVisualSettled(page: Page, ceilingMs = 5000): Promise<void> {
  await page.evaluate(async (ceiling) => {
    await document.fonts.ready;
    const pending = Array.from(document.images).filter((img) => !img.complete);
    if (pending.length === 0) return;
    await new Promise<void>((resolve) => {
      let left = pending.length;
      const done = () => {
        left -= 1;
        if (left === 0) resolve();
      };
      const timer = setTimeout(resolve, ceiling);
      for (const img of pending) {
        img.addEventListener('load', done, { once: true });
        img.addEventListener('error', done, { once: true });
      }
    });
  }, ceilingMs);
  // No hover styles, no focus artefacts in the frame.
  await page.mouse.move(0, 0);
}

test.describe('#634 — визуальные эталоны состояний свободных мест (linux)', () => {
  // PLATFORM GUARD — stated ONCE for the whole group: baselines are
  // approved artifacts recorded on linux; on any other platform every
  // test here is SKIPPED with the reason (skipped ≠ green).
  test.skip(process.platform !== 'linux', LINUX_ONLY);

  test('card-free-7-of-10 — карточка «Свободно 7 из 10»', async ({ page }) => {
    // SETUP: an open activity tomorrow with 10 seats, 3 of them taken
    // by seed client c1 through the real booking API (one seat each).
    const activity = await createTomorrowActivity({ capacity: 10 });
    let bodyError: unknown = null;
    try {
      for (let seat = 1; seat <= 3; seat++) {
        await bookViaApi(page, activity.id, [{ name: `Тест Гость ${seat}` }]);
      }

      // ACT + behavioural guard: the free-slots line must read «Свободно
      // 7 из 10» BEFORE the shot — a wrong state must fail loudly, never
      // become a baseline.
      const card = await openTomorrowCard(page, activity.id);
      await expect(card).toContainText('Свободно 7 из 10');

      // FRAME: the card element itself (calendar strip stays out of frame).
      await waitForVisualSettled(page);
      await expect(card).toHaveScreenshot('card-free-7-of-10.png', {
        maxDiffPixels: MAX_DIFF_PIXELS,
      });
    } catch (error) {
      bodyError = error;
      throw error;
    } finally {
      await deleteTestActivity(activity.id);
      assertNoLeftoverRecords(activity.id, bodyError);
    }
  });

  test('card-sold-out — карточка «Мест нет», «Подробнее» активна', async ({
    page,
  }) => {
    // SETUP: a zero-capacity (closed) activity tomorrow — nothing to book.
    const activity = await createTomorrowActivity({ capacity: 0 });
    let bodyError: unknown = null;
    try {
      const card = await openTomorrowCard(page, activity.id);

      // Behavioural guards: the sold-out phrasing, and the card's CTA
      // still opens the detail window.
      await expect(card).toContainText('Мест нет');
      await expect(card.getByRole('button', { name: 'Подробнее' })).toBeEnabled();

      await waitForVisualSettled(page);
      await expect(card).toHaveScreenshot('card-sold-out.png', {
        maxDiffPixels: MAX_DIFF_PIXELS,
      });
    } catch (error) {
      bodyError = error;
      throw error;
    } finally {
      await deleteTestActivity(activity.id);
      assertNoLeftoverRecords(activity.id, bodyError);
    }
  });

  test('detail-sold-out — детальное окно: «Участвовать» неактивна, «Мест нет»', async ({
    page,
  }) => {
    // SETUP: the same kind of closed activity as card-sold-out, opened
    // through «Подробнее» instead of shot as a card.
    const activity = await createTomorrowActivity({ capacity: 0 });
    let bodyError: unknown = null;
    try {
      // Pin the alternative session so the screenshot does not depend on the seed calendar.
      await page.route('**/api/v1/public/activities?*', async (route) => {
        const response = await route.fetch();
        const data = await response.json();
        const opened = data.items.find((item: { id: string }) => item.id === activity.id);
        if (!opened) return route.fulfill({ response });
        const alternative = {
          ...opened,
          id: 'visual-sold-out-alternative',
          start: `${opened.start.slice(0, 10)}T16:00:00`,
          capacity: 8,
          occupied: 0,
        };
        const items = data.items.filter((item: { id: string; service_id: string }) =>
          item.id === opened.id || item.service_id !== opened.service_id);
        return route.fulfill({ response, json: { ...data, items: [...items, alternative] } });
      });
      const card = await openTomorrowCard(page, activity.id);
      const detail = await openDetailOverlay(card);

      // Behavioural guards: the footer button is natively disabled with
      // the «Мест нет» explanation, and the booking form NEVER opened
      // (no contact field anywhere).
      await expect(detail.getByRole('button', { name: 'Участвовать' })).toBeDisabled();
      await expect(detail).toContainText('Мест нет');
      await expect(detail.getByRole('button', { name: 'Завтра в 16:00' })).toBeVisible();
      await expect(page.locator('#contact-name')).toHaveCount(0);

      // TOMORROW'S DATE lives in the detail window — masked (white on the
      // white panel); the label mirrors the app formatter exactly. A
      // zero-match mask locator is silently IGNORED by Playwright, so the
      // mask target is asserted visible first: a drifted/missing date
      // element fails HERE, never a re-recorded baseline.
      const dateMask = detail.getByText(activityDateLabel(activity), { exact: true });
      await assertMaskTargets(dateMask);
      await waitForVisualSettled(page);
      await expect(detail).toHaveScreenshot('detail-sold-out.png', {
        maxDiffPixels: MAX_DIFF_PIXELS,
        mask: [dateMask],
        maskColor: '#ffffff',
      });
    } catch (error) {
      bodyError = error;
      throw error;
    } finally {
      await deleteTestActivity(activity.id);
      assertNoLeftoverRecords(activity.id, bodyError);
    }
  });

  test('form-sum-cap — форма: сумма счётчиков 2+1 упирается в 3 места', async ({
    page,
  }) => {
    // SETUP: a public paid service with exactly two tariffs (order NOT
    // guaranteed — pick by the canon titles), an activity with 3 free
    // seats and no pre-bookings.
    const service = await createTwoTariffService();
    const basic = service.tariffs.find((t) => t.title === TARIFF_BASIC_TITLE);
    const premium = service.tariffs.find((t) => t.title === TARIFF_PREMIUM_TITLE);
    if (!basic || !premium) {
      throw new Error(
        `[free-slots-visual] two-tariff service lacks the canon tariffs: ` +
          `${JSON.stringify(service.tariffs)}`,
      );
    }
    let activity: TestActivity | null = null;
    let bodyError: unknown = null;
    try {
      activity = await createTomorrowActivity({ capacity: 3, serviceId: service.id });

      // ACT: card → detail → booking form; raise basic to 2, premium to 1.
      const card = await openTomorrowCard(page, activity.id);
      // Positive control: THIS card is the two-tariff service's.
      await expect(card.locator('h3')).toHaveText(TWO_TARIFF_SERVICE_TITLE);
      const detail = await openDetailOverlay(card);
      const panel = await openBookingForm(detail);

      const basicPlus = tariffIncreaseButton(panel, basic.id);
      const premiumPlus = tariffIncreaseButton(panel, premium.id);
      await basicPlus.click();
      await basicPlus.click();
      await premiumPlus.click();

      // Behavioural guard: the SUM (3) has consumed all free slots — the
      // third increment is unavailable on EITHER counter.
      await expect(basicPlus).toBeDisabled();
      await expect(premiumPlus).toBeDisabled();

      // TOMORROW'S DATE lives in the form's activity summary line —
      // masked like the detail window's date span (same zero-match
      // guard: assert the target visible before trusting the mask).
      const dateLineMask = panel.getByText(activityDateLineLabel(activity), { exact: true });
      await assertMaskTargets(dateLineMask);
      // ИМЯ (#759): the form's client is the authenticated seed client and
      // the saved name is now prefilled — and the booking scenarios RENAME
      // that client. Without the mask the snapshot would depend on the
      // projects' run order; masked white like the date line (same
      // zero-match guard). The prefill itself is held by the #759 e2e +
      // unit tests, not by this visual.
      const nameMask = panel.locator('#contact-name');
      await assertMaskTargets(nameMask);
      await waitForVisualSettled(page);
      await expect(panel).toHaveScreenshot('form-sum-cap.png', {
        maxDiffPixels: MAX_DIFF_PIXELS,
        mask: [dateLineMask, nameMask],
        maskColor: '#ffffff',
      });
    } catch (error) {
      bodyError = error;
      throw error;
    } finally {
      // ORDER CONTRACT: the activity FIRST (the service is undeletable
      // under a live activity), then the service; the leftover drill
      // runs only when an activity existed and the body went green.
      if (activity) await deleteTestActivity(activity.id);
      await deleteTestService(service.id);
      if (activity) assertNoLeftoverRecords(activity.id, bodyError);
    }
  });
});
