"use client";

import { Suspense, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTableUrlState, type TableUrlConfig } from "@memo/url-state";
import {
  ApiError,
  getNotificationDelivery,
  listNotificationDeliveries,
  resendNotification,
  type NotificationDelivery,
  type NotificationDeliveryDetail,
  type NotificationDeliveryRecipientType,
  type NotificationDeliveryState,
} from "@memo/api-client";

const config = {
  state: {
    kind: "enum",
    values: ["sent", "not_sent", "unknown", "in_flight", "skipped"] as const,
    defaultValue: "",
  },
  event: { kind: "enum", values: ["new_record"] as const, defaultValue: "" },
  period: {
    kind: "datePair",
    fromName: "date_from",
    toName: "date_to",
    defaults: () => ({ from: null, to: null }),
  },
  page: { kind: "int", min: 1, max: 10000, defaultValue: 1 },
  per_page: {
    kind: "enum",
    values: [10, 20, 50, 100] as const,
    defaultValue: 20,
  },
} satisfies TableUrlConfig;

const stateLabels: Record<NotificationDeliveryState, string> = {
  sent: "Отправлено",
  not_sent: "Не отправлено",
  unknown: "Результат неизвестен",
  in_flight: "В работе",
  skipped: "Пропущено",
};
const skipLabels: Record<string, string> = {
  notify_off: "Оповещения выключены",
  no_recipient: "Нет получателя",
  no_consent: "Нет согласия",
  past_event: "Событие в прошлом",
};
const recipientLabels: Record<NotificationDeliveryRecipientType, string> = {
  client: "Клиент",
  master: "Мастер",
  admin: "Администратор",
};
const receiptLabels: Record<string, string> = {
  read: "Прочитано",
  delivered: "Доставлено",
  delivery_failed: "Ошибка доставки",
};
const resendErrorLabels: Record<string, string> = {
  NOTIFICATION_DELIVERY_NOT_FOUND: "Доставка больше не найдена",
  NOTIFICATION_RESEND_STATE_INVALID: "Повтор для этого состояния недоступен",
  NOTIFICATION_RECORD_MISSING: "Запись больше не найдена",
  NOTIFICATION_RESEND_NO_RECIPIENT: "Получатель или адрес больше не доступны",
  NOTIFICATION_TEMPLATE_MISSING: "Шаблон больше не доступен",
  NOTIFICATION_STACK_DISABLED: "Отправка уведомлений отключена",
};
const dateTime = (value: string | null) =>
  value ? new Date(value).toLocaleString("ru-RU") : "—";
const eventLabel = (event: string) =>
  event === "new_record" ? "Новая запись" : event;
const receiptLabel = (status: string | null, supported: boolean) =>
  !supported
    ? "Квитанция недоступна"
    : status
      ? (receiptLabels[status] ?? status)
      : "Квитанция ещё не получена";
const reason = (item: NotificationDelivery) => {
  if (item.state === "skipped")
    return item.skip_reason
      ? (skipLabels[item.skip_reason] ?? item.skip_reason)
      : "Причина не указана";
  if (item.state === "unknown")
    return `Исход не подтверждён${item.last_error ? `: ${item.last_error}` : ""}`;
  if (item.state === "not_sent") return item.last_error ?? "Причина не указана";
  return "—";
};

function Detail({
  detail,
  loading,
  error,
  onClose,
  onResend,
}: {
  detail?: NotificationDeliveryDetail;
  loading: boolean;
  error: boolean;
  onClose: () => void;
  onResend: () => void;
}) {
  return (
    <aside
      data-testid="notifications-detail-panel"
      className="fixed inset-0 z-[var(--z-popover)] overflow-y-auto border-l p-4 shadow-xl md:static md:z-auto md:w-[360px] md:min-w-[360px] md:shadow-none"
      style={{ backgroundColor: "var(--white)", borderColor: "var(--line)" }}
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Детали отправки</h2>
        <button type="button" onClick={onClose} aria-label="Закрыть детали">
          Закрыть
        </button>
      </div>
      {loading && (
        <p role="status" className="py-6">
          Загрузка деталей...
        </p>
      )}
      {error && (
        <p role="alert" className="py-6">
          Не удалось загрузить детали
        </p>
      )}
      {detail && !loading && (
        <div className="space-y-4 py-4 text-sm">
          <div>
            <p className="font-medium">
              {eventLabel(detail.event.type)} · {stateLabels[detail.state]}
            </p>
            <p>{dateTime(detail.created_at)}</p>
            <p>
              {detail.client?.name ?? "Клиент удалён"} ·{" "}
              {detail.address ?? "Адрес не сохранён"}
            </p>
            <p>{reason(detail)}</p>
          </div>
          <section>
            <h3 className="font-semibold">Текст</h3>
            <p className="whitespace-pre-wrap break-words">
              {detail.text ||
                (detail.state === "skipped"
                  ? "Текст не формировался"
                  : "Текст недоступен")}
            </p>
          </section>
          <section>
            <h3 className="font-semibold">Задачи и попытки</h3>
            {detail.chain.map((task) => (
              <div
                key={task.id}
                className="mt-2 rounded border p-2"
                style={{ borderColor: "var(--line)" }}
              >
                <p>
                  {task.channel} · {task.status} · {dateTime(task.created_at)}
                </p>
                {task.last_error && (
                  <p className="break-words">Ошибка: {task.last_error}</p>
                )}
                {task.attempts.length === 0 && <p>Попыток нет</p>}
                {task.attempts.map((attempt, index) => (
                  <p
                    key={`${attempt.occurred_at}-${index}`}
                    className="mt-1 break-words"
                  >
                    {dateTime(attempt.occurred_at)} · {attempt.stage} ·{" "}
                    {attempt.outcome ?? "Без результата"}
                    {attempt.error ? ` · ${attempt.error}` : ""}
                  </p>
                ))}
              </div>
            ))}
          </section>
          <section>
            <h3 className="font-semibold">Сообщения и квитанции</h3>
            {detail.messages.length === 0 && <p>Сообщений нет</p>}
            {detail.messages.map((message, index) => (
              <div
                key={`${message.sent_at}-${index}`}
                className="mt-2 rounded border p-2"
                style={{ borderColor: "var(--line)" }}
              >
                <p>
                  {message.channel} · отправлено {dateTime(message.sent_at)}
                </p>
                <p>Источник отправки: {message.source}</p>
                <p>
                  {receiptLabel(
                    message.recipient_status,
                    message.recipient_status_supported,
                  )}
                </p>
                <p>Источник статуса: {message.status_source ?? "—"}</p>
                <p>Обнаружено: {dateTime(message.status_observed_at)}</p>
                <p>
                  Поддерживаемые квитанции:{" "}
                  {message.supported_receipts
                    .map((status) => receiptLabels[status] ?? status)
                    .join(", ") || "нет"}
                </p>
              </div>
            ))}
          </section>
          {detail.is_legacy && <p>Квитанции для старой отправки недоступны</p>}
          {(["sent", "not_sent", "unknown"] as string[]).includes(
            detail.state,
          ) && (
            <button
              type="button"
              data-testid="notifications-resend-button"
              onClick={onResend}
              className="rounded bg-brand px-3 py-2 text-white"
            >
              Отправить повторно
            </button>
          )}
        </div>
      )}
    </aside>
  );
}

function DeliveriesContent() {
  const { state, update } = useTableUrlState(config);
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<NotificationDeliveryDetail | null>(
    null,
  );
  const [checking, setChecking] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");
  const params = {
    state: (state.state || undefined) as NotificationDeliveryState | undefined,
    event: state.event || undefined,
    date_from: state.period.from || undefined,
    date_to: state.period.to || undefined,
    page: state.page,
    per_page: state.per_page,
  };
  const list = useQuery({
    queryKey: ["notification-deliveries", params],
    queryFn: () => listNotificationDeliveries(params),
  });
  const detail = useQuery({
    queryKey: ["notification-delivery", selectedId],
    queryFn: () => getNotificationDelivery(selectedId!),
    enabled: !!selectedId,
  });
  const filtered = !!(
    state.state ||
    state.event ||
    state.period.from ||
    state.period.to
  );
  const openConfirm = async () => {
    if (!selectedId) return;
    setChecking(true);
    setSendError("");
    try {
      const fresh = await getNotificationDelivery(selectedId);
      queryClient.setQueryData(["notification-delivery", selectedId], fresh);
      if (["sent", "not_sent", "unknown"].includes(fresh.state))
        setConfirm(fresh);
      else setSendError("Повтор для этого состояния недоступен");
    } catch (error) {
      setSendError(
        error instanceof ApiError
          ? (resendErrorLabels[error.code ?? ""] ?? error.message)
          : "Не удалось обновить детали",
      );
    } finally {
      setChecking(false);
    }
  };
  const send = async () => {
    if (!confirm || sending) return;
    setSending(true);
    setSendError("");
    try {
      const result = await resendNotification(confirm.id);
      setConfirm(null);
      setSelectedId(result.id);
      await queryClient.invalidateQueries({
        queryKey: ["notification-deliveries"],
      });
    } catch (error) {
      setSendError(
        error instanceof ApiError
          ? (resendErrorLabels[error.code ?? ""] ?? error.message)
          : "Не удалось создать повтор",
      );
      setConfirm(null);
    } finally {
      setSending(false);
    }
  };
  return (
    <div
      className="flex min-h-0 flex-1 overflow-hidden"
      style={{ color: "var(--ink)" }}
    >
      <main className="min-w-0 flex-1 overflow-y-auto p-4 space-y-4">
        <h1 className="text-lg font-semibold">Доставки уведомлений</h1>
        <div
          className="flex flex-wrap gap-2 rounded-xl border p-4"
          style={{
            backgroundColor: "var(--white)",
            borderColor: "var(--line)",
          }}
        >
          <select
            data-testid="notifications-filter-state"
            aria-label="Исход отправки"
            value={state.state}
            onChange={(event) =>
              update({
                state: event.target.value as NotificationDeliveryState | "",
                page: 1,
              })
            }
            className="rounded border p-2"
          >
            <option value="">Все исходы</option>
            {Object.entries(stateLabels).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
          <select
            data-testid="notifications-filter-event"
            aria-label="Событие"
            value={state.event}
            onChange={(event) =>
              update({
                event: event.target.value as "new_record" | "",
                page: 1,
              })
            }
            className="rounded border p-2"
          >
            <option value="">Все события</option>
            <option value="new_record">Новая запись</option>
          </select>
          <input
            data-testid="notifications-filter-date-from"
            aria-label="Дата с"
            type="date"
            value={state.period.from ?? ""}
            onChange={(event) =>
              update({
                period: {
                  from: event.target.value || null,
                  to: state.period.to,
                },
                page: 1,
              })
            }
            className="rounded border p-2"
          />
          <input
            data-testid="notifications-filter-date-to"
            aria-label="Дата по"
            type="date"
            value={state.period.to ?? ""}
            onChange={(event) =>
              update({
                period: {
                  from: state.period.from,
                  to: event.target.value || null,
                },
                page: 1,
              })
            }
            className="rounded border p-2"
          />
        </div>
        {sendError && (
          <p role="alert" className="rounded border p-2 text-red-700">
            {sendError}
          </p>
        )}
        <div
          className="overflow-x-auto rounded-xl border"
          style={{
            backgroundColor: "var(--white)",
            borderColor: "var(--line)",
          }}
        >
          <table
            data-testid="notifications-deliveries-table"
            className="w-full min-w-[900px] text-left text-sm"
          >
            <thead>
              <tr className="border-b">
                <th className="p-3">Время</th>
                <th className="p-3">Событие</th>
                <th className="p-3">Получатель</th>
                <th className="p-3">Канал</th>
                <th className="p-3">Исход отправки</th>
                <th className="p-3">Сведения о получателе</th>
                <th className="p-3">Причина</th>
              </tr>
            </thead>
            <tbody>
              {list.data?.items.map((item) => (
                <tr
                  key={item.id}
                  data-testid="notifications-delivery-row"
                  onClick={() => {
                    setSelectedId(item.id);
                    setConfirm(null);
                    setSendError("");
                  }}
                  className="cursor-pointer border-b hover:bg-black/5"
                >
                  <td className="p-3">{dateTime(item.created_at)}</td>
                  <td className="p-3">{eventLabel(item.event.type)}</td>
                  <td className="p-3">
                    {recipientLabels[item.recipient.type]}
                    {item.recipient.name && (
                      <>
                        <br />
                        {item.recipient.name}
                      </>
                    )}
                  </td>
                  <td className="p-3">{item.channels.join(", ") || "—"}</td>
                  <td className="p-3">{stateLabels[item.state]}</td>
                  <td className="p-3">
                    {receiptLabel(
                      item.recipient_status,
                      item.recipient_status_supported,
                    )}
                  </td>
                  <td className="p-3">{reason(item)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {list.isLoading && (
            <p role="status" className="p-4">
              Загрузка доставок...
            </p>
          )}
          {list.isError && (
            <p role="alert" className="p-4">
              Не удалось загрузить доставки
            </p>
          )}
          {list.data?.items.length === 0 && (
            <p className="p-4">
              {filtered ? "По выбранным условиям доставок нет" : "Нет доставок"}
            </p>
          )}
        </div>
        {list.data && list.data.total > 0 && (
          <div className="flex items-center gap-3">
            <button
              type="button"
              disabled={state.page <= 1}
              onClick={() => update({ page: state.page - 1 })}
            >
              Назад
            </button>
            <span>
              Страница {state.page} из{" "}
              {Math.max(1, Math.ceil(list.data.total / state.per_page))}
            </span>
            <button
              type="button"
              disabled={
                state.page >= Math.ceil(list.data.total / state.per_page)
              }
              onClick={() => update({ page: state.page + 1 })}
            >
              Далее
            </button>
          </div>
        )}
      </main>
      {selectedId && (
        <Detail
          key={selectedId}
          detail={detail.data}
          loading={detail.isLoading || checking}
          error={detail.isError}
          onClose={() => {
            setSelectedId(null);
            setConfirm(null);
          }}
          onResend={openConfirm}
        />
      )}
      {confirm && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Подтвердить повтор"
          className="fixed inset-0 z-[var(--z-modal)] flex items-center justify-center bg-black/50 p-4"
        >
          <div
            className="w-full max-w-md space-y-4 rounded-xl p-5"
            style={{ backgroundColor: "var(--white)" }}
          >
            <h2 className="text-lg font-semibold">Повторная отправка</h2>
            <p>
              Текст и адрес могут измениться: новая отправка использует текущие
              данные.
            </p>
            {confirm.state === "sent" && (
              <p>
                Сообщение уже было отправлено. Получатель может получить его
                повторно.
              </p>
            )}
            {confirm.state === "unknown" && (
              <p>
                Исход прежней отправки неизвестен. Сообщение могло уйти;
                Возможен дубль.
              </p>
            )}
            <div className="flex justify-end gap-3">
              <button
                type="button"
                disabled={sending}
                onClick={() => setConfirm(null)}
              >
                Отмена
              </button>
              <button
                type="button"
                disabled={sending}
                onClick={send}
                className="rounded bg-brand px-3 py-2 text-white"
              >
                {sending ? "Отправка..." : "Отправить повторно"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function NotificationsDeliveriesPage() {
  return (
    <Suspense fallback={<div className="p-4">Загрузка...</div>}>
      <DeliveriesContent />
    </Suspense>
  );
}
