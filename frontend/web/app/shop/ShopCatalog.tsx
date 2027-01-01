'use client';

import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useReducedMotion } from 'framer-motion';
import { listShopPaintings, toApiUrl, type PaintingOffer, type PaintingPage } from '@memo/api-client';
import { CardStackLayer } from "../ui/CardStackLayer";
import { STACK, STACK_SPRING, SWIPE_THRESHOLD, SWIPE_VELOCITY } from '../ui/cardStack';
import { STUDIOS, studioPageHref } from "../content/studios";
import { CertificateShop } from './CertificateShop';

const chip = 'rounded-full border border-[#E0E0E1] px-3 py-1.5 text-sm focus-visible:outline focus-visible:outline-[#004D56]';
const activeChip = ' bg-[#004D56] text-white';
const rubles = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 0 });
const centimeters = (value: string) => value.replace('.', ',');

function PaintingCard({ painting }: { painting: PaintingOffer }) {
  const { details } = painting;
  const [photo, setPhoto] = useState(0);
  const photoUrl = details.photo_urls[photo] ?? details.photo_urls[0];
  const studio = STUDIOS.find((entry) => [entry.title, entry.shortName].includes(details.studio.title));
  const studioHref = studio ? studioPageHref(studio.slug) : "/locations";
  return (
    <article className="overflow-hidden rounded-2xl bg-white text-ink ring-1 ring-black/10">
      <div className="relative bg-surface">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={toApiUrl(photoUrl)} alt={details.title} className="aspect-square w-full object-contain" />
        {details.sold && <span className="absolute left-3 top-3 rounded-full bg-white px-3 py-1 text-sm font-medium">Продано</span>}
      </div>
      {details.photo_urls.length > 1 && <div className="flex flex-wrap gap-2 px-4 pt-3">
        {details.photo_urls.map((url, index) => <button key={url} type="button" className={chip} aria-pressed={photo === index} aria-label={`Фото ${index + 1}`} onClick={() => setPhoto(index)}>{index + 1}</button>)}
      </div>}
      <div className="space-y-1 p-4">
        <h2 className="break-words text-lg font-semibold">{details.title}</h2>
        <p className="whitespace-pre-wrap break-words">{details.materials}</p>
        <p>{centimeters(details.width_cm)} × {centimeters(details.height_cm)} см</p>
        <p className="font-semibold">{rubles.format(painting.price_rub)}</p>
        <Link href={studioHref} className="underline">{details.studio.title}</Link>
        {details.studio.address && <p>{details.studio.address}</p>}
      </div>
    </article>
  );
}

function PaintingCarousel({ items }: { items: PaintingOffer[] }) {
  const [index, setIndex] = useState(0);
  const reduceMotion = useReducedMotion();
  const current = items[index];
  const move = (offset: number) => setIndex((previous) => Math.min(items.length - 1, Math.max(0, previous + offset)));
  if (!current) return null;
  return (
    <section aria-label="Карусель картин" className="mx-auto max-w-lg space-y-3"
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault();
          move(event.key === 'ArrowLeft' ? -1 : 1);
        }
      }}>
      <div className="relative mr-8 pb-4">
        {items.slice(index + 1, index + 3).map((painting, offset) => (
          <CardStackLayer depth={offset + 1} key={painting.id} aria-hidden="true"
            className="pointer-events-none absolute inset-0 origin-top rounded-2xl bg-white shadow ring-1 ring-black/10"
            style={{ x: STACK[offset + 1].x, scale: STACK[offset + 1].scale, top: STACK[offset + 1].top }} />
        ))}
        <CardStackLayer depth={0} key={current.id} drag="x" dragSnapToOrigin dragElastic={0.3}
          style={{ touchAction: 'pan-y' }} className="relative"
          transition={reduceMotion ? { duration: 0 } : STACK_SPRING}
          onDragEnd={(_, info) => {
            if (Math.abs(info.offset.x) >= SWIPE_THRESHOLD) move(info.offset.x < 0 ? 1 : -1);
            else if (Math.abs(info.velocity.x) >= SWIPE_VELOCITY) move(info.velocity.x < 0 ? 1 : -1);
          }}>
          <PaintingCard painting={current} />
        </CardStackLayer>
      </div>
      <div className="flex items-center justify-between gap-2">
        <button type="button" className={chip} disabled={index === 0} onClick={() => move(-1)}>Назад</button>
        <span aria-live="polite">{index + 1} / {items.length}</span>
        <button type="button" className={chip} disabled={index === items.length - 1} onClick={() => move(1)}>Далее</button>
      </div>
    </section>
  );
}

export function ShopCatalog() {
  const search = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const category = search.get('category');
  const grid = search.get('view') === 'grid';
  const page = Math.max(1, Number.parseInt(search.get('page') ?? '1', 10) || 1);
  const materials = search.get('materials') ?? '';
  const [input, setInput] = useState(materials);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{ key: string; data?: PaintingPage }>();
  const key = JSON.stringify([category, materials, page, retry]);
  const data = result?.key === key ? result.data : undefined;
  const failed = result?.key === key && !data;

  useEffect(() => { setInput(materials); }, [materials]);
  useEffect(() => {
    if (category !== 'paintings') return;
    const controller = new AbortController();
    void listShopPaintings(materials, page, controller.signal).then(
      (data) => { if (!controller.signal.aborted) setResult({ key, data }); },
      () => { if (!controller.signal.aborted) setResult({ key }); },
    );
    return () => controller.abort();
  }, [category, key, materials, page]);

  function change(values: Record<string, string>) {
    const params = new URLSearchParams(search.toString());
    for (const [field, value] of Object.entries(values)) {
      if (value) params.set(field, value);
      else params.delete(field);
    }
    router.replace(`${pathname}?${params}`, { scroll: false });
  }

  return <>
    <nav aria-label="Категории товаров" className="flex flex-wrap gap-2">
      <Link href="/shop?category=paintings" aria-current={category === 'paintings' ? 'page' : undefined}
        className={chip + (category === 'paintings' ? activeChip : '')}>Картины</Link>
      <Link href="/shop?category=certificates" aria-current={category === 'certificates' ? 'page' : undefined}
        className={chip + (category === 'certificates' ? activeChip : '')}>Сертификаты</Link>
    </nav>
    {category === 'paintings' && <>
      <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
        event.preventDefault(); change({ materials: input.trim(), page: '' });
      }}>
        <label className="grid gap-1 text-sm">Материалы
          <input value={input} onChange={(event) => setInput(event.target.value)} maxLength={1000} className={chip} />
        </label>
        <button className={chip}>Найти</button>
        {materials && <button className={chip} type="button" onClick={() => change({ materials: '', page: '' })}>Сбросить фильтр</button>}
      </form>
      <div className="flex flex-wrap gap-2">
        <button type="button" aria-pressed={!grid} className={chip + (!grid ? activeChip : '')} onClick={() => change({ view: '' })}>Карусель</button>
        <button type="button" aria-pressed={grid} className={chip + (grid ? activeChip : '')} onClick={() => change({ view: 'grid' })}>Сетка</button>
      </div>
      {failed ? <button className={chip} type="button" onClick={() => setRetry(retry + 1)}>Не удалось загрузить картины. Повторить</button>
        : !data ? <p role="status">Загружаем картины…</p>
          : data.items.length === 0 ? <p>Картины не найдены</p>
            : grid ? <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {data.items.map((painting) => <PaintingCard key={painting.id} painting={painting} />)}
            </div> : <PaintingCarousel key={key} items={data.items} />}
      {data && (page > 1 || page * data.per_page < data.total) && <nav aria-label="Страницы каталога" className="flex gap-2">
        {page > 1 && <button className={chip} onClick={() => change({ page: page === 2 ? '' : String(page - 1) })}>Предыдущая страница</button>}
        {page * data.per_page < data.total && <button className={chip} onClick={() => change({ page: String(page + 1) })}>Следующая страница</button>}
      </nav>}
    </>}
    <CertificateShop />
  </>;
}
