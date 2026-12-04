export interface GuestPhoto {
  url: string;
  /** Tag titles joined with " · "; empty when the photo has no tags. */
  caption: string;
}

/** What the band says while there are no photos to show (GH #694). */
export type GuestGalleryEmptyState = 'empty' | 'loading' | 'error';

const EMPTY_STATE_TEXT: Record<GuestGalleryEmptyState, string> = {
  empty: 'Скоро здесь будут фотографии с наших мастер-классов',
  loading: 'Загружаем фото…',
  error: 'Ошибка загрузки фотографий…',
};

/** A successful answer in effect wins over any later loading or failed refresh. */
export function toGalleryEmptyState(loaded: boolean, loading: boolean): GuestGalleryEmptyState {
  if (loaded) return 'empty';
  return loading ? 'loading' : 'error';
}

export interface GuestGalleryProps {
  photos: GuestPhoto[];
  /** Message of the band when `photos` is empty; ignored otherwise. */
  emptyState?: GuestGalleryEmptyState;
  onPhotoClick?: (photo: GuestPhoto) => void;
}

/** The section is never hidden (GH #694, owner's decision 04.12): the home
 * page layout counts on the gallery's height. With photos — the strip; without
 * — a band of the strip's exact height. */
export function GuestGallery({ photos, emptyState = 'empty', onPhotoClick }: GuestGalleryProps) {
  if (photos.length === 0) {
    return (
      <section className="py-1 px-4" data-testid="guest-gallery">
        <div
          className="h-32 rounded-2xl bg-[#F4F4F6] border border-dashed border-line shadow-lg flex items-center justify-center px-4"
          data-testid="guest-gallery-placeholder"
        >
          <p role="status" className="text-ink-mid text-center text-sm">
            {EMPTY_STATE_TEXT[emptyState]}
          </p>
        </div>
      </section>
    );
  }

  return (
    <section className="py-1 px-4" data-testid="guest-gallery">
      <div className="flex gap-3 overflow-x-auto no-scrollbar">
        {photos.map((photo, index) => (
          <div
            key={index}
            className="relative w-32 h-32 flex-shrink-0 rounded-lg overflow-hidden cursor-pointer"
            onClick={() => onPhotoClick?.(photo)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onPhotoClick?.(photo);
              }
            }}
          >
            <img
              src={photo.url}
              alt={photo.caption ? `Guest photo — ${photo.caption}` : "Guest photo"}
              className="w-full h-full object-cover rounded-lg"
            />
            {photo.caption && (
              <span
                data-testid="guest-gallery-caption"
                className="absolute bottom-1 left-1 bg-black/50 text-white text-xs px-2 py-0.5 rounded-full"
              >
                {photo.caption}
              </span>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

export default GuestGallery;
