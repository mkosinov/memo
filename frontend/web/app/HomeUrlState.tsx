'use client';

import { useTableUrlState } from '@memo/url-state';
import {HomeView} from './HomeView';

/** GH #708, раздел 1: единственный объявленный параметр главной страницы.
 * `arrayOf` — повторением параметра, как в админке; сам хук отбрасывает пустые
 * и слишком длинные значения, снимает повторы, держит не более 10. */
const HOME_URL_CONFIG = {
  locations: {
    kind: 'arrayOf',
    maxItems: 10,
    defaultValue: [],
    validate: (value: string) => value.length <= 50,
  },
} as const;

export function HomeUrlState() {
  const { state, update } = useTableUrlState(HOME_URL_CONFIG);

  return (
    <HomeView
      locationKeys={state.locations}
      onSelectLocations={(keys) => update({ locations: keys })}
    />
  );
}
