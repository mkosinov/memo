import { expect, test } from '@playwright/test';

// Temporary probe for GH #652 — lives ONLY on the probe branch.
// 'always red' proves the job goes red and uploads its report;
// 'flaky on purpose' proves the strict flake gate: a test that passes only
// on retry makes the job red (decision of 2026-12-03, inherited from #415).
test('probe #652: always red', async () => {
  expect(1).toBe(2);
});

test('probe #652: flaky on purpose', async ({ browserName }, testInfo) => {
  if (testInfo.retry === 0) expect(browserName).toBe('webkit');
});
