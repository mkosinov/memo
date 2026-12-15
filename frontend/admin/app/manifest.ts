import { MetadataRoute } from 'next';

// #808 PWA (scenario 5 machine part): web app manifest for the admin.
// NEXT_PUBLIC_BASE_PATH is inlined at build time — this route is generated
// statically during `next build`, which matches the prod bake (basePath is a
// build arg of the same image: one build = one consistent set of values).
// The '' fallback is dev-only, where there is no prefix. Every URL field
// (start_url, scope, icon srcs) MUST carry the prefix when the env is set:
// manifest URLs resolve against the ORIGIN, not against the manifest URL,
// so a bare /icon.png would 404 under the /admin basePath.
//
// Icon paths are a contract with scripts/generate-icons.mjs (#808 subtask 2):
// app/icon.png (192x192) + app/apple-icon.png (180x180) via the file
// convention (basePath applied by Next automatically), and the maskable
// variant as a plain public/ asset (public/icons/icon-maskable.png, 512x512).
export default function manifest(): MetadataRoute.Manifest {
  const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? '';

  return {
    name: 'Memo админка',
    short_name: 'Memo',
    display: 'standalone',
    background_color: '#004D56',
    theme_color: '#004D56',
    start_url: `${basePath}/`,
    scope: `${basePath}/`,
    icons: [
      { src: `${basePath}/icon.png`, sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: `${basePath}/apple-icon.png`, sizes: '180x180', type: 'image/png', purpose: 'any' },
      { src: `${basePath}/icons/icon-maskable.png`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
