import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// #262 §5.4 — pre-hydration bootstrap. The root layout must carry an inline
// <script> in <head> that reads localStorage["memo-theme"] and sets
// document.documentElement.dataset.theme BEFORE React hydrates, so a dark-theme
// reload shows no light flash. Asserting the source string keeps this a pure
// unit check (no server-render of the whole Providers tree).
const layoutSource = readFileSync(
  join(__dirname, '..', 'app', 'layout.tsx'),
  'utf-8',
);

describe('app/layout.tsx theme bootstrap (#262 §5.4)', () => {
  it('contains an inline dangerouslySetInnerHTML script', () => {
    expect(layoutSource).toContain('dangerouslySetInnerHTML');
    expect(layoutSource).toMatch(/<script/);
  });

  it('places the bootstrap script inside <head>', () => {
    const headOpen = layoutSource.indexOf('<head>');
    const headClose = layoutSource.indexOf('</head>');
    const scriptPos = layoutSource.indexOf('dangerouslySetInnerHTML');
    expect(headOpen).toBeGreaterThan(-1);
    expect(headClose).toBeGreaterThan(headOpen);
    expect(scriptPos).toBeGreaterThan(headOpen);
    expect(scriptPos).toBeLessThan(headClose);
  });

  it('reads the same localStorage key "memo-theme"', () => {
    expect(layoutSource).toContain('memo-theme');
  });

  it('sets data-theme from localStorage in the script source', () => {
    expect(layoutSource).toMatch(/documentElement\.(dataset\.theme|setAttribute\(\s*['"]data-theme['"])/);
    expect(layoutSource).toMatch(/localStorage/);
  });
});

// #808 (mobile admin PWA): the root layout must export the Next.js `viewport`
// — device-width + scale 1 + viewportFit cover so env(safe-area-inset-*) is
// non-zero on iOS notch devices, and the brand themeColor for the browser UI.
// Source-string assertions per the file's convention: a static export cannot
// be rendered through the Next metadata pipeline in jsdom.
describe('app/layout.tsx mobile viewport export (#808)', () => {
  it('exports a Next.js viewport: device-width, initialScale 1, viewportFit cover', () => {
    expect(layoutSource).toMatch(/export const viewport:\s*Viewport\b/);
    expect(layoutSource).toMatch(/width:\s*'device-width'/);
    expect(layoutSource).toMatch(/initialScale:\s*1\b/);
    expect(layoutSource).toMatch(/viewportFit:\s*'cover'/);
  });

  it('carries the brand theme color #004D56', () => {
    expect(layoutSource).toMatch(/themeColor:\s*'#004D56'/);
  });
});
