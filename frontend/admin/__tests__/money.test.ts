import { describe, it, expect } from 'vitest';
import { formatKopecks, parseRubToKopecks } from '@/app/lib/format/money';

// NBSP: Intl ru-RU separates thousands groups AND the ₽ sign with U+00A0 —
// the expected strings below spell it \u00A0 explicitly (visible chars lie).

describe('formatKopecks', () => {
  it.each([
    [97597, '975,97\u00A0₽'], // spec example
    [2500, '25,00\u00A0₽'], // spec example
    [0, '0,00\u00A0₽'],
    [5, '0,05\u00A0₽'],
    [995, '9,95\u00A0₽'],
    [-9000, '-90,00\u00A0₽'], // negative balance keeps the sign (Intl hyphen-minus)
    [123456789, '1\u00A0234\u00A0567,89\u00A0₽'], // ru-RU thousands grouping
  ])('%i kopecks → %s', (kopecks, expected) => {
    expect(formatKopecks(kopecks)).toBe(expected);
  });
});

describe('parseRubToKopecks', () => {
  it.each([
    ['975.97', 97597], // spec example — dot separator
    ['975,97', 97597], // comma separator
    ['25', 2500], // whole rubles
    ['25,5', 2550], // one decimal digit
    ['25,50', 2550],
    ['0', 0], // zero IS a valid amount (null means "not a number")
    ['0,99', 99],
    ['07.05', 705], // leading zeros
    ['  25,50  ', 2550], // surrounding spaces trimmed
  ])('%s → %i', (input, expected) => {
    expect(parseRubToKopecks(input)).toBe(expected);
  });

  it.each([
    '', // empty
    '   ', // spaces only
    '-5', // negative — the input must not carry a sign
    '+5', // explicit plus
    '5,555', // three decimals
    '12,345', // three decimals (large part)
    '5.5.5', // double separator
    'abc', // letters
    '1 000', // grouped digits are not accepted
    ',5', // separator without leading digits
    '5,', // trailing separator
    '.99', // separator without leading digits
  ])('%s → null', (input) => {
    expect(parseRubToKopecks(input)).toBeNull();
  });

  it('round-trips with formatKopecks (spec example)', () => {
    expect(formatKopecks(parseRubToKopecks('975.97') as number)).toBe('975,97\u00A0₽');
  });
});
