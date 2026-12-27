"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTableUrlState, type TableUrlConfig } from "@memo/url-state";
import {
  ApiError, createNotificationTemplate, deleteNotificationTemplate,
  listNotificationTemplates, previewNotificationTemplate, updateNotificationTemplate,
  type NotificationTemplate, type NotificationTemplateEvent, type NotificationTemplateInput,
  type NotificationTemplatePreview,
} from "@memo/api-client";

// #817 — one template event code per recipient role, on top of the legacy
// shared code; kept in sync with the api-client schema at compile time.
const EVENT_CODES = ["new_record", "new_record_client", "new_record_master", "new_record_admin"] as const satisfies readonly NotificationTemplateEvent[];
const EVENT_LABELS: Record<NotificationTemplateEvent, string> = {
  new_record: "Новая запись",
  new_record_client: "Новая запись — клиенту",
  new_record_master: "Новая запись — мастеру",
  new_record_admin: "Новая запись — администратору",
};

function isEventCode(value: string): value is NotificationTemplateEvent {
  return (EVENT_CODES as readonly string[]).includes(value);
}

const config = {
  event: { kind: "enum", values: EVENT_CODES, defaultValue: "" },
  channel: { kind: "enum", values: ["telegram", "universal"] as const, defaultValue: "" },
  page: { kind: "int", min: 1, max: 10000, defaultValue: 1 },
  per_page: { kind: "enum", values: [10, 20, 50] as const, defaultValue: 20 },
} satisfies TableUrlConfig;

const errorLabels: Record<string, string> = {
  NOTIFICATION_TEMPLATE_EXISTS: "Шаблон для этого события и канала уже существует",
  NOTIFICATION_DEFAULT_TEMPLATE_PROTECTED: "Дефолтный шаблон нельзя удалить или перенести",
  NOTIFICATION_TEMPLATE_RENDER_ERROR: "Текст шаблона не прошёл пробный рендер",
  NOTIFICATION_TEMPLATE_NOT_FOUND: "Шаблон больше не найден",
};

// GH #854 — static hint under the template body editor. SOURCE OF TRUTH for
// the allowed variables and filters is the backend validator
// (backend/src/notification/assembly.py: _PATHS/_SCALARS, the For rule,
// the filter set). When that whitelist is extended, extend these lists
// in the same change — the UI list is display-only and drifts otherwise.
const TEMPLATE_VARS = [
  "client.name", "client.phone", "client.id",
  "activity.start", "activity.duration", "activity.date_line",
  "service.title", "service.tariffs (цикл)", "tariffs (цикл, по гостям)",
  "total_price", "seats",
  "location.title", "location.address", "location.payment", "location.map_url",
  "master.name",
  "event.type", "event.occurred_at", "event.record_id",
] as const;
const TEMPLATE_FILTERS = [
  "fmt_dt («21.12.2026 15:00»)",
  "fmt_time («17:00»)",
  "money («1 500 ₽»)",
] as const;
// The For rule's loop locals (both tariff lists share one element shape).
const TEMPLATE_LOOP_VARS = ["t.title", "t.price", "t.description"] as const;
const TEMPLATE_MARKUP_NOTE =
  "Шаблон канала «telegram» использует HTML-разметку (<b>жирный</b>); " +
  "в примере money («1 500 ₽») разделитель тысяч и пробел перед знаком " +
  "в реальном рендере неразрывные.";

function message(error: unknown): string {
  if (error instanceof ApiError) return errorLabels[error.code ?? ""] ?? error.message;
  return "Не удалось выполнить действие";
}

function TemplatesContent() {
  const { state, update } = useTableUrlState(config);
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<NotificationTemplate | "new" | null>(null);
  const [form, setForm] = useState<NotificationTemplateInput>({
    event_type: "new_record", channel: "telegram", title: "", body: "",
  });
  const [preview, setPreview] = useState<NotificationTemplatePreview | null>(null);
  const [formError, setFormError] = useState("");
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<NotificationTemplate | null>(null);
  // GH #854 — after a successful «Пробный рендер» the result block sits below
  // the fold; scroll it into view once committed (useErrorReveal #839 pattern,
  // minimal local form: ref + bump counter + effect; optional call — jsdom
  // has no scrollIntoView).
  const previewRef = useRef<HTMLDivElement | null>(null);
  const [previewReveal, setPreviewReveal] = useState(0);
  useEffect(() => {
    if (previewReveal > 0) {
      previewRef.current?.scrollIntoView?.({ block: "start", behavior: "smooth" });
    }
  }, [previewReveal]);
  const params = {
    event: isEventCode(state.event) ? state.event : undefined,
    channel: state.channel === "telegram" ? "telegram" as const : state.channel === "universal" ? "universal" as const : undefined,
    page: state.page,
    per_page: state.per_page,
  };
  const query = useQuery({
    queryKey: ["notification-templates", params],
    queryFn: () => listNotificationTemplates(params),
  });

  const openForm = (row: NotificationTemplate | "new") => {
    setEditing(row);
    setForm(row === "new"
      ? { event_type: "new_record", channel: "telegram", title: "", body: "" }
      : { event_type: row.event_type, channel: row.channel, title: row.title, body: row.body });
    setPreview(null);
    setFormError("");
  };

  const runPreview = async () => {
    setBusy(true);
    setFormError("");
    try {
      setPreview(await previewNotificationTemplate({ event_type: form.event_type, channel: form.channel, body: form.body }));
      setPreviewReveal((reveal) => reveal + 1);
    } catch (error) {
      setPreview(null);
      setFormError(message(error));
    } finally { setBusy(false); }
  };

  const save = async () => {
    setBusy(true);
    setFormError("");
    try {
      const saved = editing === "new"
        ? await createNotificationTemplate(form)
        : await updateNotificationTemplate((editing as NotificationTemplate).id, form);
      setEditing(saved);
      setForm({ event_type: saved.event_type, channel: saved.channel, title: saved.title, body: saved.body });
      await queryClient.invalidateQueries({ queryKey: ["notification-templates"] });
    } catch (error) { setFormError(message(error)); }
    finally { setBusy(false); }
  };

  const remove = async () => {
    if (!deleting) return;
    setBusy(true);
    try {
      await deleteNotificationTemplate(deleting.id);
      setDeleting(null);
      if (editing !== "new" && editing?.id === deleting.id) setEditing(null);
      await queryClient.invalidateQueries({ queryKey: ["notification-templates"] });
    } catch (error) { setFormError(message(error)); setDeleting(null); }
    finally { setBusy(false); }
  };

  return <main className="space-y-5 p-4 md:p-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold">Шаблоны уведомлений</h1>
        <nav className="mt-2 flex gap-4 text-sm" aria-label="Раздел уведомлений">
          <Link href="/notifications/deliveries" className="text-brand underline">Отправки</Link>
          <Link href="/notifications/templates" aria-current="page" className="font-semibold">Шаблоны</Link>
        </nav>
      </div>
      <button type="button" className="rounded bg-brand px-3 py-2 text-white" onClick={() => openForm("new")}>Создать шаблон</button>
    </div>

    <div className="flex flex-wrap gap-3">
      <label className="text-sm">Событие
        <select data-testid="notification-template-event-filter" aria-label="Фильтр события" className="ml-2 rounded border p-2" value={state.event}
          onChange={event => update({ event: event.target.value as typeof state.event, page: 1 })}>
          <option value="">Все</option>
          {EVENT_CODES.map(code => <option key={code} value={code}>{EVENT_LABELS[code]}</option>)}
        </select>
      </label>
      <label className="text-sm">Канал
        <select data-testid="notification-template-channel-filter" aria-label="Фильтр канала" className="ml-2 rounded border p-2" value={state.channel}
          onChange={event => update({ channel: event.target.value as typeof state.channel, page: 1 })}>
          <option value="">Все</option><option value="universal">Универсальный</option><option value="telegram">Telegram</option>
        </select>
      </label>
    </div>

    {query.isLoading && <p role="status">Загрузка шаблонов…</p>}
    {query.isError && <p role="alert">Не удалось загрузить шаблоны</p>}
    {query.data && <>
      <div className="overflow-x-auto rounded border">
        <table data-testid="notification-templates-table" className="w-full min-w-[560px] text-left text-sm">
          <thead><tr className="border-b"><th className="p-3">Событие</th><th className="p-3">Канал</th><th className="p-3">Название</th><th className="p-3">Статус</th><th className="p-3">Действия</th></tr></thead>
          <tbody>{query.data.items.map(row => <tr key={row.id} data-testid={row.is_default ? "notification-template-default" : undefined} className="border-b">
            <td className="p-3">{EVENT_LABELS[row.event_type]}</td>
            <td className="p-3">{row.channel === "telegram" ? "Telegram" : "Универсальный"}</td>
            <td className="p-3">{row.title}</td>
            <td className="p-3">{row.is_default ? "Дефолт" : "—"}</td>
            <td className="p-3"><div className="flex gap-3">
              <button type="button" className="text-brand underline" onClick={() => openForm(row)}>Изменить</button>
              {!row.is_default && <button type="button" className="text-red-600 underline" onClick={() => setDeleting(row)}>Удалить</button>}
            </div></td>
          </tr>)}</tbody>
        </table>
      </div>
      {query.data.items.length === 0 && <p>Шаблоны по выбранным фильтрам не найдены</p>}
      <div className="flex items-center gap-3 text-sm">
        <button type="button" disabled={state.page <= 1} onClick={() => update({ page: state.page - 1 })}>Назад</button>
        <span>Страница {state.page}</span>
        <button type="button" disabled={state.page * state.per_page >= query.data.total} onClick={() => update({ page: state.page + 1 })}>Далее</button>
      </div>
    </>}

    {editing && <section data-testid="notification-template-form" className="max-w-3xl space-y-3 rounded border p-4" aria-label="Форма шаблона">
      <div className="flex justify-between"><h2 className="text-lg font-semibold">{editing === "new" ? "Новый шаблон" : "Редактировать шаблон"}</h2><button type="button" onClick={() => setEditing(null)}>Закрыть</button></div>
      <label className="block text-sm">Событие
        <select className="mt-1 w-full rounded border p-2" value={form.event_type} disabled={editing !== "new" && editing.is_default} onChange={event => setForm({ ...form, event_type: event.target.value as NotificationTemplateEvent })}>
          {EVENT_CODES.map(code => <option key={code} value={code}>{EVENT_LABELS[code]}</option>)}
        </select>
      </label>
      <label className="block text-sm">Канал
        <select className="mt-1 w-full rounded border p-2" value={form.channel ?? "universal"} disabled={editing !== "new" && editing.is_default} onChange={event => { setForm({ ...form, channel: event.target.value === "universal" ? null : "telegram" }); setPreview(null); }}>
          <option value="universal">Универсальный</option><option value="telegram">Telegram</option>
        </select>
      </label>
      <label className="block text-sm">Название<input className="mt-1 w-full rounded border p-2" value={form.title} maxLength={255} onChange={event => setForm({ ...form, title: event.target.value })} /></label>
      <label className="block text-sm">Текст<textarea className="mt-1 min-h-40 w-full rounded border p-2 font-mono" value={form.body} maxLength={16384} onChange={event => { setForm({ ...form, body: event.target.value }); setPreview(null); }} /></label>
      <div data-testid="notification-template-vars" className="space-y-1 rounded border bg-gray-50 p-3 text-xs" aria-label="Доступные переменные шаблона">
        <p><span className="font-semibold">Переменные: </span>
          {TEMPLATE_VARS.map(v => <code key={v} className="mr-1 rounded bg-white px-1 py-0.5">{v}</code>)}
        </p>
        <p><span className="font-semibold">Фильтры: </span>
          {TEMPLATE_FILTERS.map(f => <code key={f} className="mr-1 rounded bg-white px-1 py-0.5">{f}</code>)}
        </p>
        <p><span className="font-semibold">Внутри цикла по тарифам (t): </span>
          {TEMPLATE_LOOP_VARS.map(v => <code key={v} className="mr-1 rounded bg-white px-1 py-0.5">{v}</code>)}
        </p>
        <p>{TEMPLATE_MARKUP_NOTE}</p>
      </div>
      {formError && <p role="alert" className="text-red-600">{formError}</p>}
      <div className="flex gap-3"><button type="button" disabled={busy} className="rounded border p-2" onClick={runPreview}>Пробный рендер</button><button type="button" disabled={busy} className="rounded bg-brand p-2 text-white" onClick={save}>Сохранить</button></div>
      {preview && <div ref={previewRef} data-testid="notification-template-preview" className="space-y-2 rounded bg-gray-50 p-3">
        <p>Пробный рендер, сообщение не отправлено</p>
        {preview.samples.map(sample => <div key={sample.render_mode}><strong>{sample.render_mode === "none" ? "Простой текст" : "HTML"}</strong><pre className="whitespace-pre-wrap break-words">{sample.rendered_text}</pre></div>)}
      </div>}
    </section>}
    {deleting && <div role="dialog" aria-modal="true" aria-label="Удаление шаблона" className="rounded border p-4">
      <p>Удалить шаблон «{deleting.title}»?</p>
      <div className="mt-3 flex gap-3"><button type="button" disabled={busy} onClick={remove}>Удалить</button><button type="button" onClick={() => setDeleting(null)}>Отмена</button></div>
    </div>}
  </main>;
}

export default function TemplatesPage() {
  return <Suspense fallback={<p role="status">Загрузка шаблонов…</p>}><TemplatesContent /></Suspense>;
}
