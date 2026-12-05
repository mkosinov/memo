import { describe, it, expect } from 'vitest';
import {
  resolveLocationsByKeys,
  locationFilterLabel,
  LOCATION_FILTER_LABEL_ALL,
  LOCATION_FILTER_LABEL_LOADING,
} from '../location-link';
import type { LocationView } from '@/app/lib/model/view/location';

// Dictionary fixture — the order matters: resolution results follow the
// dictionary order, never the order of the keys in the address (#708).
const ALPIKA: LocationView = {
  id: 'u1',
  title: 'Альпика',
  shortTitle: 'alpika',
  address: 'Альпика, 1 этаж',
};
const GRAND: LocationView = {
  id: 'u2',
  title: 'Гранд Отель Поляна',
  shortTitle: 'grand',
  address: 'Гранд Отель, лобби',
};
// Legacy row: `is_public = true` without a short title — no link key.
const POLYANA: LocationView = {
  id: 'u3',
  title: 'Поляна 1389',
  address: '',
};
const DICTIONARY: LocationView[] = [ALPIKA, GRAND, POLYANA];

describe('resolveLocationsByKeys', () => {
  it('drops unknown keys', () => {
    const result = resolveLocationsByKeys(['grand', 'no-such-studio'], DICTIONARY);
    expect(result).toStrictEqual([GRAND]);
  });

  it('matches keys case- and trim-insensitively — GRAND and " grand " find Гранд Отель Поляна', () => {
    const result = resolveLocationsByKeys(['GRAND', ' grand '], DICTIONARY);
    expect(result).toStrictEqual([GRAND]);
  });

  it('result order follows the dictionary, not the key order', () => {
    const oneWay = resolveLocationsByKeys(['grand', 'alpika'], DICTIONARY);
    const otherWay = resolveLocationsByKeys(['alpika', 'grand'], DICTIONARY);
    expect(oneWay).toStrictEqual([ALPIKA, GRAND]);
    expect(otherWay).toStrictEqual([ALPIKA, GRAND]);
  });

  it('a studio without shortTitle is never matched', () => {
    const result = resolveLocationsByKeys(['1389'], DICTIONARY);
    expect(result).toStrictEqual([]);
  });
});

describe('locationFilterLabel (#708 section 1)', () => {
  it('no keys in the address → «Все локации»', () => {
    const label = locationFilterLabel({
      hasKeys: false,
      selectedLocations: [],
      dictionaryLoaded: true,
    });
    expect(label).toBe('Все локации');
    expect(label).toBe(LOCATION_FILTER_LABEL_ALL);
  });

  it('keys in the address, dictionary not loaded yet → «Локация»', () => {
    const label = locationFilterLabel({
      hasKeys: true,
      selectedLocations: [],
      dictionaryLoaded: false,
    });
    expect(label).toBe('Локация');
    expect(label).toBe(LOCATION_FILTER_LABEL_LOADING);
  });

  it('keys in the address, dictionary loaded, none familiar → «Все локации»', () => {
    const label = locationFilterLabel({
      hasKeys: true,
      selectedLocations: [],
      dictionaryLoaded: true,
    });
    expect(label).toBe('Все локации');
  });

  it('exactly one familiar studio → its full title', () => {
    const label = locationFilterLabel({
      hasKeys: true,
      selectedLocations: [GRAND],
      dictionaryLoaded: true,
    });
    expect(label).toBe('Гранд Отель Поляна');
  });

  it('two familiar studios → full titles joined with ", " in dictionary order', () => {
    const selected = resolveLocationsByKeys(['grand', 'alpika'], DICTIONARY);
    const label = locationFilterLabel({
      hasKeys: true,
      selectedLocations: selected,
      dictionaryLoaded: true,
    });
    expect(label).toBe('Альпика, Гранд Отель Поляна');
  });
});
