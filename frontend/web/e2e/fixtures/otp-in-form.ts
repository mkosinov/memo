/**
 * otp-in-form.ts — the SMS leg of the in-form login (GH #759 → shared by
 * GH #761): method picker → code → verify. One OTP send per call; the suite
 * shares a 20-sends-per-15-min-per-IP wire — keep the OTP dances few.
 */
import type { Page } from 'playwright/test';
import { readOtpCode } from './otp-code';

export async function verifySmsInForm(page: Page, phone: string) {
  await page.locator('[data-testid="auth-method-sms"]').click();
  await page.getByRole('button', { name: /Отправить код/i }).click();
  const code = readOtpCode(phone);
  await page.getByTestId('otp-code-input').fill(code);
  await page.getByRole('button', { name: /Подтвердить/i }).click();
}
