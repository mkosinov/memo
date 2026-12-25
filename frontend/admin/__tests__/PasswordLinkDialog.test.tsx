/**
 * Tests for assemblePasswordLinkUrl — the handover URL assembly of the
 * password-link dialog (GH #348 spec §5). Pins the basePath prefix: the
 * prod bake serves the admin SPA under `/admin` (NEXT_PUBLIC_BASE_PATH),
 * and a bare `window.location.origin` link landed outside the SPA
 * (https://…ru/password-setup → 404 on the public site host).
 */
import { describe, it, expect } from 'vitest';
import { assemblePasswordLinkUrl } from '../app/(main)/staff/components/PasswordLinkDialog';

describe('assemblePasswordLinkUrl — basePath prefix', () => {
  it('prefixes the prod basePath `/admin` after the origin', () => {
    process.env.NEXT_PUBLIC_BASE_PATH = '/admin';
    try {
      expect(assemblePasswordLinkUrl('tok-1')).toBe(
        `${window.location.origin}/admin/password-setup#token=tok-1`,
      );
    } finally {
      delete process.env.NEXT_PUBLIC_BASE_PATH;
    }
  });

  it('stays origin-rooted without basePath (dev/e2e)', () => {
    expect(assemblePasswordLinkUrl('tok-2')).toBe(
      `${window.location.origin}/password-setup#token=tok-2`,
    );
  });
});
