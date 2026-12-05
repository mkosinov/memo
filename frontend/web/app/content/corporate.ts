/**
 * Статичное содержание страницы «Корпоративы» (#731): блок «Корпоративные
 * мероприятия» прежней главной на Tilda перенесён 05.12.2026. Отдельной
 * формы заявки нет (решение владельца 05.12.2026): заявка — через «Связаться
 * с нами», как на остальных страницах сайта.
 */

export const CORPORATE_TITLE = "Корпоративные мероприятия";

export const CORPORATE_TEXT =
  "Провести время с коллегами интересно! Оригинальный и креативный тимбилдинг. Для групп от 10 человек";

/** Заголовок блока заявки — подпись кнопки заявки на прежнем сайте. */
export const CORPORATE_REQUEST_TITLE = "Отправить заявку";

export const CORPORATE_PRESENTATION = {
  label: "Скачать презентацию",
  href: "https://drive.google.com/open?id=1NxnjkX5p2apZoEaZTTrQqAaSQ_qAtwNZ",
};

export const CORPORATE_PHOTOS: readonly string[] = [1, 2, 3, 4].map(
  (n) => `/images/public/corporate/${String(n).padStart(2, "0")}.jpg`,
);
