'use client';

import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { apiResponse } from '@memo/api-client';
import { parseApiError } from '@/app/lib/api/parseApiError';
import { invalidateEntities } from '@/lib/invalidate';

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
  const path = `/api/v1/locations/${encodeURIComponent(locationId)}/print-logos/${kind}`;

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

  async function save(file?: File) {
    setBusy(true);
    setError('');
    try {
      if (file) {
        const body = new FormData();
        body.set('file', file);
        await apiResponse(path, { method: 'PUT', body });
      } else {
        await apiResponse(path, { method: 'DELETE' });
      }
      setHasLogo(Boolean(file));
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
      <legend className="text-xs font-medium text-ink-light">{label}</legend>
      {/* eslint-disable-next-line @next/next/no-img-element -- authenticated, local blob preview */}
      {preview && <img src={preview} alt={label} className="max-h-20 max-w-48 object-contain" />}
      <input
        aria-label={label}
        type="file"
        accept="image/png,image/jpeg"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void save(file);
        }}
      />
      {hasLogo && <button type="button" className="text-brand underline" onClick={() => void save()}>Удалить</button>}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}
