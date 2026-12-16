// #808 PWA (scenario 5, machine part — generator subtask): one-shot icon
// generator for the admin PWA. Renders the existing brand mark — the white
// diamond from app/components/shared/DiamondIcon.tsx (the same glyph leads
// the public/logo-white.png wordmark) — on the brand background #004D56,
// and screenshots it via the Playwright Chromium that is ALREADY a dev
// dependency (no new deps) into the three PNGs the manifest contract needs:
//
//   app/icon.png                  192x192  purpose any      (Next file convention → <link rel="icon">)
//   app/apple-icon.png            180x180  purpose any      (Next file convention → <link rel="apple-touch-icon">)
//   public/icons/icon-maskable.png 512x512 purpose maskable (plain public/ asset referenced by app/lib/manifest.ts)
//
// The PNGs are COMMITTED assets: re-run only when the brand mark changes.
//
// Reproducibility contract (verified in app/__tests__/generate-icons.test.ts):
//   - fixed viewport = the icon size, deviceScaleFactor 1, no animations,
//     no fonts, no timestamps, no randomness → byte-identical PNGs per run
//     on the same Chromium build;
//   - maskable artwork stays inside the central 80% safe zone
//     (markScale*size/2 <= 0.4*size → markScale <= 0.8);
//   - `node scripts/generate-icons.mjs` from frontend/admin; Chromium is
//     resolved from the installed @playwright/test first, then from the
//     global Playwright cache — `playwright install` is NOT required.
import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';

// ── brand constants (exported: the unit test pins them) ─────────────────────
export const BRAND = {
  background: '#004D56',
  mark: '#FFFFFF',
  // app/components/shared/DiamondIcon.tsx — reuse, do not invent a new logo.
  diamondPath: 'M12 2L2 12l10 10 10-10L12 2z',
};

// One entry per committed PNG. markScale = diamond height as a fraction of
// the canvas; the path spans 20 of the 24 viewBox units. 0.55 fills a
// purpose:any icon; 0.45 keeps the maskable variant well inside the safe zone.
export const ICONS = [
  { size: 192, path: 'app/icon.png', purpose: 'any', markScale: 0.55 },
  { size: 180, path: 'app/apple-icon.png', purpose: 'any', markScale: 0.55 },
  { size: 512, path: 'public/icons/icon-maskable.png', purpose: 'maskable', markScale: 0.45 },
];

// ── pure rendering (exported for reuse; exercised by the real run) ───────────
export function renderIconSvg(size, markScale) {
  // Diamond occupies 20 viewBox units; scale so its drawn height is
  // exactly markScale*size, centered on the canvas.
  const k = (size * markScale) / 20;
  const c = size / 2;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" ` +
    `viewBox="0 0 ${size} ${size}">` +
    `<rect width="${size}" height="${size}" fill="${BRAND.background}"/>` +
    `<g transform="translate(${c} ${c}) scale(${k}) translate(-12 -12)">` +
    `<path d="${BRAND.diamondPath}" fill="${BRAND.mark}"/>` +
    `</g></svg>`
  );
}

// ── chromium resolution: devDep's expected build first, then the cache ──────
function resolveChromiumExecutable(chromium) {
  const expected = chromium.executablePath();
  if (fs.existsSync(expected)) return expected;
  const cacheDir = path.join(homedir(), '.cache', 'ms-playwright');
  if (!fs.existsSync(cacheDir)) {
    throw new Error(
      `Chromium not found at ${expected} and no Playwright cache at ${cacheDir} — run: pnpm exec playwright install chromium`,
    );
  }
  const candidates = fs
    .readdirSync(cacheDir)
    .filter((name) => /^chromium-\d+$/.test(name))
    .sort((a, b) => Number(a.split('-')[1]) - Number(b.split('-')[1]))
    .map((name) => path.join(cacheDir, name, 'chrome-linux64', 'chrome'))
    .filter((file) => fs.existsSync(file));
  if (candidates.length === 0) {
    throw new Error(`no chromium build found in ${cacheDir} — run: pnpm exec playwright install chromium`);
  }
  return candidates[candidates.length - 1]; // highest cached build, deterministic
}

async function main() {
  const root = path.resolve(import.meta.dirname, '..');
  const { chromium } = await import('@playwright/test');
  const executablePath = resolveChromiumExecutable(chromium);
  const browser = await chromium.launch({ executablePath });
  try {
    for (const icon of ICONS) {
      const page = await browser.newPage({
        viewport: { width: icon.size, height: icon.size },
        deviceScaleFactor: 1,
      });
      await page.setContent(
        `<!doctype html><html><head><style>*{margin:0;padding:0}</style></head>` +
          `<body>${renderIconSvg(icon.size, icon.markScale)}</body></html>`,
      );
      const outFile = path.join(root, icon.path);
      fs.mkdirSync(path.dirname(outFile), { recursive: true });
      await page.screenshot({ path: outFile, type: 'png', clip: { x: 0, y: 0, width: icon.size, height: icon.size } });
      await page.close();
      console.log(`generated ${icon.path} (${icon.size}x${icon.size}, ${icon.purpose})`);
    }
  } finally {
    await browser.close();
  }
}

const invokedDirectly = import.meta.url === pathToFileURL(process.argv[1] ?? '').href;
if (invokedDirectly) {
  await main();
}
