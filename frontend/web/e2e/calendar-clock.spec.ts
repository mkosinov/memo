/**
 * calendar-clock.spec.ts — #727: the home-page day strip carries no build-day
 * labels in its markup and takes "today" from the site's calendar zone (the
 * studio's), not from the browser's clock (spec User Scenarios 1–3).
 *
 * The stand's site zone is UTC (scripts/e2e-stack.sh); the web playwright
 * config runs the browser in UTC as well.
 *
 *   US-1 — the markup built outside the browser (the static HTML): 14 chips
 *          of the usual size without labels, «Сегодня» underlined. Checked
 *          with page JavaScript disabled — that is the frame a visitor sees
 *          before the app scripts connect.
 *   US-2 — a browser date different from the server's no longer breaks
 *          hydration: the browser clock is stopped 3 days ahead of the
 *          server's real clock, the strip shows the days of that moment and
 *          the console carries no hydration error. One direction is enough:
 *          the mismatch is symmetric in the date difference.
 *   US-3 — the strip follows the site's zone, not the browser's: the browser
 *          runs in New York and is stopped at 00:30 UTC, where its own date
 *          is still yesterday's. The chips and the schedule request start
 *          from the stand's date.
 *
 * No stand data: the dictionaries and the schedule may be empty.
 */
import { test, expect, type Locator } from 'playwright/test';
import { dayChipName } from './fixtures/calendar';

/** The numbered day chips of the strip (the «Сегодня»/«Завтра» tabs are not
 * chips; an undated chip is aria-hidden, so role queries skip it). */
const CHIPS = 'button:has(span.uppercase)';

/** The strip container — the chips' ancestor. */
const STRIP = 'div.z-30:has(button:has(span.uppercase))';

const DAY_MS = 24 * 60 * 60 * 1000;

/** React's and Next's hydration mismatch messages (console and page errors). */
const HYDRATION_ERROR = /did not match|hydrat|server-rendered/i;

/** Collect React's and Next's hydration mismatch messages of a page. */
function collectHydrationErrors(page: import('playwright/test').Page): string[] {
  const hydrationErrors: string[] = [];
  page.on('pageerror', (error) => {
    if (HYDRATION_ERROR.test(String(error))) hydrationErrors.push(String(error));
  });
  page.on('console', (message) => {
    if (message.type() === 'error' && HYDRATION_ERROR.test(message.text())) {
      hydrationErrors.push(message.text());
    }
  });
  return hydrationErrors;
}

test.describe('#727 day strip — US-1: markup without scripts', () => {
  // The frame a visitor sees before the app scripts connect.
  test.use({ javaScriptEnabled: false });

  test('14 unlabeled chips of the usual size, «Сегодня» underlined', async ({
    page,
  }) => {
    await page.goto('/');

    const chips = page.locator(CHIPS);
    await expect(chips).toHaveCount(14);
    await expect(chips.first()).toHaveText('');
    await expect(chips.first()).toBeDisabled();

    // An empty label keeps its line: 39 px per chip, 48 px for the strip.
    expect((await chips.first().boundingBox())?.height).toBe(39);
    expect((await page.locator(STRIP).boundingBox())?.height).toBe(48);

    // «Сегодня» is the default selection — underlined before any script runs.
    await expect(
      page.getByRole('button', { name: 'Сегодня' }),
    ).toHaveClass(/border-\[#C8503C\]/);
  });
});

test.describe('#727 day strip — US-2: browser date ≠ server date', () => {
  test('no hydration error, the chips follow the clock at the moment the scripts connect', async ({
    page,
  }) => {
    const hydrationErrors = collectHydrationErrors(page);

    // Stop the browser clock 3 days ahead of the server's real clock: the
    // server markup is built for the server's own "today".
    const browserNow = new Date(Date.now() + 3 * DAY_MS);
    await page.clock.setFixedTime(browserNow);
    await page.goto('/');

    await expect(
      page.getByRole('button', {
        name: dayChipName(browserNow.toISOString().slice(0, 10)),
      }),
    ).toBeVisible();

    // The chips are filled after hydration — a hydration error is logged
    // before that moment.
    expect(hydrationErrors).toEqual([]);
  });
});

test.describe('#727 day strip — US-3: browser zone ≠ site zone', () => {
  // The browser's clock runs a day behind the stand's date at the stopped
  // moment; the site's zone stays UTC (the stand's setting).
  test.use({ timezoneId: 'America/New_York' });

  test('the chips and the schedule request start from the site zone date, not the browser date', async ({
    page,
  }) => {
    const hydrationErrors = collectHydrationErrors(page);

    // 00:30 UTC of the stand's today = 19:30 New York of the previous day.
    const standNow = new Date(`${new Date().toISOString().slice(0, 10)}T00:30:00Z`);
    const standToday = standNow.toISOString().slice(0, 10);
    await page.clock.setFixedTime(standNow);

    const scheduleRequest = page.waitForRequest(
      (request) => request.url().includes('/public/activities?'),
    );
    await page.goto('/');

    await expect(page.getByRole('button', { name: dayChipName(standToday) })).toBeVisible();
    expect(hydrationErrors).toEqual([]);

    // The schedule window starts from the same date: under «Сегодня» the
    // visitor gets today's lessons, not yesterday's.
    const { searchParams } = new URL((await scheduleRequest).url());
    expect(searchParams.get('date_from')).toBe(standToday);
  });
});

test('#880 swiping the completion card reveals and selects the next day', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/');
  const chips = page.locator(CHIPS);
  await expect(chips.last()).toBeEnabled();

  await chips.nth(12).evaluate((chip: HTMLButtonElement) => chip.click());
  const strip = page.locator(STRIP);
  await strip.scrollIntoViewIfNeeded();
  await expect(chips.nth(12)).toBeInViewport();
  const onscreenStrip = (await strip.boundingBox())!;
  // Scroll the date strip back independently of its selection.
  await page.mouse.move(20, onscreenStrip.y + onscreenStrip.height / 2);
  await page.mouse.down();
  await page.mouse.move(345, onscreenStrip.y + onscreenStrip.height / 2, { steps: 15 });
  await page.mouse.up();
  await expect(chips.last()).not.toBeInViewport();

  const swipe = async (card: Locator, steps = 8, checkHeld?: () => Promise<void>, direction = -1) => {
    await expect(card).toHaveAttribute('data-active', 'true');
    await card.click({ trial: true });
    const box = await card.boundingBox();
    expect(box).not.toBeNull();
    const x = box!.x + box!.width * (direction < 0 ? 0.75 : 0.25);
    const y = box!.y + box!.height / 2;
    await expect.poll(() => card.evaluate((element, point) =>
      element.contains(document.elementFromPoint(point.x, point.y)), { x, y },
    )).toBe(true);
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let step = 1; step <= steps; step += 1) {
      await page.mouse.move(x + direction * step * 20, y);
      // Framer Motion processes pointer movement on animation frames.
      await page.evaluate(() => new Promise(requestAnimationFrame));
    }
    await checkHeld?.();
    await page.mouse.up();
  };

  const individual = page.getByTestId('carousel-card-custom-booking');
  await swipe(individual);
  const completion = page.getByTestId('carousel-completion-card');
  const next = page.getByRole('button', { name: /Следующий день/ });
  await expect(next).toBeVisible();
  const frame = page.getByTestId('calendar-date-frame');
  const current = chips.nth(12);
  const frameOffset = () => frame.evaluate(element =>
    element.getBoundingClientRect().left - element.parentElement!.getBoundingClientRect().left,
  );
  const checkFrameMoves = async () => {
    await expect.poll(frameOffset).toBeGreaterThan(4);
    await expect(current).toHaveAttribute('aria-pressed', 'true');
  };
  await swipe(completion, 2, async () => {
    await checkFrameMoves();
    // Hold the short drag before release so it cannot count as a flick.
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 200)));
  });
  await expect.poll(async () => Math.abs(await frameOffset())).toBeLessThan(1);
  await expect(current).toHaveAttribute('aria-pressed', 'true');

  await swipe(completion, 7, checkFrameMoves);
  await expect(chips.last()).toHaveAttribute('aria-pressed', 'true');
  await expect(chips.last()).toBeInViewport({ ratio: 0.9 });
  await expect(next).toHaveCount(0);

  await swipe(individual, 7, async () => {
    await expect.poll(frameOffset).toBeLessThan(-4);
    await expect(chips.last()).toHaveAttribute('aria-pressed', 'true');
  }, 1);
  await expect(current).toHaveAttribute('aria-pressed', 'true');
  await expect(next).toBeVisible();
});
