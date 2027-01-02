'use client';

import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { apiResponse } from '@memo/api-client';
import { parseApiError } from '@/app/lib/api/parseApiError';
import { invalidateEntities } from '@/lib/invalidate';
import { MediaLibrary } from '@/app/components/shared/media-library/MediaLibrary';

interface Props {
  locationId: string;
  kind: 'hotel' | 'studio';
  label: string;
  present: boolean;
}

export function PrintLogoField({ locationId, kind, label, present }: Props) {
  const queryClient = useQueryClient();
  const [hasLogo, setHasLogo] = useState(present);
  const [version, setVersion] = useState(0);
  const [preview, setPreview] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [infoOpen, setInfoOpen] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const infoRef = useRef<HTMLSpanElement>(null);
  const path = `/api/v1/locations/${encodeURIComponent(locationId)}/print-logos/${kind}`;

  useEffect(() => {
    if (!infoOpen) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !infoRef.current?.contains(event.target)) setInfoOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setInfoOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [infoOpen]);

  useEffect(() => {
    setPreview(undefined);
    if (!hasLogo) return;
    const controller = new AbortController();
    let url: string | undefined;
    void apiResponse(path, { signal: controller.signal })
      .then((response) => response.blob())
      .then((blob) => {
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setPreview(url);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('Не удалось показать логотип');
      });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [hasLogo, path, version]);

  async function save(imageId?: string) {
    setBusy(true);
    setError('');
    try {
      if (imageId) {
        await apiResponse(`/api/v1/locations/${encodeURIComponent(locationId)}/print-logo-from-library/${encodeURIComponent(imageId)}`, { method: 'PUT' });
      } else {
        await apiResponse(path, { method: 'DELETE' });
      }
      setHasLogo(Boolean(imageId));
      setVersion((previous) => previous + 1);
      void invalidateEntities(queryClient, ['locations']);
    } catch (failure) {
      setError(parseApiError(failure).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <fieldset className="space-y-2 text-sm" disabled={busy}>
      <legend className="text-xs font-medium text-ink-light">
        {label}{' '}
        <span ref={infoRef} className="relative inline-flex align-middle">
          <button type="button" aria-label="Требования к логотипу" aria-expanded={infoOpen}
            className="flex h-4 w-4 items-center justify-center rounded-full border border-gray-400 text-[10px] text-gray-500"
            onClick={() => setInfoOpen((open) => !open)}>i</button>
          {infoOpen && <span className="absolute left-0 top-full z-[var(--z-base)] mt-1 w-64 rounded-lg border border-gray-200 bg-white p-3 text-sm font-normal text-gray-900 shadow-lg">
            До 800 × 800 пикселей и 1 МиБ. Для прозрачного фона загрузите PNG или WebP. Рекомендуемый размер 600 × 400 пикселей с сохранением пропорций.
          </span>}
        </span>
      </legend>
      {/* eslint-disable-next-line @next/next/no-img-element -- authenticated, local blob preview */}
      {preview && <img src={preview} alt={label} className="max-h-20 max-w-48 object-contain" />}
      <button type="button" className="rounded-lg border border-line px-3 py-2" onClick={() => setLibraryOpen(true)}>
        {hasLogo ? 'Заменить из медиатеки' : 'Выбрать из медиатеки'}
      </button>
      {libraryOpen && <MediaLibrary open purpose="general" mode="single" onClose={() => setLibraryOpen(false)}
        onSelect={(files) => { if (files[0]) void save(files[0].id); }} />}
      {hasLogo && <button type="button" className="text-brand underline" onClick={() => void save()}>Удалить</button>}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}
