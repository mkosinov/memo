'use client';

import type { ReactNode } from 'react';
import { useClient } from '@/hooks/useClient';
import { formatPhoneDisplay } from '@memo/phone';

/**
 * Progressive client label for a record tab (spec §5.4, GH #140 US-2).
 *
 * Each record tab mounts its own `useClient(record.client_id)` observer, so
 * every tab — not just the active one — resolves its client (the old paged-map
 * lookup missed clients beyond the first page → «Без контакта»). Shared
 * `['client', id]` key dedupes across tabs of the same client and with
 * ClientQuickCard.
 *
 * States: «…» while pending → name (+phone secondary line) once resolved;
 * «Без контакта» ONLY on error OR an anonymous record (no client_id).
 */
export function ClientLabelById({
  clientId,
  trailing,
  singleLine = false,
}: {
  clientId: string | undefined;
  /** GH #761: a marker right after the client name (the «Записался онлайн»
   * icon) — rendered only on the resolved label. */
  trailing?: ReactNode;
  /** One line «Имя · +7 …» (mobile record header, owner request 18.12);
   * default keeps the two-line tab label (name over muted phone). */
  singleLine?: boolean;
}) {
  const { data, isPending, isError } = useClient(clientId);

  if (!clientId || isError) {
    return singleLine ? (
      <span className="truncate">Без контакта</span>
    ) : (
      <div className="flex flex-col min-w-0">
        <span className="truncate">Без контакта</span>
      </div>
    );
  }

  if (isPending || !data) {
    return singleLine ? (
      <span className="truncate">…</span>
    ) : (
      <div className="flex flex-col min-w-0">
        <span className="truncate">…</span>
      </div>
    );
  }

  const name = data.name?.trim();
  // GH #414 (spec §Форматирование, показ): the phone renders through the
  // shared display formatter — legacy spellings group like compacts, garbage
  // passes through verbatim. Whitespace-only stays «no phone» as before.
  const rawPhone = data.phone?.trim();
  const phone = rawPhone ? formatPhoneDisplay(rawPhone) : '';

  if (singleLine) {
    const label = name && phone ? `${name} · ${phone}` : name || phone || 'Дорогой гость';
    return (
      <span className="flex items-center gap-1 min-w-0 truncate">
        {label}
        {trailing}
      </span>
    );
  }

  return (
    <div className="flex flex-col min-w-0">
      <span className="flex items-center gap-1 min-w-0">
        <span className="truncate">{name || phone || 'Дорогой гость'}</span>
        {trailing}
      </span>
      {phone && <span className="text-xs text-ink-light truncate">{phone}</span>}
    </div>
  );
}