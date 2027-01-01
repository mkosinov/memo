/**
 * Money helpers — the repo's FIRST two-decimal ruble formatters (GH #850).
 *
 * Backend money is integer kopecks everywhere (`*_kopecks`, cashbox balances);
 * the cashboxes UI shows rubles with exactly two decimals (design spec
 * «Visual Compliance Checks»: «сумма баланса показана с двумя знаками после
 * запятой и знаком ₽»). No floats/`toFixed` tricks beyond Intl: display goes
 * through `Intl.NumberFormat`, parsing is string math on digit substrings.
 */

const RUB_FORMAT = new Intl.NumberFormat('ru-RU', {
  style: 'currency',
  currency: 'RUB',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/**
 * Kopecks → rubles string, ru-RU currency format, exactly two decimals:
 * 97597 → «975,97 ₽», 0 → «0,00 ₽», −9000 → «−90,00 ₽» (the sign comes from
 * Intl itself — marking a negative balance as «Расхождение» is the UI's job,
 * not the formatter's). Thousands groups and the gap before ₽ are U+00A0
 * no-break spaces (Intl ru-RU).
 */
export function formatKopecks(kopecks: number): string {
  return RUB_FORMAT.format(kopecks / 100);
}

/**
 * A rubles text input («975.97», «975,97», «25», «25,5») → integer kopecks.
 * Strict: surrounding spaces trimmed, digits only, at most two decimals,
 * comma AND dot accepted as the decimal separator. Anything else — empty,
 * negative, letters, extra separators, three+ decimals, grouped «1 000» —
 * is null (the caller's "not a valid amount yet" signal; «0» IS valid → 0).
 */
const RUBLES_INPUT_RE = /^(\d+)(?:[.,](\d{1,2}))?$/;

export function parseRubToKopecks(input: string): number | null {
  const match = RUBLES_INPUT_RE.exec(input.trim());
  if (!match) return null;
  // Digit concatenation instead of float math: «975» + «97» → 97597 exactly
  // (`.padEnd` turns «25» → «2500» and «25,5» → «2550»).
  const kopecks = Number(`${match[1]}${(match[2] ?? '').padEnd(2, '0')}`);
  return Number.isSafeInteger(kopecks) ? kopecks : null;
}

const PERCENT_INPUT_RE = /^(\d+)(?:[.,](\d{1,2}))?$/;

export function parsePercentToBasisPoints(input: string): number | null {
  const match = PERCENT_INPUT_RE.exec(input.trim());
  if (!match) return null;
  const basisPoints = Number(`${match[1]}${(match[2] ?? '').padEnd(2, '0')}`);
  return Number.isSafeInteger(basisPoints) ? basisPoints : null;
}

/** Basis points → percent input text with a comma and two decimals (250 → «2,50»). */
export function basisPointsToPercentInput(basisPoints: number): string {
  return (basisPoints / 100).toFixed(2).replace('.', ',');
}

/** Kopecks → rubles input text with a comma and two decimals (3000 → «30,00»). */
export function kopecksToRubInput(kopecks: number): string {
  return (kopecks / 100).toFixed(2).replace('.', ',');
}
