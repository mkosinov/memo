import type { MyPaymentItem } from "@memo/api-client";
import type { MyPaymentRowView } from "@/app/lib/model/view/my-payments";
import {
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHOD_UNSET_LABEL,
} from "@/app/lib/model/domain/payment-method";
import { businessDateKey } from "@/app/lib/business-time";
import { formatDate, formatPrice } from "@/app/lib/mappers/format";

/** Contract payment (GET /my/client/payments items[], #584 branch path) →
 * «Мои платежи» row view
 * (#513): amount render-ready, method translated to its Russian label
 * (null → «Способ не указан»), the payment's own date, and the lesson
 * context from the always-present record (service title + activity
 * date — a payment always rides a record).
 * (#850, spec US-6): the row shows the cashbox name when the payment has
 * one (a built-in cashbox name like «Карта» wins over the legacy method
 * code's label too); the method label is the fallback for a legacy
 * payment; «Способ не указан» only when BOTH cashbox and method are
 * absent. The raw cashbox pair rides the view model; commission and
 * balance never reach the cabinet. */
export function toMyPaymentRowView(raw: MyPaymentItem): MyPaymentRowView {
  const methodLabel =
    raw.cashbox_name !== null
      ? raw.cashbox_name
      : raw.method !== null
        ? PAYMENT_METHOD_LABELS[raw.method]
        : PAYMENT_METHOD_UNSET_LABEL;
  // Payment timestamps are stored as UTC, including legacy values without an offset.
  const createdAt = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw.created_at)
    ? raw.created_at
    : `${raw.created_at}Z`;
  return {
    id: raw.id,
    amountFormatted: formatPrice(raw.amount),
    methodLabel,
    cashboxId: raw.cashbox_id,
    cashboxName: raw.cashbox_name,
    dateFormatted: formatDate(businessDateKey(new Date(createdAt))),
    serviceTitle: raw.record.service_title,
    lessonDateFormatted: formatDate(raw.record.activity_date),
  };
}
