import type { MyPhotoItem } from "@memo/api-client";
import type { MyPhotoCardView } from "@/app/lib/model/view/my-photos";
import { toManagedPhotoUrls } from "@/app/lib/mappers/to-gallery-vm";

/** Publication badge labels (#513 spec pins the exact wording). */
export const PHOTO_PUBLIC_LABEL = "Опубликовано";
export const PHOTO_PRIVATE_LABEL = "Не опубликовано";

/** Map the owner's photo and its publication badge for the cabinet grid. */
export function toMyPhotoCardView(raw: MyPhotoItem): MyPhotoCardView | null {
  const urls = toManagedPhotoUrls(raw, "/api/v1/my/client/photos");
  if (urls === null) return null;
  return {
    id: raw.id,
    ...urls,
    isPublic: raw.is_public,
    isPublicLabel: raw.is_public ? PHOTO_PUBLIC_LABEL : PHOTO_PRIVATE_LABEL,
  };
}
