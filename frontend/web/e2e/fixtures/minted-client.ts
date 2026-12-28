import { randomBytes, randomUUID } from 'node:crypto';
import type { Page } from 'playwright/test';
import { cleanupCallcheckData, escSql } from './callcheck';
import { queryDB } from './db-query';

/** Mint a live CLIENT-audience login DIRECTLY in the test DB (the
 * backend suite's `_client_session` pattern): passwordless user + linked
 * card + session row, cookie set on the page's context. ZERO OTP sends —
 * the suite shares one 20-sends-per-15-min-per-IP wire (auth/service.py
 * §4.1) and a fresh OTP dance per test trips it near the suite's tail
 * (the US-4 429 lesson). The minted login is indistinguishable from an
 * OTP login for every route the #759 flow touches (the resolver checks
 * audience + active user + the card link). */
export async function mintClientLogin(
  page: Page,
  phone: string,
  cardName: string,
): Promise<string> {
  const userId = randomUUID();
  const cardId = randomBytes(16).toString('hex');
  const token = randomBytes(32).toString('base64url');
  queryDB(
    `INSERT INTO users (id, phone, password_hash, role, ` +
      `email_is_confirmed, phone_is_confirmed, is_active, created_at, updated_at) ` +
      `VALUES ('${userId}', '${escSql(phone)}', NULL, NULL, 0, 1, 1, ` +
      `datetime('now'), datetime('now'))`,
  );
  queryDB(
    `INSERT INTO clients (id, name, phone, user_id, is_active, created_at, updated_at) ` +
      `VALUES ('${cardId}', '${escSql(cardName)}', '${escSql(phone)}', '${userId}', 1, ` +
      `datetime('now'), datetime('now'))`,
  );
  queryDB(
    `INSERT INTO sessions (token, user_id, audience, created_at, ` +
      `last_extended_at, idle_deadline, absolute_deadline) VALUES ` +
      `('${token}', '${userId}', 'client', datetime('now'), datetime('now'), ` +
      `datetime('now', '+6 days'), datetime('now', '+29 days'))`,
  );
  await page.context().addCookies([
    {
      name: 'memo_client_session',
      value: token,
      domain: '127.0.0.1',
      path: '/',
      httpOnly: true,
      secure: false,
      sameSite: 'Lax',
    },
  ]);
  return token;
}

/** Remove the minted login rows (the session token first). */
export function cleanupMintedLogin(phone: string, token: string): void {
  queryDB(`DELETE FROM sessions WHERE token = '${token}'`);
  cleanupCallcheckData(phone);
}
