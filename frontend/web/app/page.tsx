import { Suspense } from "react";
import { HomeUrlState } from "./HomeUrlState";
import { HomeFallback } from "./HomeFallback";

/** GH #708, раздел 4: серверный компонент страницы. Хук адреса читает
 * `useSearchParams` — в статической сборке Next 14 ему нужна Suspense-граница,
 * и в статический HTML попадает запасное содержимое границы: та же `HomeView`
 * с пустым списком ключей в запасном режиме — карточек нет, расписание
 * не запрашивается. (Встроенный скрипт прокрутки добавляет Task 4.) */
export default function Page() {
  return (
    <Suspense fallback={<HomeFallback />}>
      <HomeUrlState />
    </Suspense>
  );
}
