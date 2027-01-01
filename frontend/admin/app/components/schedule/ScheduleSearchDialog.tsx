'use client';

import { useId, useState } from 'react';
import type { ScheduleAdminDTO } from '@memo/domain';
import { useScheduleData } from '@/contexts/schedule/ScheduleDataContext';
import { Modal } from '../shared/modal/Modal';
import { ActivityDetailsModal } from '../modal/ActivityDetailsModal';

export function ScheduleSearchDialog({ onClose }: { onClose: () => void }) {
  const { activities } = useScheduleData();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<ScheduleAdminDTO | null>(null);
  const titleId = useId();
  const term = query.trim().toLocaleLowerCase('ru');
  const matches = term ? activities.filter((activity) =>
    [activity.serviceTitle, activity.masterName, activity.locationName, activity.comment]
      .some((value) => value.toLocaleLowerCase('ru').includes(term))) : [];

  if (selected) return <ActivityDetailsModal isOpen mode="edit" activity={selected} onClose={onClose} />;

  return (
    <div role="dialog" aria-modal="true" aria-labelledby={titleId}
      className="fixed inset-0 z-[var(--z-popover)] flex items-center justify-center bg-black/30">
      <Modal title="Поиск по расписанию" titleId={titleId} onClose={onClose} size="small" fullScreenOnMobile>
        <div className="min-h-0 space-y-3 overflow-auto p-4">
          <input autoFocus aria-label="Поиск по расписанию" placeholder="Услуга, мастер или локация"
            className="w-full rounded-lg border border-line px-3 py-2" value={query}
            onChange={(event) => setQuery(event.target.value)} />
          <p className="text-xs text-ink-light">Поиск по загруженной неделе</p>
          {term && matches.length === 0 && <p>Ничего не найдено</p>}
          <ul className="space-y-1">
            {matches.map((activity) => <li key={activity.id}>
              <button type="button" className="w-full rounded-lg border border-line p-2 text-left text-sm hover:bg-surface"
                onClick={() => setSelected(activity)}>
                <span className="block font-medium">{activity.serviceTitle}</span>
                <span className="text-xs text-ink-light">{activity.date} {activity.time} · {activity.masterName} · {activity.locationName}</span>
              </button>
            </li>)}
          </ul>
        </div>
      </Modal>
    </div>
  );
}
