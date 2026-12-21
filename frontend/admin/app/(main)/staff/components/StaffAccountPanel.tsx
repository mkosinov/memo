'use client';

import { useRef, useState } from 'react';
import { attachStaffAccount, getStaffById, previewStaffAccount } from '@memo/api-client';
import type { StaffAccountPreview, StaffResponse, UserRole } from '@memo/api-client';
import { PhoneField, phoneCompact, phoneIsComplete, type PhoneFieldValue } from '@memo/phone/components';
import { parseStoredPhone } from '@memo/phone';
import { parseApiError } from '@/app/lib/api/parseApiError';

const roleName: Record<UserRole, string> = { admin: 'Администратор', master: 'Мастер' };

export function StaffAccountPanel({
  staff,
  disabled,
  onAttached,
  onIssueLink,
  onDirtyChange,
}: {
  staff: StaffResponse;
  disabled: boolean;
  onAttached: (staff: StaffResponse) => void;
  onIssueLink?: (userId: string) => Promise<unknown>;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [previewPending, setPreviewPending] = useState(false);
  const [attachPending, setAttachPending] = useState(false);
  const [phone, setPhone] = useState<PhoneFieldValue>(() => ({ ...parseStoredPhone(''), pristine: false }));
  const [preview, setPreview] = useState<StaffAccountPreview | null>(null);
  const [role, setRole] = useState<UserRole>('admin');
  const [mode, setMode] = useState<'create' | 'attach' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retryBusy, setRetryBusy] = useState(false);
  const previewRequest = useRef(0);
  const confirming = useRef(false);

  if (staff.archived) {
    return <p className="text-sm" style={{ color: 'var(--ink-light)' }}>Восстановите сотрудника, чтобы подключить учётную запись.</p>;
  }

  const checkPhone = async () => {
    const requestId = ++previewRequest.current;
    const requestedPhone = phoneCompact(phone);
    setError(null);
    setRetryBusy(false);
    setPreview(null);
    setPreviewPending(true);
    try {
      const result = await previewStaffAccount(staff.id, requestedPhone);
      if (requestId !== previewRequest.current) return;
      setPreview(result);
      setRole(result.suggested_role);
    } catch (err) {
      if (requestId !== previewRequest.current) return;
      setError(parseApiError(err).message);
    } finally {
      setPreviewPending(false);
    }
  };

  const attach = async () => {
    if ((!preview && mode !== 'create') || disabled || confirming.current) return;
    confirming.current = true;
    setError(null);
    setAttachPending(true);
    try {
      const updated = await attachStaffAccount(staff.id, {
          phone: phoneCompact(phone),
          role,
          expected_user_id: preview?.candidate?.id ?? null,
          expected_role: preview?.candidate?.role ?? null,
      });
      onAttached(updated);
      if (preview?.candidate == null && updated.account && onIssueLink) {
        try { await onIssueLink(updated.account.id); }
        catch { setError('Учётная запись сохранена, но ссылку не удалось выдать. Повторите выдачу отдельно.'); }
      }
      setPreview(null);
      setMode(null);
      setPhone({ ...parseStoredPhone(''), pristine: false });
      onDirtyChange(false);
    } catch (err) {
      const parsed = parseApiError(err);
      setError(parsed.message);
      setRetryBusy(parsed.code === 'STAFF_ACCOUNT_BUSY');
      if (parsed.code === 'STAFF_ACCOUNT_CONFLICT') {
        onAttached(await getStaffById(staff.id));
        setPreview(null);
      } else if (parsed.code === 'STAFF_ACCOUNT_STALE') {
        setPreview(null);
      }
    } finally {
      confirming.current = false;
      setAttachPending(false);
    }
  };

  const completePhone = phone.country !== null && phoneIsComplete(phone);

  return (
    <section className="space-y-3 rounded-lg border px-3 py-3" style={{ borderColor: 'var(--line)' }}>
      <h3 className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--ink-light)' }}>Учётная запись</h3>
      <p className="text-sm" style={{ color: 'var(--ink-mid)' }}>Учётная запись не подключена</p>
      {mode === null ? (
        <div className="flex flex-wrap gap-2">
          <button type="button" className="rounded-lg border px-3 py-2 text-sm" onClick={() => { setMode('create'); onDirtyChange(true); }}>Создать учётную запись</button>
          <button type="button" className="rounded-lg border px-3 py-2 text-sm" onClick={() => { setMode('attach'); onDirtyChange(true); }}>Подключить существующую</button>
        </div>
      ) : (
        <div className="space-y-3">
          <label className="flex flex-col gap-1 text-xs font-medium">Телефон *</label>
          <PhoneField id="staff-attach-phone" value={phone} onChange={(value) => { previewRequest.current += 1; setPhone(value); setPreview(null); onDirtyChange(true); }} inputTestId="staff-attach-phone-input" />
          {mode === 'attach' && <button type="button" className="rounded-lg border px-3 py-2 text-sm" disabled={!completePhone || previewPending || disabled} onClick={() => void checkPhone()}>{previewPending ? 'Проверка…' : 'Проверить телефон'}</button>}
          {mode === 'attach' && preview && (
            preview.candidate ? <div className="space-y-2 rounded-lg bg-slate-50 p-3 text-sm">
              <p>{preview.candidate.phone}{preview.candidate.client_name ? ` · Клиент: ${preview.candidate.client_name}` : ''}</p>
              {preview.candidate.staff_id && preview.candidate.staff_id !== staff.id && <p className="text-red-700">Учётная запись подключена к другому сотруднику</p>}
              {!preview.candidate.is_active && <p className="text-red-700">Учётная запись архивирована</p>}
              {preview.candidate.role ? <p>Роль: {roleName[preview.candidate.role]}</p> : <RoleSelect role={role} onChange={(next) => { setRole(next); onDirtyChange(true); }} />}
            </div> : <div className="space-y-2"><p className="text-sm">Пользователь не найден</p><button type="button" className="rounded-lg border px-3 py-2 text-sm" onClick={() => setMode('create')}>Создать учётную запись</button></div>
          )}
          {(mode === 'create' || preview?.candidate === null) && <RoleSelect role={role} onChange={(next) => { setRole(next); onDirtyChange(true); }} />}
          {preview?.candidate && (preview.candidate.staff_id === null || preview.candidate.staff_id === staff.id) && preview.candidate.is_active && (
            <p className="text-xs" style={{ color: 'var(--ink-light)' }}>Пользователь получит доступ сотрудника с выбранной ролью. Существующий пароль сохранится</p>
          )}
          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
          <div className="flex gap-2">
            <button type="button" className="rounded-lg border px-3 py-2 text-sm" onClick={() => { setMode(null); setPreview(null); setError(null); setPhone({ ...parseStoredPhone(''), pristine: false }); onDirtyChange(false); }}>Отмена</button>
            {(mode === 'create' || (preview?.candidate && preview.candidate.is_active && (preview.candidate.staff_id === null || preview.candidate.staff_id === staff.id))) && (
              <button type="button" className="rounded-lg px-3 py-2 text-sm text-white disabled:opacity-50" style={{ backgroundColor: 'var(--brand)' }} disabled={!completePhone || disabled || attachPending} onClick={() => void attach()}>{attachPending ? 'Подключение…' : retryBusy ? 'Повторить подключение' : mode === 'create' ? 'Создать и подключить' : 'Подключить учётную запись'}</button>
            )}
          </div>
        </div>
      )}
      {disabled && <p className="text-xs text-amber-700">Сначала сохраните изменения сотрудника</p>}
    </section>
  );
}

function RoleSelect({ role, onChange }: { role: UserRole; onChange: (role: UserRole) => void }) {
  return <label className="flex flex-col gap-1 text-xs">Роль<select className="rounded-lg border px-3 py-2 text-sm" value={role} onChange={(e) => onChange(e.target.value as UserRole)}><option value="admin">Администратор</option><option value="master">Мастер</option></select></label>;
}
