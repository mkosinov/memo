import type { LocationView } from '@/app/lib/model/view/location';

export const LOCATION_FILTER_LABEL_ALL = 'Все локации';
export const LOCATION_FILTER_LABEL_STUDIOS = 'Все студии';
export const LOCATION_FILTER_LABEL_ART_POINTS = 'Все арт-поинты';
export const LOCATION_KEY_ALL = '__all__';
export const LOCATION_KEY_ART_POINTS = '__art_points__';
export const LOCATION_FILTER_LABEL_LOADING = 'Локация';

/** Ключ студии — короткое название без крайних пробелов, в одном регистре;
 * пустое короткое название → undefined (студия без ключа). */
export function locationKey(shortTitle: string | null | undefined): string | undefined {
  const key = shortTitle?.trim();
  return key ? key.toLowerCase() : undefined;
}

function keyOf(location: LocationView): string | undefined {
  return locationKey(location.shortTitle);
}

/** Ключи из адреса → знакомые студии справочника. Сравнение без учёта регистра
 * и крайних пробелов — то же правило, что у сервера; незнакомые ключи
 * отбрасываются; итог — в порядке справочника, порядок ключей не влияет. */
export function resolveLocationsByKeys(
  keys: readonly string[],
  locations: readonly LocationView[],
): LocationView[] {
  const wanted = new Set(keys.map((key) => key.trim().toLowerCase()));
  return locations.filter((location) => {
    const key = keyOf(location);
    return key !== undefined && wanted.has(key);
  });
}

/** Подпись пилюли выбора студии (спека #708, раздел 1). */
export function locationFilterLabel(args: {
  hasKeys: boolean;
  selectedLocations: readonly LocationView[];
  dictionaryLoaded: boolean;
}): string {
  const { hasKeys, selectedLocations, dictionaryLoaded } = args;
  if (selectedLocations.length >= 2) {
    return selectedLocations.map((location) => location.title).join(', ');
  }
  if (selectedLocations.length === 1) return selectedLocations[0].title;
  if (hasKeys && !dictionaryLoaded) return LOCATION_FILTER_LABEL_LOADING;
  return LOCATION_FILTER_LABEL_ALL;
}
