import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

import { BRAND, ICONS } from '../../scripts/generate-icons.mjs';

// #808 PWA (scenario 5, machine part — generator subtask): the icon generator
// is a one-shot script, but its CONFIG is a contract with two consumers:
//   1. app/lib/manifest.ts (served by app/manifest.webmanifest/route.ts) —
//      icon srcs/sizes/purpose must match exactly (the
//      manifest unit test pins the manifest side; this pins the generator side).
//   2. Task-3 e2e — asserts HTTP 200 on the icon URLs, so the COMMITTED files
//      must exist with the exact PNG dimensions the manifest declares.
// Pure binary assets are exempt from test-first; the config and the committed
// artifacts' headers are not.

function pngHeaderSize(file: string): { width: number; height: number } {
  const buf = fs.readFileSync(file);
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  expect(buf.subarray(0, 8).equals(signature), `${file} is not a PNG`).toBe(true);
  expect(buf.subarray(12, 16).toString('ascii'), `${file} first chunk is not IHDR`).toBe('IHDR');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

describe('scripts/generate-icons.mjs — icon contract', () => {
  it('produces exactly the icon set the manifest builder declares (app/lib/manifest.ts: paths, sizes, purpose)', () => {
    expect(ICONS).toEqual([
      { size: 192, path: 'app/icon.png', purpose: 'any', markScale: expect.any(Number) },
      { size: 180, path: 'app/apple-icon.png', purpose: 'any', markScale: expect.any(Number) },
      { size: 512, path: 'public/icons/icon-maskable.png', purpose: 'maskable', markScale: expect.any(Number) },
    ]);
  });

  it('keeps the maskable artwork inside the central 80% safe zone', () => {
    // Web app manifest maskable guidance: content must fit the central circle
    // of radius 40% of the canvas. The diamond mark is height markScale*size,
    // so its half-diagonal (the extreme point) is markScale*size/2 from center:
    // markScale <= 0.8 keeps it inside the safe zone.
    const maskable = ICONS.find((icon) => icon.purpose === 'maskable');
    expect(maskable).toBeDefined();
    expect(maskable!.markScale).toBeLessThanOrEqual(0.8);
    expect(maskable!.size).toBe(512);
  });

  it('renders the existing brand mark (DiamondIcon path) on the brand color', () => {
    expect(BRAND.background).toBe('#004D56');
    expect(BRAND.mark).toBe('#FFFFFF');
    // app/components/shared/DiamondIcon.tsx — reuse, do not invent a new logo.
    expect(BRAND.diamondPath).toBe('M12 2L2 12l10 10 10-10L12 2z');
  });

  it('committed PNGs exist with exactly the declared dimensions', () => {
    const root = path.resolve(__dirname, '../..');
    for (const icon of ICONS) {
      const file = path.join(root, icon.path);
      expect(fs.existsSync(file), `${icon.path} is not committed — run node scripts/generate-icons.mjs`).toBe(true);
      const { width, height } = pngHeaderSize(file);
      expect(`${width}x${height}`).toBe(`${icon.size}x${icon.size}`);
    }
  });
});
