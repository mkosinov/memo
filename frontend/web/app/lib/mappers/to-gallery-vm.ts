import { toApiUrl, type PhotoPublicResponse } from '@memo/api-client';
import type { GalleryPhotoView } from '@/app/lib/model/view/gallery';

/** URL allowlist (GH #479, #517): the value is normalized BEFORE the checks —
 * outer whitespace trimmed, control chars removed — then same-origin paths
 * (absolute or relative) and full http(s) URLs render; everything else —
 * foreign schemes (javascript:, data:), protocol-relative foreign hosts,
 * empty strings — is dropped from the gallery. Normalize-first also catches
 * glued forms: "ja<ctrl>vascript:" collapses into a scheme the check rejects.
 * Exported for the «Мои фото» mapper (#513): the cabinet grid renders by the
 * SAME mechanism, so it shares one allowlist — no per-screen drift.
 * The gallery mapper below is typed by the public schema #493
 * (PhotoPublicResponse) — tags are plain title strings. */
export function toAllowedUrl(filename: string): string | null {
  const candidate = filename.replace(/[\x00-\x1f\x7f]/g, '').trim();
  if (/^https?:\/\//i.test(candidate)) return candidate;
  if (candidate.startsWith('//')) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(candidate)) return null;
  return candidate.length > 0 ? candidate : null;
}

/** Managed variants are relative paths for the exact photo and audience. */
export function toManagedPhotoUrls(
  photo: Pick<PhotoPublicResponse, 'id' | 'filename' | 'preview_url' | 'large_url'>,
  routePrefix: string,
): { url: string; largeUrl?: string } | null {
  if (photo.preview_url == null && photo.large_url == null) {
    const url = toAllowedUrl(photo.filename);
    return url === null ? null : { url };
  }

  if (!/^[a-zA-Z0-9_-]+$/.test(photo.id)) return null;
  const fileRoute = `${routePrefix}/${photo.id}/file`;
  const previewPath = `${fileRoute}/preview`;
  const largePath = `${fileRoute}/large`;
  if (photo.preview_url !== previewPath) return null;
  const url = toApiUrl(previewPath);
  return photo.large_url === largePath ? { url, largeUrl: toApiUrl(largePath) } : { url };
}

export function toGalleryPhotoView(raw: PhotoPublicResponse): GalleryPhotoView | null {
  const urls = toManagedPhotoUrls(raw, '/api/v1/public/photos');
  if (urls === null) return null;
  return { id: raw.id, ...urls, caption: raw.tags.join(' · ') };
}
