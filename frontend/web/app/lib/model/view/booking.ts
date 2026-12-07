export type BookingStatus = 'draft' | 'pending' | 'confirmed' | 'cancelled' | 'completed';

export type ConfirmationMethod = 'telegram' | 'whatsapp' | 'max';

export interface PrivateBookingView {
  date: string;
  time: string;
  material: string;
  name: string;
  phone: string;
  confirmationMethod: ConfirmationMethod;
  price: number;
  status: BookingStatus;
  createdAt: string;
  /** Pre-fill from context — the selected day when user tapped the last card */
  preferredDate?: string;
  /** Pre-fill from context — the selected location filter */
  preferredLocation?: string;
}

/** ISO «YYYY-MM-DD» → «DD.MM.YYYY» (решение владельца 07.12.2026: в форме
 * индивидуальной записи дата и время в российском формате, время 24-часовое).
 * Не-ISO значение проходит как есть. */
export function isoDateToRu(iso?: string): string {
  if (!iso) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : iso;
}

export function createPrivateBookingView(
  preferredDate?: string,
  preferredLocation?: string,
  /** Prefill for the editable «Материал» input — first linked material title (GH #223 §9). */
  defaultMaterial?: string,
): PrivateBookingView {
  return {
    date: isoDateToRu(preferredDate),
    time: '12:00',
    material: defaultMaterial ?? 'Не определились',
    name: '',
    phone: '',
    confirmationMethod: 'telegram',
    price: 8200,
    status: 'draft',
    createdAt: new Date().toISOString(),
    preferredDate,
    preferredLocation,
  };
}
