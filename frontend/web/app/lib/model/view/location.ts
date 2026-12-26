export interface LocationView {
  id: string;
  title: string;
  kind?: 'studio' | 'art_point';
  /** #708: the `?locations=` link key; undefined — studio without a key. */
  shortTitle?: string;
  address: string;
  /** Содержимое поля «Подсказка» из таблицы Локации — подпись под названием
   * в селекторе локаций (решение владельца 07.12.2026). */
  hint?: string;
}
