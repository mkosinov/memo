/**
 * booking-closed-activity.spec.ts — GH #634 (web half of US-2): a CLOSED
 * activity (capacity 0 = «запись закрыта») is visibly unbookable.
 *
 * User decision (Gate A, 26.11) supersedes the #551 flow rewritten here:
 * instead of walking the whole booking path into a server refusal, the
 * card itself declares «Мест нет» (free === 0), the detail window renders
 * «Участвовать» NATIVE-disabled next to a visible «Мест нет» label, and
 * the booking form never opens. The refusal-on-submit coverage (409
 * ACTIVITY_AT_CAPACITY → «Недостаточно мест») stays in
 * booking-error-l10n.spec.ts and in the backend booking-guard tests —
 * this spec no longer exercises 409.
 *
 * Layers under test (branch Tasks 3–4):
 *   - card (MKCard): freeSlotsLabel(0, …) = «Мест нет», never
 *     «Уже N гостя/гостей» nor «Свободно N из M»;
 *   - ActivityDetail: isSoldOut → footer Button disabled + «Мест нет» span;
 *   - page handleBook: early return at free === 0 (second defence layer,
 *     exercised by the forced click on the disabled button).
 *
 * The project default storageState is the authenticated seed client c1
 * (globalSetup #513 OTP login) — a real session, so IF the form opened a
 * submit would fire POST /api/v1/my/client/records immediately; a request
 * listener registered before every interaction proves no POST to any
 * /records URL ever flies, even after the forced click.
 *
 * Factory: fixtures/admin-activity.ts with capacity 0 — the activity
 * lands on TOMORROW («Завтра» calendar tab), cleaned up in finally
 * (cascade leftover check mirrors free-slots-capacity.spec.ts).
 */
import { test, expect } from 'playwright/test';
import { createTomorrowActivity, deleteTestActivity } from './fixtures/admin-activity';
import { queryDBRow } from './fixtures/db-query';

/** The cascade leftover check (free-slots-capacity's «never a silent
 * leak» drill): after deleteTestActivity the shared test DB must hold NO
 * records for the activity. Loud only when the test body went green — a
 * cleanup finding never masks the body's own failure. */
function assertNoLeftoverRecords(activityId: string, bodyError: unknown): void {
  const leftover = queryDBRow(
    `SELECT id FROM records WHERE activity_id = '${activityId}'`,
  );
  if (leftover && bodyError === null) {
    throw new Error(
      `[booking-closed] leftover records for activity ${activityId} — ` +
        'the activity delete cascade failed; the shared test DB leaked rows',
    );
  }
}

test.describe('#634 US-2 — закрытое занятие: «Мест нет», форма брони не открывается', () => {
  test('вместимость 0 — карточка «Мест нет», «Участвовать» неактивна, форма брони не появляется', async ({
    page,
  }) => {
    // The wire tap: registered BEFORE any interaction — every POST to a
    // /records URL during the whole flow must be accounted for.
    const recordPosts: string[] = [];
    page.on('request', (req) => {
      if (req.method() === 'POST' && new URL(req.url()).pathname.endsWith('/records')) {
        recordPosts.push(req.url());
      }
    });

    // SETUP: a CLOSED activity tomorrow (capacity 0 — legal seed state,
    // the public schedule lists it like any other).
    const activity = await createTomorrowActivity({ capacity: 0 });
    let bodyError: unknown = null;
    try {
      // ACT: the «Завтра» calendar tab, the card located by its id.
      await page.goto('/');
      await page.getByRole('button', { name: 'Завтра' }).click({ timeout: 30_000 });
      const card = page.locator(`[data-card-id="${activity.id}"]`);
      await expect(card).toBeVisible();
      const activityTitle = (await card.locator('h3').innerText()).trim();

      // NEW BEHAVIOUR (#634 Task 3): the sold-out card declares «Мест
      // нет» — no social-proof «Уже», no free-slots «Свободно».
      await expect(card).toContainText('Мест нет');
      await expect(card).not.toContainText('Уже');
      await expect(card).not.toContainText('Свободно');

      // «Подробнее» opens the DETAIL window.
      await card.getByRole('button', { name: 'Подробнее' }).click();
      const detail = page.locator('[data-testid="overlay-panel"]');
      await expect(detail).toBeVisible();
      // Positive control: THIS window is the closed activity's.
      await expect(detail).toContainText(activityTitle);

      // MAIN ASSERT (#634 Task 4): «Участвовать» is natively disabled
      // with a visible «Мест нет» label — and the booking form never
      // appeared. The form's own locators (its «Оформление записи» top
      // bar and the #contact-name field) stay absent; overlay-panel is
      // shared with the detail window, so it proves nothing here.
      const bookButton = detail.getByRole('button', { name: 'Участвовать' });
      await expect(bookButton).toBeDisabled();
      await expect(detail).toContainText('Мест нет');
      const formHeading = page.getByRole('heading', { name: 'Оформление записи' });
      await expect(formHeading).toHaveCount(0);
      await expect(page.locator('#contact-name')).toHaveCount(0);

      // The guard survives a FORCED click attempt (Playwright refuses
      // clicks on disabled buttons by default — force bypasses the
      // actionability check so the guard is really exercised).
      await bookButton.click({ force: true });
      await expect(formHeading).toHaveCount(0);

      // The wire stayed silent: no POST to any /records URL flew.
      expect(
        recordPosts,
        'a closed activity must never receive a booking POST',
      ).toHaveLength(0);

      // VERIFY DB: no record landed on the closed activity.
      const row = queryDBRow(
        `SELECT id FROM records WHERE activity_id='${activity.id}'`,
      );
      expect(row, 'no record may exist for a capacity-0 activity').toBeNull();
    } catch (error) {
      bodyError = error;
      throw error;
    } finally {
      await deleteTestActivity(activity.id);
      assertNoLeftoverRecords(activity.id, bodyError);
    }
  });
});
