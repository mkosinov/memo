import { Button } from "./Button";

export interface MKCardProps {
  id: string;
  imageUrl?: string;
  category?: "взрослым" | "вместе" | "детям";
  title: string;
  time?: string;
  duration?: string;
  guestsCount?: number;
  /** Free slots = max(0, capacity − occupied); undefined when capacity is unknown */
  free?: number;
  /** Raw capacity as it came from the DTO; undefined when unknown */
  capacity?: number;
  priceMin?: number;
  priceMax?: number;
  onSignUp?: () => void;
  onTap?: () => void;
  className?: string;
  /** Variant for the last/booking card — renders outlined style without photo */
  variant?: "default" | "custom";
  /** Description text for custom variant */
  description?: string;
  /** Single price for custom variant */
  price?: number;
  /** GH #761: a ready-made price line for the custom variant («8 200 ₽» /
   * «от 3 000 ₽») — the home card shows the lowest individual tariff price
   * of the public options; when set it replaces `price`. */
  priceLabel?: string;
  /** Studio location title shown as a pill on the photo (#691); omitted when a specific location is selected */
  locationTitle?: string;
  locationKind?: 'studio' | 'art_point';
}

const categoryColors: Record<NonNullable<MKCardProps["category"]>, string> = {
  "взрослым": "bg-[#C49A2E]",
  "вместе": "bg-[#5B8C7A]",
  "детям": "bg-[#D4789A]",
};

function guestsLabel(count: number): string {
  if (count <= 4) return "гостя";
  return "гостей";
}

function freeSlotsLabel(free: number, capacity?: number): string {
  if (free === 0) return "Мест нет";
  return `Свободно ${free} из ${capacity}`;
}

function ClockIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="inline-block mr-1"
    >
      <circle cx="12" cy="12" r="10" />
      <polyline points="12 6 12 12 16 14" />
    </svg>
  );
}

export function MKCard({
  id,
  imageUrl,
  category,
  title,
  time,
  duration,
  guestsCount,
  free,
  capacity,
  priceMin,
  priceMax,
  onSignUp,
  onTap,
  className = "",
  variant = "default",
  description,
  price,
  priceLabel,
  locationTitle,
  locationKind,
}: MKCardProps) {
  if (variant === "custom") {
    return (
      <div
        className={[
          "bg-white rounded-2xl overflow-hidden w-full flex flex-col",
          "border-2 border-dashed border-[#004D56]/30",
          "shadow-[0_2px_16px_rgba(0,0,0,.09)]",
          className,
        ]
          .filter(Boolean)
          .join(" ")}
        data-card-id={id}
        data-testid="activity-card"
      >
        {/* Content */}
        <div className="px-5 pt-6 pb-5 flex flex-col items-center text-center flex-1 justify-center gap-4">
          {/* Palette icon */}
          <div className="w-14 h-14 rounded-full bg-[#004D56]/10 flex items-center justify-center mb-4">
            <svg
              xmlns="http://www.w3.org/2000/svg"
              className="w-7 h-7 text-[#004D56]"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={1.5}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M9.53 16.122a3 3 0 00-5.78 1.128 2.25 2.25 0 01-2.4 2.245 4.5 4.5 0 008.4-2.245c0-.399-.078-.78-.22-1.128zm0 0a15.998 15.998 0 003.388-1.62m-5.043-.025a15.994 15.994 0 011.622-3.395m3.42 3.42a15.995 15.995 0 004.764-4.648l3.876-5.814a1.151 1.151 0 00-1.597-1.597L14.146 6.32a15.996 15.996 0 00-4.649 4.763m3.42 3.42a6.776 6.776 0 00-3.42-3.42"
              />
            </svg>
          </div>

          {/* Title */}
          <h3 className="font-playfair text-lg font-bold text-[#1a1a1a]">
            {title}
          </h3>

          {/* Description */}
          {description && (
            <p className="text-sm text-[#555555] mt-2">{description}</p>
          )}

          {/* Price */}
          {priceLabel !== undefined ? (
            <p className="text-base font-bold text-[#1a1a1a] mt-3" data-testid="custom-price">
              {priceLabel}
            </p>
          ) : (
            price !== undefined && (
              <p className="text-base font-bold text-[#1a1a1a] mt-3">
                {price.toLocaleString("ru-RU")} ₽
              </p>
            )
          )}

          {/* Book button */}
          <div className="mt-4 w-full">
            <Button
              variant="primary"
              size="md"
              onClick={onSignUp}
              className="w-full"
            >
              Записаться
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={[
        "bg-white rounded-2xl overflow-hidden w-full flex flex-col",
        "shadow-[0_2px_16px_rgba(0,0,0,.09)]",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      data-card-id={id}
      data-testid="activity-card"
    >
      {/* Photo — native 4:3, uncropped (#739): the card column is narrow
          (mobile-first shell), so a full 4:3 photo always leaves room for
          the content block below. */}
      <div className="relative w-full overflow-hidden flex-shrink-0">
        <div className="aspect-[4/3]">
          <img
            src={imageUrl ?? ""}
            alt={title}
            draggable={false}
            className="w-full h-full object-cover rounded-t-2xl select-none"
          />
        </div>
        {/* Category pill — top-right corner (#713): the location pill owns the top-left */}
        {category && (
          <span
            className={[
              "absolute top-3 right-3 px-2 py-0.5 rounded-full text-xs text-white font-medium",
              categoryColors[category],
            ].join(" ")}
            data-testid="activity-category"
          >
            {category}
          </span>
        )}
        {/* Location pill (#691) — always the top-left corner of the photo; the
            corners no longer collide, so the conditional binding "under the
            category" is gone (#713) */}
        {locationTitle && (
          <span
            className="absolute left-3 top-3 max-w-[calc(100%-24px)] px-2 py-0.5 rounded-full bg-white border border-[#E0E0E1] text-[13px] text-[#555555] overflow-hidden whitespace-nowrap text-ellipsis"
            data-testid="card-location"
          >
            <svg
              className="w-3 h-3 inline-block mr-1"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
              <circle cx="12" cy="10" r="3" />
            </svg>
            {locationKind === 'art_point' ? `Арт-поинт · ${locationTitle}` : locationTitle}
          </span>
        )}
      </div>

      {/* Content */}
      <div className="px-4 pt-3 flex flex-col flex-1">
        {/* Title */}
        <h3
          className="font-playfair text-lg font-bold text-[#1a1a1a] cursor-pointer"
          onClick={onTap}
        >
          {title}
        </h3>

        {/* Time + Duration */}
        {time && (
          <p className="text-sm text-[#555555] mt-1 flex items-center">
            <ClockIcon />
            {time}
            {duration && <span className="mx-1.5">•</span>}
            {duration}
          </p>
        )}

        {/* Status line — free slots when capacity is known, social proof otherwise */}
        {locationKind !== 'art_point' && free !== undefined && (
          <p className="text-[13px] text-[#888888] mt-2">
            {freeSlotsLabel(free, capacity)}
          </p>
        )}
        {locationKind !== 'art_point' && free === undefined && guestsCount !== undefined && (
          <p className="text-[13px] text-[#888888] mt-2">
            Уже {guestsCount} {guestsLabel(guestsCount)}
          </p>
        )}

        {/* Price — a range only when the prices really differ */}
        {(locationKind !== 'art_point' || priceMin !== undefined) && priceMin !== undefined && priceMax !== undefined && (
          <p
            className="text-base font-bold text-[#1a1a1a] mt-2"
            data-testid="price-range"
          >
            {priceMin === priceMax
              ? `${priceMin} ₽`
              : `${priceMin} – ${priceMax} ₽`}
          </p>
        )}

        {/* Details button — pushed to bottom */}
        <div className="mt-auto pt-3 pb-4">
          <Button
            variant="primary"
            size="md"
            onClick={onSignUp}
            className="w-full"
          >
            Подробнее
          </Button>
        </div>
      </div>
    </div>
  );
}

export default MKCard;
