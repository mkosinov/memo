"""Administrator catalog writes."""
from typing import Annotated, Literal, cast
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import delete, func, select, update

from src.auth.permissions import require_admin, verify_fetch_metadata
from src.db import SessionDep
from src.models.location import Location
from src.models.payroll import PayrollClaim
from src.models.photo_library import MediaImage
from src.models.shop import ShopOffer, ShopPainting, ShopPaintingPhoto
from src.models.staff import Staff
from src.schemas.common import PaginatedResponse
from src.schemas.shop_catalog import (
    AdminOfferView,
    CertificateCreate,
    OfferCreate,
    OfferPatch,
    ShopOfferListParams,
)
from src.services.shop_catalog import eligible_studio, painting_images, usable_image
from src.util.utc import utc_now

router = APIRouter(tags=["shop"], dependencies=[Depends(require_admin)])
WRITE = [Depends(verify_fetch_metadata)]
PAINTING_FIELDS = {"title", "materials", "width_cm", "height_cm", "studio_id", "photo_ids", "sold", "sale_author_id"}


def catalog_error(status: int, code: str, **details: int) -> HTTPException:
    return HTTPException(status, detail={"code": code, "message": code, **details})


async def studio_or_error(session: SessionDep, studio_id: str) -> Location:
    studio = await session.get(Location, studio_id)
    if studio is None or not eligible_studio(studio):
        raise catalog_error(422, "painting_studio_unavailable")
    return studio


async def replace_photos(session: SessionDep, offer_id: str, ids: list[str]) -> None:
    if len(set(ids)) != len(ids):
        raise catalog_error(422, "invalid_painting_photos")
    images = list(await session.scalars(select(MediaImage).where(MediaImage.id.in_(ids))))
    if len(images) != len(ids) or any(
        not usable_image(image)
        for image in images
    ):
        raise catalog_error(422, "invalid_painting_photos")
    await session.execute(delete(ShopPaintingPhoto).where(ShopPaintingPhoto.offer_id == offer_id))
    session.add_all(
        ShopPaintingPhoto(offer_id=offer_id, image_id=image_id, position=position)
        for position, image_id in enumerate(ids)
    )


async def admin_view(session: SessionDep, offer: ShopOffer) -> AdminOfferView:
    view = AdminOfferView(
        id=offer.id, kind=cast("Literal['certificate', 'painting']", offer.kind),
        price_rub=offer.price_kopecks // 100, nominal_rub=offer.nominal_rub,
        published=offer.published, revision=offer.revision,
    )
    painting = await session.get(ShopPainting, offer.id)
    if painting is None:
        return view
    studio = await session.get(Location, painting.studio_id)
    images = await painting_images(session, offer.id)
    reason = None
    if offer.published:
        if not eligible_studio(studio):
            reason = "painting_studio_unavailable"
        elif not any(map(usable_image, images)):
            reason = "painting_photo_required"
    return AdminOfferView.model_validate({
        **view.model_dump(), "title": painting.title, "materials": painting.materials,
        "width_cm": painting.width_cm, "height_cm": painting.height_cm,
        "sold": painting.sold, "sale_author_id": painting.sale_author_id, "studio_id": painting.studio_id,
        "studio_title": studio.title if studio else None,
        "photo_ids": [image.id for image in images], "exclusion_reason": reason,
    })


@router.get("/offers")
async def list_offers(
    session: SessionDep, params: Annotated[ShopOfferListParams, Query()],
) -> PaginatedResponse[AdminOfferView]:
    query = select(ShopOffer).where(ShopOffer.kind.in_(("painting", "certificate")))
    if params.id is not None:
        query = query.where(ShopOffer.id.in_([str(value) for value in params.id]))
    page, per_page = params.page, params.per_page
    total = await session.scalar(select(func.count()).select_from(query.subquery()))
    offers = await session.scalars(
        query.order_by(ShopOffer.kind, ShopOffer.id).offset((page - 1) * per_page).limit(per_page)
    )
    return PaginatedResponse(
        items=[await admin_view(session, offer) for offer in offers],
        total=total or 0, page=page, per_page=per_page,
    )


@router.post("/offers", status_code=201, dependencies=WRITE)
async def create_offer(session: SessionDep, data: OfferCreate) -> AdminOfferView:
    offer = ShopOffer(
        kind=data.kind, price_kopecks=data.price_rub * 100,
        nominal_rub=data.nominal_rub if isinstance(data, CertificateCreate) else None,
        published=False,
    )
    session.add(offer)
    await session.flush()
    if not isinstance(data, CertificateCreate):
        studio = await studio_or_error(session, str(data.studio_id))
        session.add(ShopPainting(
            offer_id=offer.id, title=data.title, materials=data.materials,
            width_cm=str(data.width_cm), height_cm=str(data.height_cm), studio_id=studio.id,
        ))
        await session.flush()
        await replace_photos(session, offer.id, [str(value) for value in data.photo_ids])
        await session.flush()
    return await admin_view(session, offer)


@router.patch("/offers/{offer_id}", dependencies=WRITE)
async def patch_offer(session: SessionDep, offer_id: UUID, data: OfferPatch) -> AdminOfferView:
    values = data.model_dump(exclude_unset=True, exclude={"expected_revision"})
    if not values or any(value is None for value in values.values()):
        raise catalog_error(422, "invalid_offer_patch")
    # Acquire the SQLite write lock before reading dependencies or modifying details.
    offer = await session.scalar(
        update(ShopOffer).where(ShopOffer.id == str(offer_id), ShopOffer.revision == data.expected_revision)
        .values(revision=ShopOffer.revision + 1).returning(ShopOffer)
    )
    if offer is None:
        current = await session.get(ShopOffer, str(offer_id))
        if current is None:
            raise catalog_error(404, "shop_offer_not_found")
        raise catalog_error(409, "shop_offer_stale", current_revision=current.revision)
    if offer.kind == "certificate" and PAINTING_FIELDS.intersection(values):
        raise catalog_error(422, "invalid_offer_patch")
    if offer.kind == "painting" and "nominal_rub" in values:
        raise catalog_error(422, "invalid_offer_patch")
    if "price_rub" in values:
        offer.price_kopecks = values.pop("price_rub") * 100
    if "nominal_rub" in values:
        offer.nominal_rub = values.pop("nominal_rub")
    publish_requested = values.pop("published", None)
    if publish_requested is not None:
        offer.published = publish_requested
    if offer.kind == "painting":
        painting = await session.get(ShopPainting, offer.id)
        if painting is None:
            raise catalog_error(404, "shop_offer_not_found")
        author_id = values.pop("sale_author_id", None)
        if author_id is not None:
            if values.get("sold") is not True or painting.sold:
                raise catalog_error(422, "painting_sale_author_requires_sale")
            if await session.get(Staff, str(author_id)) is None:
                raise catalog_error(422, "painting_sale_author_unavailable")
            painting.sale_author_id = str(author_id)
            painting.sale_base_kopecks = offer.price_kopecks
            painting.sale_confirmed_at = utc_now()
        if values.get("sold") is False and painting.sale_confirmed_at is not None:
            claimed = await session.scalar(
                select(PayrollClaim.id).where(PayrollClaim.source_key == f"painting:{painting.offer_id}")
            )
            if claimed:
                raise catalog_error(422, "painting_sale_confirmed")
            painting.sale_author_id = None
            painting.sale_base_kopecks = None
            painting.sale_confirmed_at = None
        photos = values.pop("photo_ids", None)
        if "studio_id" in values and str(values["studio_id"]) != painting.studio_id:
            studio = await studio_or_error(session, str(values["studio_id"]))
            painting.studio_id = studio.id
        values.pop("studio_id", None)
        for field in ("width_cm", "height_cm"):
            if field in values:
                values[field] = str(values[field])
        for field, value in values.items():
            setattr(painting, field, value)
        if photos is not None:
            await replace_photos(session, offer.id, [str(value) for value in photos])
        if publish_requested:
            await studio_or_error(session, painting.studio_id)
            await session.flush()
            if not any(map(usable_image, await painting_images(session, offer.id))):
                raise catalog_error(422, "painting_photo_required")
    await session.flush()
    return await admin_view(session, offer)
