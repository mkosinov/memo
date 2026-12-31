"""Painting visibility and public catalog projections."""
from collections import defaultdict
from decimal import Decimal

from sqlalchemy import Select, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.models.location import Location
from src.models.photo_library import MediaImage
from src.models.shop import ShopOffer, ShopPainting, ShopPaintingPhoto
from src.schemas.common import PaginatedResponse
from src.schemas.shop_catalog import PaintingDetails, PaintingListParams, PaintingView, StudioView
from src.services.photo_library import has_preview_file


def eligible_studio(location: Location | None) -> bool:
    return bool(location and location.kind == "studio" and location.is_active and location.is_public)


async def painting_images(session: AsyncSession, offer_id: str) -> list[MediaImage]:
    return list(await session.scalars(
        select(MediaImage).join(ShopPaintingPhoto, ShopPaintingPhoto.image_id == MediaImage.id)
        .where(ShopPaintingPhoto.offer_id == offer_id)
        .order_by(ShopPaintingPhoto.position)
    ))


def usable_image(image: MediaImage) -> bool:
    return image.purpose == "painting" and image.state == "ready" and has_preview_file(image.id)


def published_paintings() -> Select[tuple[ShopOffer, ShopPainting, Location]]:
    return (
        select(ShopOffer, ShopPainting, Location)
        .join(ShopPainting, ShopPainting.offer_id == ShopOffer.id)
        .join(Location, Location.id == ShopPainting.studio_id)
        .where(
            ShopOffer.kind == "painting", ShopOffer.published.is_(True),
            Location.kind == "studio", Location.is_active.is_(True), Location.is_public.is_(True),
        )
    )


def photo_url(offer_id: str, image_id: str) -> str:
    return f"/api/v1/public/shop/paintings/{offer_id}/photos/{image_id}/file/preview"


async def list_paintings(
    session: AsyncSession, params: PaintingListParams,
) -> PaginatedResponse[PaintingView]:
    query = published_paintings()
    if params.id is not None:
        query = query.where(ShopOffer.id.in_([str(value) for value in params.id]))
    page, per_page = params.page, params.per_page
    candidates = (await session.execute(query)).all()
    needle = params.materials.strip().casefold()
    rows = [row for row in candidates if needle in row[1].materials.casefold()]
    available: dict[str, list[str]] = defaultdict(list)
    links = await session.execute(
        select(ShopPaintingPhoto.offer_id, MediaImage)
        .join(MediaImage, MediaImage.id == ShopPaintingPhoto.image_id)
        .where(ShopPaintingPhoto.offer_id.in_(query.with_only_columns(ShopOffer.id)))
        .order_by(ShopPaintingPhoto.position)
    )
    for offer_id, image in links:
        if usable_image(image):
            available[offer_id].append(photo_url(offer_id, image.id))
    visible = [row for row in rows if available.get(row[0].id)]
    # Keep the Russian letter yo next to its unaccented counterpart.
    visible.sort(key=lambda row: (row[1].title.casefold().replace("\u0451", "\u0435\u0308"), row[0].id))
    start = (page - 1) * per_page
    items = [
        PaintingView(
            id=offer.id, price_rub=offer.price_kopecks // 100, price_kopecks=offer.price_kopecks,
            details=PaintingDetails(
                title=painting.title, materials=painting.materials,
                width_cm=Decimal(painting.width_cm), height_cm=Decimal(painting.height_cm),
                sold=painting.sold, studio=StudioView(id=studio.id, title=studio.title, address=studio.address),
                photo_urls=available[offer.id],
            ),
        )
        for offer, painting, studio in visible[start:start + per_page]
    ]
    return PaginatedResponse(items=items, total=len(visible), page=page, per_page=per_page)


async def published_painting_photo(
    session: AsyncSession, offer_id: str, image_id: str,
) -> MediaImage | None:
    offer = (await session.execute(published_paintings().where(ShopOffer.id == offer_id))).first()
    if offer is None:
        return None
    image = await session.scalar(
        select(MediaImage).join(ShopPaintingPhoto, ShopPaintingPhoto.image_id == MediaImage.id)
        .where(ShopPaintingPhoto.offer_id == offer_id, MediaImage.id == image_id)
    )
    return image if image and usable_image(image) else None
