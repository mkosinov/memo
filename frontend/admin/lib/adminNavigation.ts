/** Paths passed to the Next router must omit the configured base path. */
const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? '';

export function adminRoute(path: string): string {
  if (basePath && (path === basePath || path.startsWith(`${basePath}/`) || path.startsWith(`${basePath}?`))) {
    const route = path.slice(basePath.length);
    return route.startsWith('/') ? route : `/${route}`;
  }
  return path;
}

/** Browser navigation needs the prefix explicitly. */
export function adminBrowserPath(route: string): string {
  return `${basePath}${route}`;
}

export function currentAdminRoute(): string {
  return adminRoute(`${window.location.pathname}${window.location.search}`);
}
