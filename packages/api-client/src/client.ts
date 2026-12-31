import { z } from 'zod';
import type { DependencyNode } from './schemas';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || (typeof window !== 'undefined' ? `http://${window.location.hostname}:8000` : 'http://localhost:8000');

/**
 * Resolve an API route against the active base (GH #616).
 *
 * A RELATIVE base (production bake: NEXT_PUBLIC_API_URL='/api') is the
 * same-origin mount point: the host nginx (#617) proxies '/api' to the
 * backend WITHOUT path rewriting, and backend routes already live under
 * '/api/v1/…' — so a path carrying the base prefix must keep it exactly
 * once, never doubled. Absolute bases (dev fallback, e2e pins) keep plain
 * concatenation, with a trailing base slash tolerated.
 */
export function resolveApiUrl(base: string, path: string): string {
  const b = base.replace(/\/+$/, '');
  if (b !== '' && (path === b || path.startsWith(`${b}/`))) return path;
  return `${b}${path.startsWith('/') || b === '' ? '' : '/'}${path}`;
}

/** Resolve an application API path using the configured backend. */
export function toApiUrl(path: string): string {
  return resolveApiUrl(API_BASE, path);
}

/** SSE endpoint (GH #239 spec §4.2) — consumed via EventSource by the admin app. */
export const eventsUrl = resolveApiUrl(API_BASE, '/api/v1/events');

// Per-tab identity (GH #239 spec §2.4/§4.2): one uuid per browser tab
// (regenerated on reload) — the admin compares it against event.origin to
// keep its own changes silent. Mutating requests carry it as X-Memo-Tab-Id.
const tabId = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : String(Math.random());
export const getTabId = (): string => tabId;

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
    /** 409 dry-run dependency tree (GH #207 §5) — present only on DELETE conflicts. */
    public dependencies?: DependencyNode[],
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

// Unauthorized handler (GH #247 spec §4.1): module-level registration so the
// shared client stays framework-neutral — the admin registers a login
// redirect; frontend/web registers nothing. Invoked once per 401 response,
// except for /auth/* calls (guest checks / wrong password are normal flow).
type UnauthorizedHandler = () => void;
let unauthorizedHandler: UnauthorizedHandler | null = null;

export function setUnauthorizedHandler(fn: UnauthorizedHandler | null): void {
  unauthorizedHandler = fn;
}

function isAuthPath(path: string): boolean {
  return path.startsWith('/api/v1/auth/');
}

// The whoami exception (#584 spec §5) — POINT-SIZED: GET + the EXACT path
// /api/v1/my. A 401 there is the guest bootstrap probe (getMyWhoami
// resolves it to null), part of normal flow — never a redirect trigger.
// Deliberately NOT a /my prefix: an expired session on the branch paths
// (/my/master, /my/admin, /my/client/*) must keep redirecting to login.
function isWhoamiProbe(path: string, method: string | undefined): boolean {
  return path === '/api/v1/my' && (method === undefined || method === 'GET');
}

// Request ceilings (GH #330): JSON round-trips get 30s; FormData uploads
// (GH #262 portraits) get 120s for slow mobile uplinks. Shared by admin and
// web — the single client is the single point of enforcement.
const REQUEST_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 120_000;

export async function apiResponse(path: string, options?: RequestInit): Promise<Response> {
  const method = options?.method;
  const headers: Record<string, string> = {
    // FormData bodies (GH #262 portrait upload) must NOT carry a hand-set
    // Content-Type — only the browser knows the multipart boundary.
    ...(options?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
    ...(options?.headers as Record<string, string>),
  };
  // Mutating requests only (spec §3.3): GETs never announce tab identity.
  if (method !== undefined && method !== 'GET') headers['X-Memo-Tab-Id'] = tabId;

  const res = await fetch(resolveApiUrl(API_BASE, path), {
    ...options,
    headers,
    // Cookie sessions (GH #247 spec §4.1): the session cookies
    // (memo_staff_session / memo_client_session, #584) ride along on every
    // request so the backend can resolve the session user.
    credentials: 'include',
    // AFTER the spread on purpose: a caller's explicit signal must never be
    // overridden by the timeout ceiling (GH #330).
    signal: options?.signal ?? AbortSignal.timeout(
      options?.body instanceof FormData ? UPLOAD_TIMEOUT_MS : REQUEST_TIMEOUT_MS,
    ),
  });

  if (!res.ok) {
    let code: string | undefined;
    let dependencies: DependencyNode[] | undefined;
    let message = `API error: ${res.status} ${res.statusText}`;

    // Try to read structured error from body
    try {
      const body = await res.json() as { detail?: unknown; dependencies?: unknown };
      const detail = body?.detail;

      if (typeof detail === 'object' && detail !== null) {
        // New style: {detail: {code, message}}
        if ('code' in detail && 'message' in detail) {
          code = String((detail as { code: unknown }).code);
          message = String((detail as { message: unknown }).message);
        }
        // Validation: {detail: [{loc, msg, type}]}
        else if (Array.isArray(detail) && detail.length > 0) {
          const first = detail[0] as { msg?: string };
          if (first?.msg) {
            message = first.msg.replace(/^Value error, /, '');
            // No code for validation (frontend maps 422 → VALIDATION_ERROR)
          }
        }
      } else if (typeof detail === 'string') {
        // Legacy: {detail: "string"} — pre-refactor, still possible
        message = detail;
      }

      // 409 dry-run dependency tree (GH #207 §5) — {detail, dependencies: [...]}.
      // Carried up so the delete dialog can render the tree without re-parsing.
      if (Array.isArray(body?.dependencies)) {
        dependencies = body.dependencies as DependencyNode[];
      }
    } catch {
      // Body not JSON or empty; use default message
    }

    // Session expiry mid-work (GH #247 spec §4.1): hand the registered handler
    // a chance to react (the admin redirects to /login) — /auth/* 401s and
    // the GET /api/v1/my whoami probe (#584 spec §5) are part of normal flow
    // and never trigger it. Handler failures are ignored: the original 401
    // ApiError must always be the one the caller sees.
    if (
      res.status === 401 &&
      unauthorizedHandler !== null &&
      !isAuthPath(path) &&
      !isWhoamiProbe(path, method)
    ) {
      try {
        unauthorizedHandler();
      } catch {
        // Handler (e.g. login redirect) failed — fall through to the ApiError
      }
    }

    throw new ApiError(res.status, message, code, dependencies);
  }

  return res;
}

async function api<T>(path: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>, options?: RequestInit): Promise<T> {
  const res = await apiResponse(path, options);
  // Handle 204 No Content (e.g. DELETE responses)
  if (res.status === 204) {
    return undefined as T;
  }

  const data = await res.json();
  return schema.parse(data);
}

export { api };
