/** One payment row on «Мои платежи» (#513, cashbox labels #850). */
export interface MyPaymentRowView {
  id: string;
  /** Render-ready amount, e.g. "6 000 ₽". */
  amountFormatted: string;
  /** «Наличные» / «Карта» / «Перевод» / «Способ не указан» (method null). */
  methodLabel: string;
  /** The cashbox contract pair (#850): null/null on a legacy payment — the
   * cabinet reads the LABEL only, never commission or balance. */
  cashboxId: string | null;
  cashboxName: string | null;
  /** The payment's own date (created_at), e.g. "16 июня". */
  dateFormatted: string;
  /** Lesson context — the record's service title. */
  serviceTitle: string;
  /** Lesson context — the record's activity date, e.g. "15 июня". */
  lessonDateFormatted: string;
}
