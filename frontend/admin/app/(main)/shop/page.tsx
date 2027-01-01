'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ApiError, createAdminShopOffer, getAllLocations, getAllStaff, listAdminShopOffers,
  toApiUrl, updateAdminShopOffer, type AdminShopOffer,
} from '@memo/api-client';
import { MediaLibrary } from '@/app/components/shared/media-library/MediaLibrary';

type Kind = AdminShopOffer['kind'];
const button = 'rounded border px-3 py-2 disabled:opacity-50';
const input = 'rounded border px-3 py-2';

function OfferForm({ initial, done }: { initial: AdminShopOffer | null; done: (saved?: AdminShopOffer) => Promise<void> }) {
  const [offer, setOffer] = useState(initial);
  const [kind, setKind] = useState<Kind>(initial?.kind ?? 'painting');
  const [photoIds, setPhotoIds] = useState(initial?.photo_ids ?? []);
  const [saleEditor, setSaleEditor] = useState(false);
  const [picker, setPicker] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const locations = useQuery({ queryKey: ['shop-studios'], queryFn: () => getAllLocations(), enabled: kind === 'painting' });
  const authors = useQuery({ queryKey: ['shop-sale-authors'], queryFn: () => getAllStaff({ status: 'all' }), enabled: saleEditor });
  const studios = locations.data?.filter((location) => location.kind === 'studio' && location.is_public && !location.archived) ?? [];

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const action = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value');
    const price_rub = Number(form.get('price'));
    let fields: Record<string, unknown> = kind === 'painting' ? {
      price_rub, title: form.get('title'), materials: form.get('materials'),
      width_cm: String(form.get('width')).replace(',', '.'),
      height_cm: String(form.get('height')).replace(',', '.'),
      studio_id: form.get('studio'),
      ...(JSON.stringify(photoIds) !== JSON.stringify(initial?.photo_ids) ? { photo_ids: photoIds } : {}),
    } : { price_rub, nominal_rub: Number(form.get('nominal')) };
    if (initial && !action) {
      fields = Object.fromEntries(Object.entries(fields).filter(([field, value]) =>
        JSON.stringify(value) !== JSON.stringify(initial[field as keyof AdminShopOffer])));
      if (Object.keys(fields).length === 0) {
        await done();
        return;
      }
    }
    if (action === 'publication' && offer) fields = { published: !offer.published };
    if (action === 'sale' && offer) {
      const author = form.get('sale_author_id');
      fields = { sold: !offer.sold, ...(author ? { sale_author_id: author } : {}) };
    }
    setPending(true);
    setError('');
    try {
      const saved = offer
        ? await updateAdminShopOffer(offer.id, { ...fields, expected_revision: offer.revision })
        : await createAdminShopOffer({ kind, ...fields });
      await done(saved);
    } catch (failure) {
      const stale = failure instanceof ApiError && failure.status === 409;
      setConflict(stale);
      const messages: Record<string, string> = {
        painting_photo_required: 'Добавьте фотографию перед публикацией.',
        painting_studio_unavailable: 'Выберите действующую публичную студию.',
        painting_sale_author_unavailable: 'Выберите сотрудника из справочника.',
        painting_sale_confirmed: 'Продажа уже включена в утверждённый расчёт зарплаты.',
        invalid_painting_photos: 'Одна из фотографий недоступна. Обновите список фотографий.',
      };
      setError(stale ? 'Товар уже изменён. Загрузите актуальные данные перед повтором.' :
        failure instanceof ApiError && failure.code ? messages[failure.code] ?? failure.message : 'Не удалось сохранить товар.');
    } finally {
      setPending(false);
    }
  }

  async function reload() {
    if (!offer) return;
    setPending(true);
    try {
      const response = await listAdminShopOffers(1, offer.id);
      if (!response.items[0]) throw new Error('Товар недоступен');
      setOffer(response.items[0]);
      setConflict(false);
      setError('');
    } catch {
      setError('Не удалось загрузить актуальные данные.');
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={save} className="grid gap-3 max-w-xl rounded border p-4">
      {!initial && <label>Тип товара <select className={input} value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
        <option value="painting">Картина</option><option value="certificate">Сертификат</option>
      </select></label>}
      <label>Цена, ₽ <input name="price" type="number" min={1} required className={input} defaultValue={initial?.price_rub} /></label>
      {kind === 'certificate' ? (
        <label>Номинал, ₽ <input name="nominal" type="number" min={1} required className={input} defaultValue={initial?.nominal_rub ?? undefined} /></label>
      ) : (
        <>
          <label>Название <input name="title" required maxLength={120} className={input} defaultValue={initial?.title ?? ''} /></label>
          <label>Материалы <textarea name="materials" required maxLength={1000} className={input} defaultValue={initial?.materials ?? ''} /></label>
          <label>Ширина, см <input name="width" inputMode="decimal" required className={input} defaultValue={initial?.width_cm ?? ''} /></label>
          <label>Высота, см <input name="height" inputMode="decimal" required className={input} defaultValue={initial?.height_cm ?? ''} /></label>
          <label>Студия <select name="studio" required className={input} defaultValue={initial?.studio_id ?? ''}>
            <option value="">Выберите студию</option>
            {initial?.studio_id && !studios.some((studio) => studio.id === initial.studio_id) &&
              <option value={initial.studio_id}>{initial.studio_title}</option>}
            {studios.map((studio) => <option key={studio.id} value={studio.id}>{studio.title}</option>)}
          </select></label>
          <div className="flex flex-wrap gap-2">
            {photoIds.map((id, index) => (
              <div key={id} className="space-y-1">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img alt={`Фото ${index + 1}`} src={toApiUrl(`/api/v1/shop/painting-photos/${id}/file/preview`)} className="h-20 w-20 object-contain" />
                <button type="button" className={button} aria-label={`Убрать фото ${index + 1}`} onClick={() => setPhotoIds(photoIds.filter((photo) => photo !== id))}>Убрать</button>
                {index > 0 && <button type="button" className={button} aria-label={`Поднять фото ${index + 1}`} onClick={() => {
                  const next = [...photoIds];
                  [next[index - 1], next[index]] = [next[index], next[index - 1]];
                  setPhotoIds(next);
                }}>↑</button>}
              </div>
            ))}
          </div>
          <button type="button" className={button} onClick={() => setPicker(true)}>Добавить фото</button>
          {picker && <MediaLibrary open purpose="painting" mode="multiple" onClose={() => setPicker(false)}
            onSelect={(files) => { setPhotoIds(Array.from(new Set([...photoIds, ...files.map((file) => file.id)]))); setPicker(false); }} />}
        </>
      )}
      {saleEditor && !offer?.sold && <fieldset className="grid gap-2 rounded border p-3">
        <legend>Продажа картины</legend>
        <label>Сотрудник-автор <select name="sale_author_id" className={input} disabled={pending || authors.isPending}>
          <option value="">Без сотрудника-автора</option>
          {authors.data?.map((author) => <option key={author.id} value={author.id}>{author.first_name} {author.last_name}</option>)}
        </select></label>
        {authors.isError && <button type="button" className={button} onClick={() => void authors.refetch()}>Повторить загрузку сотрудников</button>}
        <p>Базовая цена для начисления: {offer?.price_rub} ₽</p>
        <div className="flex flex-wrap gap-2">
          <button type="submit" value="sale" formNoValidate className={button} disabled={pending || conflict || !authors.isSuccess}>Подтвердить продажу</button>
          <button type="button" className={button} disabled={pending} onClick={() => setSaleEditor(false)}>Отмена</button>
        </div>
      </fieldset>}
      {offer?.exclusion_reason && <p role="status">{offer.exclusion_reason === 'painting_photo_required' ? 'На витрине скрыта: нет фото.' : 'На витрине скрыта: студия недоступна.'}</p>}
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap gap-2">
        {conflict && <button type="button" className={button} disabled={pending} onClick={() => void reload()}>Загрузить актуальные данные</button>}
        <button type="submit" className={button} disabled={pending || conflict}>Сохранить</button>
        {offer && <button type="submit" value="publication" formNoValidate className={button} disabled={pending || conflict}>{offer.published ? 'Скрыть' : 'Опубликовать'}</button>}
        {offer?.kind === 'painting' && !offer.sold && !saleEditor && (
          <button type="button" className={button} disabled={pending || conflict} onClick={() => setSaleEditor(true)}>Отметить проданной</button>
        )}
        {offer?.kind === 'painting' && offer.sold && (
          <button type="submit" value="sale" formNoValidate className={button} disabled={pending || conflict}>Вернуть в наличие</button>
        )}
        <button type="button" className={button} onClick={() => void done()}>Закрыть</button>
      </div>
    </form>
  );
}

function Catalog() {
  const id = useSearchParams().get('offer') ?? undefined;
  const [page, setPage] = useState(1);
  const [editor, setEditor] = useState<AdminShopOffer | null>();
  const queryClient = useQueryClient();
  const queryKey = ['admin-catalog', page, id];
  const catalog = useQuery({ queryKey, queryFn: ({ signal }) => listAdminShopOffers(page, id, signal) });
  async function closeEditor(saved?: AdminShopOffer) {
    setEditor(undefined);
    if (saved) {
      // A save can finish before the first list response. Seed the cache with
      // the saved offer even when there is no previous page to update.
      await queryClient.cancelQueries({ queryKey: ['admin-catalog'] });
      queryClient.setQueryData<NonNullable<typeof catalog.data>>(queryKey, (current) => {
        if (!current) {
          if (page !== 1 || (id && id !== saved.id)) return current;
          return { items: [saved], total: 1, page, per_page: 20 };
        }
        const exists = current.items.some(item => item.id === saved.id);
        if (!exists && (page !== 1 || (id && id !== saved.id))) return current;
        return {
          ...current,
          total: current.total + (exists ? 0 : 1),
          items: exists ? current.items.map(item => item.id === saved.id ? saved : item)
            : [saved, ...current.items].slice(0, current.per_page),
        };
      });
      // Keep the saved row visible while the server refreshes the page.
      void queryClient.invalidateQueries({ queryKey: ['admin-catalog'] });
    }
  }
  return (
    <main className="space-y-4 p-4">
      <h1 className="text-xl font-semibold">Витрина</h1>
      {id && <Link href="/shop" className="underline">Все предложения</Link>}
      <button type="button" className={button} onClick={() => setEditor(null)}>Создать предложение</button>
      {editor !== undefined && <OfferForm key={editor?.id ?? 'new'} initial={editor} done={closeEditor} />}
      {catalog.isPending && <p role="status">Загрузка предложений…</p>}
      {catalog.isError && <button type="button" className={button} onClick={() => void catalog.refetch()}>Не удалось загрузить предложения. Повторить</button>}
      {catalog.data?.items.length === 0 && <p>Предложений пока нет</p>}
      <ul className="grid gap-2">
        {catalog.data?.items.map((offer) => <li key={offer.id} className="flex flex-wrap items-center gap-3 rounded border p-3">
          <button type="button" className="underline" onClick={() => setEditor(offer)}>{offer.title ?? `Сертификат ${offer.nominal_rub} ₽`}</button>
          <span>{offer.price_rub} ₽</span><span>{offer.published ? 'Опубликовано' : 'Скрыто'}</span>
          {offer.sold && <span>Продано</span>}
        </li>)}
      </ul>
      {catalog.data && <div className="flex gap-2">
        {page > 1 && <button className={button} onClick={() => setPage(page - 1)}>Назад</button>}
        {page * catalog.data.per_page < catalog.data.total && <button className={button} onClick={() => setPage(page + 1)}>Далее</button>}
      </div>}
    </main>
  );
}

export default function ShopAdminPage() {
  return <Suspense><Catalog /></Suspense>;
}
