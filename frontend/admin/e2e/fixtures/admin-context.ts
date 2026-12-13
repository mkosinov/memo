/**
 * admin-context.ts — GH #263 T10: an ADMIN-scoped APIRequestContext for
 * master-role scenario specs.
 *
 * `useMasterSession()` swaps the whole context's storageState to the master
 * session, so the `request` fixture authenticates as the seed master
 * (m1). Foreign fixtures (чужой мастер + его активности/записи/оплаты/фото)
 * must be created as ADMIN — the master token matrix has no staff:write /
 * activities:write grants (spec D7), and foreign record/payment/photo
 * factories are scoped writes too.
 *
 * Playwright's per-test `request` fixture is BROWSER-BOUND and has no
 * `.newContext()` — the standalone module-level `request` from
 * '@playwright/test' does (same idiom as cabinet.spec.ts's anonymous
 * context). The helper opens such a context with the project-level ADMIN
 * storageState file that globalSetup logged in (#247 T14). Same-shard
 * file: the session lives in the shard's DB, so admin- and master-scoped
 * factories always hit the same backend state.
 *
 * Usage (spec scope, master session active):
 *   const admin = await adminApiContext();
 *   const foreignMaster = await createTestMaster(admin);
 *   …
 *   await admin.dispose();                    // test finally
 */
import { request as standaloneRequest, type APIRequestContext } from '@playwright/test';
import { resolveAuthStatePath } from './auth-state';
import { resolveBackendUrl } from '../lib/backend-url';

export async function adminApiContext(): Promise<APIRequestContext> {
  // GH #387: single resolver — no silent :8001 default (bare runs used to
  // piggyback a foreign shard stack). Resolved PER CALL, not at module
  // scope, so this module stays importable without the e2e env:
  // e2e/globalSetup.ts statically imports this helper, and
  // __tests__/globalSetup.diagnostic.test.ts imports globalSetup under
  // plain vitest with no BACKEND_URL/NEXT_PUBLIC_API_URL set.
  const backend = resolveBackendUrl();
  return standaloneRequest.newContext({
    baseURL: backend,
    storageState: resolveAuthStatePath(),
    extraHTTPHeaders: { Origin: backend, 'Sec-Fetch-Site': 'same-origin' },
  });
}
