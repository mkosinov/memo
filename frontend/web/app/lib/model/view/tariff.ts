/**
 * Per-tariff booking data shown in the booking overlay (#499):
 * one seat counter per tariff with its price next to it.
 */
export interface TariffView {
  id: string;
  title: string;
  /** Описание тарифа — строка под названием в форме записи
   * (решение владельца 07.12.2026); undefined — описания нет. */
  description?: string;
  price: number;
}
