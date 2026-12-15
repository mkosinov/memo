import { buildAppManifest } from '../lib/manifest';

// #808 PWA: serves the web app manifest at /manifest.webmanifest (dev) or
// /admin/manifest.webmanifest (prod bake — route handlers get the basePath
// automatically, unlike the file-convention <link>, which is why layout.tsx
// sets metadata.manifest explicitly). Takes no Request and uses no dynamic
// APIs, so Next 14 prerenders it statically at build — the env value is
// inlined consistently with the rest of the build.
export function GET(): Response {
  return new Response(JSON.stringify(buildAppManifest()), {
    status: 200,
    headers: { 'Content-Type': 'application/manifest+json' },
  });
}
