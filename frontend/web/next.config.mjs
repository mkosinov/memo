// App version baked into the client bundle (hamburger-menu legal line):
// an explicit build tag when passed at build time (release deploy passes
// the release tag like v0.9.2; the future stage deploy passes its stage-*
// tag), otherwise dev-<short SHA> read from git. Docker builds have no
// .git in the context and always receive the tag, so the git probe only
// ever runs for host builds.
const appVersion =
  process.env.NEXT_PUBLIC_APP_VERSION ||
  (() => {
    try {
      return `dev-${execSync('git rev-parse --short HEAD').toString().trim()}`;
    } catch {
      return 'dev';
    }
  })();

import { execSync } from 'node:child_process';

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'export',
  images: { unoptimized: true },
  // NEXT_DIST_DIR (#513): the web e2e stack compiles into its own
  // dist-e2e-<tag> dir (the admin NEXT_DIST_DIR/.next-shard-* isolation,
  // GH #264) so a parallel `next dev` (dev.sh / playground) never shares
  // build state with an e2e run. Unset → the default 'dist'.
  distDir: process.env.NEXT_DIST_DIR || 'dist',
  typescript: { tsconfigPath: process.env.NEXT_E2E_TSCONFIG || 'tsconfig.json' },
  allowedDevOrigins: ['imac.local'],
  // Inline the resolved version (static export has no runtime env). The
  // build env keeps precedence: appVersion already prefers it — this only
  // adds the dev fallback when it is unset.
  env: { NEXT_PUBLIC_APP_VERSION: appVersion },
};

export default nextConfig;
