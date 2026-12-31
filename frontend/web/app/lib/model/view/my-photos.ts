/** One photo card on «Мои фото» (#513). */
export interface MyPhotoCardView {
  id: string;
  /** Managed preview or allowlisted legacy filename. */
  url: string;
  largeUrl?: string;
  /** Raw publication flag — drives the badge tint. */
  isPublic: boolean;
  /** «Опубликовано» / «Не опубликовано». */
  isPublicLabel: string;
}
