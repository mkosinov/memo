/** Local field types — no shared modal imports */

interface TextFieldConfig {
  type: 'text';
  key: string;
  label: string;
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
}

interface NumberFieldConfig {
  type: 'number';
  key: string;
  label: string;
  min?: number;
  max?: number;
  required?: boolean;
  suffix?: string;
}

interface TextareaFieldConfig {
  type: 'textarea';
  key: string;
  label: string;
  rows?: number;
  placeholder?: string;
  /** GH #854: E2E anchor for the payment field (`location-payment-input`). */
  testId?: string;
}

/**
 * GH #601 §2.6: boolean fields render as a `role="switch"` button (donor:
 * ActivityForm `toggle-private`). Direct binding — checked = value, no
 * inversion. Initialization defaults to `true` (NOT the non-number empty
 * string — a '' would 422 the strict payload as a non-boolean).
 */
interface BooleanFieldConfig {
  type: 'boolean';
  key: string;
  label: string;
  /** Switch button testid — spec §2.6 pins `toggle-is-public`. */
  testId?: string;
}

interface SelectFieldConfig {
  type: 'select';
  key: string;
  label: string;
  options: { value: string; label: string }[];
  defaultValue: string;
}

export type LocationFieldConfig =
  | TextFieldConfig
  | NumberFieldConfig
  | TextareaFieldConfig
  | BooleanFieldConfig
  | SelectFieldConfig;

export const LOCATION_FIELDS: LocationFieldConfig[] = [
  { type: 'text', key: 'title', label: 'Название', required: true, placeholder: 'Студия на Тверской' },
  { type: 'select', key: 'kind', label: 'Тип', defaultValue: 'studio', options: [
    { value: 'studio', label: 'Студия' },
    { value: 'art_point', label: 'Арт-поинт' },
  ] },
  { type: 'text', key: 'short_title', label: 'Короткое название', placeholder: 'Например: grand' },
  { type: 'text', key: 'address', label: 'Адрес', placeholder: 'ул. Тверская, д. 1' },
  // GH #854: payment-terms text for notification templates (location.payment);
  // admin-only — never shown on the public site.
  { type: 'textarea', key: 'payment', label: 'Оплата', rows: 3, placeholder: 'Наличными или картой в студии', testId: 'location-payment-input' },
  { type: 'text', key: 'payment_redirect_url', label: 'Ссылка платежного провайдера', placeholder: 'https://...' },
  { type: 'textarea', key: 'description', label: 'Описание', rows: 3, placeholder: 'Описание локации...' },
  // GH #551 rev.3: 0–99 mirrors the server bounds (0 = «вместимость не
  // задана»); «Минимум/Максимум» messages derive from this config (LocationModal).
  { type: 'number', key: 'capacity', label: 'Вместимость', required: true, min: 0, max: 99, suffix: 'чел.' },
  { type: 'text', key: 'location_hint', label: 'Подсказка', placeholder: 'Как найти, проход и т.д.' },
  { type: 'text', key: 'record_info', label: 'Информация для записи', placeholder: 'Инструкция для клиента' },
  { type: 'text', key: 'yandex_map_url', label: 'Яндекс.Карты', placeholder: 'https://yandex.ru/maps/...' },
  { type: 'text', key: 'review_url', label: 'Ссылка на отзыв', placeholder: 'https://...' },
  { type: 'text', key: 'image_url', label: 'Картинка URL', placeholder: 'https://...' },
  // GH #601: «Видно клиентам» — checked = is_public (visible on the site).
  // Available at create AND edit; hidden ≠ archived (spec §2.1/§2.8).
  { type: 'boolean', key: 'is_public', label: 'Видно клиентам', testId: 'toggle-is-public' },
];
