export interface GalleryPhotoView {
  id: string;
  /** Managed preview or allowlisted legacy filename. */
  url: string;
  largeUrl?: string;
  /** Tag titles joined with " · "; empty when the photo has no tags. */
  caption: string;
}
