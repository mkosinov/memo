"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  createShopOrder,
  getShopOffers,
  getShopPayment,
  startShopPayment,
  type ShopCheckout,
  type ShopOffer,
  type ShopOrder,
  type ShopPayment,
} from "@memo/api-client";

type CartItem = { id: string; offer: ShopOffer; inscription: string; unavailable: boolean };

const formatRubles = new Intl.NumberFormat("ru-RU", {
  style: "currency",
  currency: "RUB",
  maximumFractionDigits: 0,
});

const formatFractionalRubles = new Intl.NumberFormat('ru-RU', {
  style: 'currency',
  currency: 'RUB',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function formatCartRubles(amount: number) {
  return (Number.isInteger(amount) ? formatRubles : formatFractionalRubles).format(amount);
}

export function CertificateShop() {
  const search = useSearchParams();
  const active = search.get("category") === "certificates";
  const returnedOrder = search.get("order");
  const [offers, setOffers] = useState<ShopOffer[] | null>(null);
  const [nominal, setNominal] = useState("");
  const [catalogFailed, setCatalogFailed] = useState(false);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [sending, setSending] = useState(false);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [message, setMessage] = useState("");
  const [order, setOrder] = useState<ShopOrder | null>(null);
  const request = useRef<ShopCheckout | null>(null);
  const [payment, setPayment] = useState<ShopPayment | null>(null);
  const [paymentError, setPaymentError] = useState("");
  const [receiptContact, setReceiptContact] = useState("");
  const [paying, setPaying] = useState(false);
  const paymentOrderId = order?.id ?? returnedOrder;
  const paymentConfigured = order?.payment_configured !== false;

  const readPayment = useCallback(async (id: string) => {
    try {
      const key = sessionStorage.getItem(`memo:shop:checkout:${id}`) ?? "";
      setPayment(await getShopPayment(id, key));
      setPaymentError("");
    } catch (error) {
      setPaymentError(error instanceof ApiError && error.status === 404
        ? "Заказ недоступен в этом браузере"
        : "Не удалось проверить оплату. Попробуйте позже");
    }
  }, []);

  useEffect(() => {
    if (paymentOrderId && paymentConfigured) void readPayment(paymentOrderId);
  }, [paymentOrderId, paymentConfigured, readPayment]);

  async function pay(id: string) {
    if (paying) return;
    setPaying(true);
    setPaymentError("");
    try {
      const key = sessionStorage.getItem(`memo:shop:checkout:${id}`) ?? "";
      const result = await startShopPayment(id, key, receiptContact || undefined);
      setPayment(result);
      if (result.payment_url) window.location.assign(result.payment_url);
    } catch (error) {
      setPaymentError(error instanceof ApiError && error.code === "invalid_receipt_contact"
        ? "Укажите email для чека"
        : "Оплата временно недоступна");
    } finally {
      setPaying(false);
    }
  }
  const invalidInscription = cart.some(({ inscription }) =>
    Array.from(inscription).some(char => {
      const code = char.codePointAt(0) ?? 0;
      return (code < 32 && code !== 10)
        || (code >= 127 && code <= 159)
        || (code >= 0xd800 && code <= 0xdfff);
    }),
  );
  const inFlight = useRef(false);

  const refresh = useCallback(async (updateCartTerms: boolean) => {
    setCatalogFailed(false);
    try {
      const current = await getShopOffers();
      setOffers(current);
      if (updateCartTerms) {
        setCart(items => items.map(item => {
          const offer = current.find(offer => offer.id === item.offer.id);
          return offer ? { ...item, offer, unavailable: false } : { ...item, unavailable: true };
        }));
        setNeedsRefresh(false);
      }
    } catch {
      setCatalogFailed(true);
    }
  }, []);

  useEffect(() => {
    if (active) void refresh(false);
  }, [active, refresh]);

  useEffect(() => {
    if (!active) setNominal("");
  }, [active]);

  function updateCart(update: (items: CartItem[]) => CartItem[]) {
    request.current = null;
    setOrder(null);
    setPayment(null);
    setPaymentError("");
    setCart(update);
  }

  async function submit() {
    if (inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setMessage("");
    const checkout = request.current ?? {
      request_id: crypto.randomUUID(),
      items: cart.map(({ offer, inscription }) => ({
        offer_id: offer.id,
        kind: offer.kind,
        expected_price_rub: offer.price_rub,
        details: {
          expected_nominal_rub: offer.details.nominal_rub,
          expected_validity_days: offer.details.validity_days,
          inscription,
        },
      })),
    };
    request.current = checkout;
    try {
      const created = await createShopOrder(checkout);
      sessionStorage.setItem(`memo:shop:checkout:${created.id}`, checkout.request_id);
      setOrder(created);
      setCart([]);
      request.current = null;
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        request.current = null;
        if (error.code === "request_conflict") {
          setMessage("Проверьте корзину и снова подтвердите заказ.");
        } else {
          setNeedsRefresh(true);
          setMessage(
            error.code === "certificate_validity_not_configured"
              ? "Срок действия сертификатов пока не настроен. Попробуйте позже."
              : "Условия изменились. Проверьте обновлённую корзину и снова подтвердите заказ.",
          );
          await refresh(true);
        }
      } else {
        setMessage("Не удалось оформить заказ. Попробуйте ещё раз.");
      }
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  const visibleOffers = (offers ?? []).filter((offer) => !nominal || offer.details.nominal_rub === Number(nominal));

  return (
    <>
      {active && offers && offers.length > 0 && (
        <label className="flex flex-wrap items-center gap-2 text-sm">Номинал
          <select className="rounded-full border border-[#E0E0E1] px-3 py-1.5"
            value={nominal} onChange={(event) => setNominal(event.target.value)}>
            <option value="">Все номиналы</option>
            {Array.from(new Set(offers.map((offer) => offer.details.nominal_rub))).map((value) =>
              <option key={value} value={value}>{formatRubles.format(value)}</option>)}
          </select>
        </label>
      )}
      {active && <h2 className="text-xl font-semibold text-ink">Сертификаты</h2>}
      {active && (catalogFailed ? (
        <div role="alert">
          <p>Не удалось загрузить предложения.</p>
          <button type="button" className="underline" onClick={() => void refresh(needsRefresh)}>Повторить загрузку</button>
        </div>
      ) : offers === null ? (
        <p role="status">Загружаем предложения…</p>
      ) : visibleOffers.length === 0 ? (
        <p>Сейчас нет доступных сертификатов</p>
      ) : (
        <ul className="space-y-3">
          {visibleOffers.map(offer => (
            <li key={offer.id} className="rounded-xl border p-4">
              <p className="font-semibold">Номинал {formatRubles.format(offer.details.nominal_rub)}</p>
              <p>Цена {formatRubles.format(offer.price_rub)}</p>
              {offer.details.validity_days !== null && <p>Срок действия — {offer.details.validity_days} дн.</p>}
              <button
                type="button"
                className="mt-2 rounded-lg border px-3 py-2 disabled:opacity-50"
                disabled={sending || cart.length >= 20}
                onClick={() => updateCart(items => [
                  ...items,
                  { id: crypto.randomUUID(), offer, inscription: "", unavailable: false },
                ])}
              >
                Добавить в корзину
              </button>
            </li>
          ))}
        </ul>
      ))}
      {cart.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">Корзина</h2>
          {cart.map(item => (
            <div key={item.id} className="space-y-2 rounded-xl border p-4">
              <p>Сертификат {formatRubles.format(item.offer.details.nominal_rub)} · {formatRubles.format(item.offer.price_rub)}</p>
              {item.offer.details.validity_days !== null && <p>Срок действия — {item.offer.details.validity_days} дн.</p>}
              {item.unavailable && <p>Предложение больше недоступно. Удалите позицию, чтобы продолжить.</p>}
              <label className="block">
                Надпись
                <textarea
                  className="mt-1 block w-full rounded-lg border p-2"
                  value={item.inscription}
                  disabled={sending}
                  onChange={event => {
                    const inscription = Array.from(event.target.value).slice(0, 200).join("");
                    updateCart(items => items.map(row => row.id === item.id ? { ...row, inscription } : row));
                  }}
                />
              </label>
              <button
                type="button"
                className="text-sm underline"
                disabled={sending}
                onClick={() => updateCart(items => items.filter(row => row.id !== item.id))}
              >
                Удалить
              </button>
            </div>
          ))}
          <p className="font-semibold">Итого {formatCartRubles(cart.reduce((sum, item) => sum + (item.offer.price_kopecks ?? item.offer.price_rub * 100), 0) / 100)}</p>
          {invalidInscription && <p role="alert">Уберите недопустимые символы из надписи.</p>}
          <button
            type="button"
            className="w-full rounded-xl bg-ink px-4 py-3 font-semibold text-white disabled:opacity-50"
            disabled={sending || needsRefresh || invalidInscription || cart.some(item => item.unavailable)}
            onClick={() => void submit()}
          >
            Оформить заказ
          </button>
        </section>
      )}
      {message && <p role="alert">{message}</p>}
      {paymentOrderId && (
        <section className="rounded-xl border p-4">
          {order && <h2 className="font-semibold">Заказ создан</h2>}
          <p role="status">
            {payment?.status === "paid" || order?.status === "paid"
              ? "Заказ оплачен"
              : payment?.status === "needs_review"
                ? "Оплата на проверке"
                : payment?.status === "checking"
                  ? "Проверяем оплату"
                  : payment?.status === "failed"
                    ? "Оплата не прошла"
                    : "Ожидает оплаты"}
            {order && order.status !== "paid" && payment?.status !== "paid" && (
              <> · {formatCartRubles(order.total_kopecks === undefined ? order.total_rub : order.total_kopecks / 100)}</>
            )}
          </p>
          {(payment?.status === "needs_review" || paymentError) && (
            <p>Номер заказа {paymentOrderId}</p>
          )}
          {paymentError && <p role="alert">{paymentError}</p>}
          {(!paymentConfigured || payment?.status === "disabled") && <p>Оплата временно недоступна</p>}
          {(payment?.status === "available" || payment?.payment_url) && (
            <form onSubmit={event => {
              event.preventDefault();
              void pay(paymentOrderId);
            }}>
              {payment.receipt_contact_required && payment.status === "available" && (
                <label>
                  Email для чека
                  <input
                    type="email"
                    required
                    maxLength={64}
                    value={receiptContact}
                    onChange={event => setReceiptContact(event.target.value)}
                  />
                </label>
              )}
              <button type="submit" className="rounded-xl bg-ink px-4 py-3 text-white" disabled={paying}>
                Оплатить заказ
              </button>
            </form>
          )}
          {paymentConfigured && payment?.status !== "paid" && (
            <button type="button" className="underline" onClick={() => void readPayment(paymentOrderId)}>
              Проверить оплату
            </button>
          )}
        </section>
      )}
    </>
  );
}
