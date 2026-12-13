// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

vi.mock('../e2e/fixtures/sqlite-exec', () => ({
  sqliteExecWithRetry: vi.fn(),
}));
vi.mock('../e2e/fixtures/warmup-routes', () => ({ WARMUP_ROUTES: [] }));
// GH #247 T14: globalSetup logs the seeded admin in via Playwright's
// request API after the diagnostics. Stub the request context so the
// happy-path tests can complete without a live backend.
// GH #263 T8: a SECOND login (the demo master, +79990000002) was added —
// the stub is role-aware per the phone in the POST body, otherwise the
// master login's role assertion aborts the run.
// GH #765: the REAL adminApiContext() (fixtures/admin-context.ts) runs
// under vitest here — its backend URL resolves per call (no import-time
// env needed) and its `standaloneRequest.newContext` lands on this mock,
// so the #152 staff probe rides it via `staff.get(...)`. The `get` handle
// is exposed through vi.hoisted so each test programs its own response.
const { staffGetMock } = vi.hoisted(() => ({
  staffGetMock: vi.fn(),
}));
vi.mock('@playwright/test', () => ({
  request: {
    newContext: vi.fn(async () => ({
      get: staffGetMock,
      post: vi.fn(async (_url: string, opts?: { data?: { phone?: string } }) => {
        const role = opts?.data?.phone === '+79990000002' ? 'master' : 'admin';
        return {
          ok: () => true,
          json: async () => ({ user: { role } }),
        };
      }),
      storageState: vi.fn(async () => ({ cookies: [], origins: [] })),
      dispose: vi.fn(async () => undefined),
    })),
  },
}));

import { sqliteExecWithRetry } from '../e2e/fixtures/sqlite-exec';
import globalSetupFunc from '../e2e/globalSetup';

// GH #310: globalSetup now (1) boot-applies the canon file, (2) sanity-checks
// it against the schema, (3) runs the #152 checks. The mocks below feed that
// call sequence:
//   sqlite call #1 — canon application (.read) — returns ''
//   sqlite call #2 — schema table list for the canon sanity — returns the
//                    tables the fake canon below "covers"
//   sqlite call #3 — #152 seeded-volume check — per test: a JSON row
//                    ({activities,records,visits,payments}) below the
//                    thresholds (missing-seed test) or the full seed volume
// The canon file itself is a REAL temp file (TEST_DB_PATH-based, SHARD_ID
// unset), so resetToSeed()'s existence check and the sanity read succeed.
describe('globalSetup #152 diagnostics', () => {
  let tmpDir: string;

  beforeEach(() => {
    vi.mocked(sqliteExecWithRetry).mockReset();
    staffGetMock.mockReset();
    // Avoid polluting env between tests; a TEST_DB_PATH (no SHARD_ID) keeps
    // the canon path inside our temp dir instead of <repo>/backend.
    vi.stubEnv('SHARD_PORT', '3003');
    vi.stubEnv('BACKEND_PORT', '8002');
    delete process.env.SHARD_ID;
    // GH #387: globalSetup resolves the backend base via the backend-url
    // guard — both URL vars must be present with the same host, else the
    // run dies at the guard instead of reaching the diagnostics under test.
    vi.stubEnv('BACKEND_URL', 'http://127.0.0.1:8001');
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'http://127.0.0.1:8001');

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'globalsetup-diag-'));
    const dbPath = path.join(tmpDir, 'test_memo_diag.db');
    process.env.TEST_DB_PATH = dbPath;
    fs.writeFileSync(
      `${dbPath}.canon.sql`,
      '-- fake canon (GH #310 unit fixture)\n' +
        'PRAGMA busy_timeout=5000;\nPRAGMA foreign_keys=OFF;\nBEGIN IMMEDIATE;\n' +
        'DELETE FROM "activities";\nDELETE FROM "records";\n' +
        'INSERT INTO "records" ("id") VALUES (\'r1\');\nCOMMIT;\n',
    );

    // Silence console
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete process.env.TEST_DB_PATH;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('throws when seed rows are missing (manual-run bypass)', async () => {
    vi.mocked(sqliteExecWithRetry)
      .mockReturnValueOnce('') // canon application (.read)
      .mockReturnValueOnce('activities\nrecords') // schema tables for sanity
      .mockReturnValueOnce('[{"activities":10,"records":0,"visits":0,"payments":0}]'); // seeded volume → below thresholds → missing

    await expect(globalSetupFunc()).rejects.toThrow(/Seed data is missing/);
  });

  it('throws when seed reference-week activities API returns empty', async () => {
    vi.mocked(sqliteExecWithRetry)
      .mockReturnValueOnce('')
      .mockReturnValueOnce('activities\nrecords')
      .mockReturnValueOnce('[{"activities":55,"records":6,"visits":10,"payments":6}]'); // seeded volume present
    // #765: the probe rides the mocked staff request context (`staff.get`),
    // not globalThis.fetch.
    staffGetMock.mockResolvedValueOnce({
      ok: () => true,
      json: async () => [],
    });

    await expect(globalSetupFunc()).rejects.toThrow(/no activities for the seed reference week/i);
    expect(staffGetMock).toHaveBeenCalled();
  });

  it('passes when seed rows present and activities API non-empty', async () => {
    vi.mocked(sqliteExecWithRetry)
      .mockReturnValueOnce('')
      .mockReturnValueOnce('activities\nrecords')
      .mockReturnValueOnce('[{"activities":55,"records":6,"visits":10,"payments":6}]');
    staffGetMock.mockResolvedValueOnce({
      ok: () => true,
      json: async () => [{ id: 'ev_0' }],
    });

    await expect(globalSetupFunc()).resolves.toBeUndefined();
  });

  it('uses BACKEND_URL (not SHARD_PORT) for the activities API call (bug from PR #153 CI red)', async () => {
    // Setup env like CI: backend on :8002, frontend on :3003 (SHARD_PORT).
    vi.stubEnv('BACKEND_URL', 'http://127.0.0.1:8002');
    vi.stubEnv('SHARD_PORT', '3003');      // frontend — must NOT end up in the URL

    vi.mocked(sqliteExecWithRetry)
      .mockReturnValueOnce('')
      .mockReturnValueOnce('activities\nrecords')
      .mockReturnValueOnce('[{"activities":55,"records":6,"visits":10,"payments":6}]');
    staffGetMock.mockResolvedValueOnce({
      ok: () => true,
      json: async () => [{ id: 'ev_0' }],
    });

    await globalSetupFunc();

    expect(staffGetMock).toHaveBeenCalledTimes(1);
    const calledUrl = staffGetMock.mock.calls[0][0];
    // Must point at BACKEND_URL (backend 8002), NOT SHARD_PORT (frontend 3003)
    expect(String(calledUrl)).toContain('8002');
    expect(String(calledUrl)).not.toContain('3003');
  });

  it('throws a clear #310 diagnostic when the canon does not cover a schema table', async () => {
    // Sanity check: the fake canon covers activities+records, but the schema
    // (mocked) also has "clients" — the mismatch must fail loud and early.
    vi.mocked(sqliteExecWithRetry)
      .mockReturnValueOnce('')
      .mockReturnValueOnce('activities\nrecords\nclients');

    await expect(globalSetupFunc()).rejects.toThrow(/does not cover schema table\(s\): clients/);
  });
});
