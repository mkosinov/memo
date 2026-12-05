'use client';

import { HomeView } from './HomeView';

/** GH #708, раздел 4: запасное содержимое Suspense-границы — та же `HomeView`
 * с пустым списком ключей в запасном режиме: карточек нет, расписание не
 * запрашивается. Вынесено в клиентский компонент, потому что серверный
 * page.tsx не может передать функцию-заглушку в свойства клиентского
 * HomeView (RSC-сериализация: «Event handlers cannot be passed to Client
 * Component props»). */
export function HomeFallback() {
  return <HomeView locationKeys={[]} onSelectLocations={() => {}} fallback />;
}
