import { Suspense } from "react";
import { HomeUrlState } from "./HomeUrlState";
import { HomeFallback } from "./HomeFallback";
import { LOCATION_LINK_SCROLL_SCRIPT } from "./lib/location-link-scroll";

/** GH #708, раздел 4: серверный компонент страницы. Хук адреса читает
 * `useSearchParams` — в статической сборке Next 14 ему нужна Suspense-граница,
 * и в статический HTML попадает запасное содержимое границы: та же `HomeView`
 * с пустым списком ключей в запасном режиме — карточек нет, расписание
 * не запрашивается. После содержимого страницы — встроенный скрипт прокрутки
 * (раздел 3): выполняется при разборе, когда элемент `id="schedule"` уже
 * разобран, до скриптов приложения; без ключей в адресе не делает ничего. */
export default function Page() {
  return (
    <>
      <Suspense fallback={<HomeFallback />}>
        <HomeUrlState />
      </Suspense>
      <script
        id="location-link-scroll"
        dangerouslySetInnerHTML={{ __html: LOCATION_LINK_SCROLL_SCRIPT }}
      />
    </>
  );
}
