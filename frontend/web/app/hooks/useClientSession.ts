"use client";

import { useCallback, useEffect, useState } from "react";
import { getMyClient, updateMyClient, ApiError } from "@memo/api-client";
import type { MyClient } from "@memo/api-client";

/**
 * Client-session detection (#499): `getMyClient` decides whether a client
 * session exists — 401 means anonymous (the normal pre-login state), any
 * other failure is a transport error the caller may treat as anonymous.
 */
export type ClientSessionStatus = "checking" | "anonymous" | "authenticated" | "error";

export interface ClientSession {
  status: ClientSessionStatus;
  client: MyClient | null;
  /** Re-run the check (e.g. after an OTP login established the session). */
  refresh: () => Promise<MyClient | null>;
}

/**
 * Save the client's self-reported name into their own card (#759): a
 * STANDALONE `PUT /my/client` fired right before the booking request, so
 * the «new record» snapshot already carries the new name. Shared by both
 * booking overlays — the individual form picks it up in #761.
 *
 * Degradation by design: edge spaces are trimmed; empty/whitespace-only is
 * a silent no-op; a refused request (422 validation, 429 rate limit,
 * network) logs ONE console warning and never throws — the booking must
 * not be blocked by the name request. The session state is deliberately
 * NOT touched (no `refresh`): nothing inside an open overlay reads the
 * name back, the next open re-reads it from the server.
 */
export async function saveClientName(
  rawName: string,
  session: ClientSession,
): Promise<void> {
  const name = rawName.trim();
  if (!name) return;
  try {
    await updateMyClient({ name });
  } catch (err) {
    // The session status in the warning tells pre-login (checking) from
    // post-login (authenticated) failures apart when reading logs.
    console.warn("saveClientName: имя не сохранено", session.status, err);
  }
}

export function useClientSession(active: boolean): ClientSession {
  const [client, setClient] = useState<MyClient | null>(null);
  const [status, setStatus] = useState<ClientSessionStatus>("checking");

  const refresh = useCallback(async (): Promise<MyClient | null> => {
    setStatus("checking");
    try {
      const me = await getMyClient();
      setClient(me);
      setStatus("authenticated");
      return me;
    } catch (err) {
      setClient(null);
      if (err instanceof ApiError && err.status === 401) {
        setStatus("anonymous");
      } else {
        setStatus("error");
      }
      return null;
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    void refresh();
  }, [active, refresh]);

  return { status, client, refresh };
}
