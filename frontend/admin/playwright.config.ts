import { defineConfig, devices } from '@playwright/test';
import path from 'path';
import { resolveAuthStatePath } from './e2e/fixtures/auth-state';
import { resolveBackendUrl } from './e2e/lib/backend-url';
import { MOBILE_VIEWPORT } from './e2e/mobile/helpers';

// ── Per-shard environment variables ────────────────────────────────────────
// When run via test-all.sh, each shard sets:
//   SHARD_ID        — 1-2 (used by globalSetup for DB path)
//   SHARD_PORT      — frontend port (3002-3003)
//   BACKEND_PORT    — backend port (8001-8002)
//   BACKEND_URL     — backend API URL for E2E factories
//   TEST_DB_PATH    — shard's SQLite DB path
//   NEXT_PUBLIC_API_URL — backend URL for browser (baked into Next.js bundle)
//
// When run standalone (not via test-all.sh), falls back to .env.test defaults.
// process.loadEnvFile does NOT override existing env vars, so shard vars win.

try {
  process.loadEnvFile(path.resolve(__dirname, '.env.test'));
} catch {
  // .env.test not found — rely on environment variables (CI)
}

// GH #387: the EARLIEST fence — refuse a bare run before the webServer even
// starts. A silent default port let bare runs piggyback a foreign stack
// (#463); both vars must be present and share one host (SameSite cookies).
// Shard/CI modes export both vars already — a no-op there.
resolveBackendUrl();

const SHARD_PORT = process.env.SHARD_PORT || '3002';

// GH #247 T14: globalSetup logs the seeded admin in and saves the session
// cookie here; the project starts authenticated. Login-flow specs opt out
// with `test.use({ storageState: { cookies: [], origins: [] } })` — a bare
// `undefined` does NOT override a project-level default.
// The filename is SHARD-SCOPED via the shared helper (same expression as
// globalSetup): parallel shards have separate DBs, and each shard's
// playwright process inherits its own SHARD_ID, so each reads its own
// token file — never a foreign-DB session.
const AUTH_STORAGE_STATE = resolveAuthStatePath();

/**
 * Playwright E2E configuration for Memo admin.
 *
 * Per-shard architecture (when run via test-all.sh):
 *   - 2 shards, each with its own Next.js (SHARD_PORT 3002-3003),
 *     FastAPI (BACKEND_PORT 8001-8002), and SQLite DB.
 *   - No cross-shard interference.
 *   - webServer finds the pre-started server via reuseExistingServer.
 *   - 2 shards instead of 5 to avoid CPU contention on 4-core machines
 *     (5 parallel Next.js dev servers caused 30s+ page loads).
 *
 * Standalone mode (manual `playwright test`):
 *   - Single Next.js on :3002, single FastAPI on :8000.
 *   - Backwards compatible with .env.test.
 *
 * Browsers are pre-installed in the Docker image.
 * Do NOT run `npx playwright install` in worktrees.
 */
// #278: pixel comparison is CI-only. The container's font stack (Debian 12)
// differs from the runner's (ubuntu-latest): every text drifts ~1% pixels,
// so local visual runs are pure environment noise (2026-10-07 measurement:
// 46/71 failed on a CI-green main commit). E2E_VISUAL=1 opts back in for
// deliberate local investigation.
const RUN_VISUAL = process.env.CI === 'true' || process.env.E2E_VISUAL === '1';
const VISUAL_SPECS = /(^|\/)(visual-regression|week-view|wave6-status-snapshots)\.spec\.ts$/;
// #808: mobile specs live in their own directory (e2e/mobile/). The two-way
// project filter below is the spec contract: desktop never runs mobile specs
// and vice versa — without it every run would execute the whole desktop set
// a second time at 390×844.

export default defineConfig({
  testDir: './e2e',
  globalSetup: require.resolve('./e2e/globalSetup'),
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  // GH #415: always emit list + HTML + JSON. Output paths are env-driven:
  // local test-all.sh runs 2 shards in PARALLEL from this same cwd and sets
  // per-shard E2E_REPORT_DIR/E2E_RESULTS_JSON so they don't overwrite each
  // other's artifacts; CI uses the defaults (one VM per job, no conflicts).
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: process.env.E2E_REPORT_DIR ?? 'playwright-report' }],
    ['json', { outputFile: process.env.E2E_RESULTS_JSON ?? 'results.json' }],
  ],
  // #278: collect visual specs only on CI (or the E2E_VISUAL investigation
  // opt-in) — see the RUN_VISUAL note above the config.
  testIgnore: RUN_VISUAL ? [] : [VISUAL_SPECS],
  // Generous timeouts — 2 Next.js dev servers on 4 cores may still be slow
  // on first compilation. 60s test timeout + 60s navigation gives headroom.
  timeout: 60_000,

  use: {
    // GH #247 T14: pages and the API must be SAME-SITE for the HttpOnly
    // SameSite=Lax memo_staff_session cookie (#584 §2.6 rename) to flow
    // (site = scheme+host, ports
    // ignored). BACKEND_URL is 127.0.0.1, so the frontend base must be
    // 127.0.0.1 too — localhost would make every API fetch cross-site
    // (cookie silently dropped) and trip the backend CSRF line.
    baseURL: `http://127.0.0.1:${SHARD_PORT}`,
    // GH #422: pin the browser timezone so date rendering (week/day views,
    // "today" highlighting) stops depending on the runner's locale — CI is
    // already UTC; local runs align with it. Visual baselines were recorded
    // in CI-UTC and do not change.
    timezoneId: 'UTC',
    trace: 'on-first-retry',
    viewport: { width: 1280, height: 720 },
    navigationTimeout: 60_000,
    actionTimeout: 15_000,
  },
  expect: {
    timeout: 10_000,
    toHaveScreenshot: {
      // Declarative invariant: hide the Next.js dev-overlay (hydration-error
      // toast) at screenshot time, in every current and future visual shot.
      stylePath: './e2e/fixtures/hide-dev-overlay.css',
    },
  },

  // Playwright validates webServer URL before running tests.
  // In per-shard mode: test-all.sh pre-starts the server, so
  // reuseExistingServer finds it. In standalone mode: Playwright
  // starts the server itself.
  //
  // IMPORTANT: In shard mode (SHARD_ID set), we skip the webServer config
  // entirely. The shard stack already has a server running on SHARD_PORT,
  // and Playwright's reuseExistingServer health check is unreliable under
  // load — it sometimes fails, causing EADDRINUSE when Playwright tries
  // to start a second Next.js on the same port.
  ...(process.env.SHARD_ID ? {} : {
    webServer: {
      command: `pnpm exec next dev -p ${SHARD_PORT}`,
      url: `http://localhost:${SHARD_PORT}`,
      reuseExistingServer: true,
      cwd: '.',
    },
  }),

  // GH #415: the desktop project + the #808 mobile project. Sharding is
  // native, via the --shard=i/N run flag (Playwright splits spec files
  // across shards deterministically). Default testMatch catches every
  // .spec.ts file (no .test.ts exists under e2e/).
  // Locally still 2 shards instead of 5 to avoid CPU contention on
  // 4-core machines (5 parallel Next.js dev servers caused 30s+ page
  // loads) — see scripts/test-all.sh.
  projects: [
    {
      name: 'e2e',
      use: { ...devices['Desktop Chrome'], storageState: AUTH_STORAGE_STATE },
      // #808 two-way filter, desktop half: never run e2e/mobile/**. A
      // project-level testIgnore OVERRIDES the top-level one inherited
      // by projects, so the visual gate (RUN_VISUAL) is re-applied here
      // explicitly — dropping it would run visual specs outside CI.
      testIgnore: RUN_VISUAL ? ['e2e/mobile/**'] : [VISUAL_SPECS, 'e2e/mobile/**'],
    },
    {
      name: 'mobile',
      testMatch: ['e2e/mobile/**/*.spec.ts'],
      // Same visual-gate semantics as desktop (the project-level
      // testIgnore above would otherwise drop VISUAL_SPECS for this
      // project, and a future mobile visual spec would silently create
      // baselines locally in Playwright's default `missing` mode).
      testIgnore: RUN_VISUAL ? [] : [VISUAL_SPECS],
      // #808 spec: Chromium 390×844 (full-screen phone size, as the PWA
      // standalone shell renders), with mobile emulation + touch. The
      // SAME globalSetup storageState as desktop — without it the
      // project silently starts unauthenticated.
      use: {
        ...devices['Desktop Chrome'],
        viewport: MOBILE_VIEWPORT,
        isMobile: true,
        hasTouch: true,
        storageState: AUTH_STORAGE_STATE,
      },
    },
  ],
});
