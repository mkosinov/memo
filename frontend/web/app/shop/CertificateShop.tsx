"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  createShopOrder,
  getShopOffers,
  type ShopCheckout,
  type ShopOffer,
  type ShopOrder,
} from "@memo/api-client";

type CartItem = { id: string; offer: ShopOffer; inscription: string; unavailable: boolean };

const formatRubles = new Intl.NumberFormat("ru-RU", {
  style: "currency",
  currency: "RUB",
  maximumFractionDigits: 0,
});

export function CertificateShop() {
  const active = useSearchParams().get("category") === "certificates";
  const [offers, setOffers] = useState<ShopOffer[] | null>(null);
  const [catalogFailed, setCatalogFailed] = useState(false);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [sending, setSending] = useState(false);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [message, setMessage] = useState("");
  const [order, setOrder] = useState<ShopOrder | null>(null);
  const request = useRef<ShopCheckout | null>(null);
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

  function updateCart(update: (items: CartItem[]) => CartItem[]) {
    request.current = null;
    setOrder(null);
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
      setOrder(await createShopOrder(checkout));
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

  return (
    <>
      {active ? (
        <Link href="/shop" className="text-sm underline text-ink-mid">Все товары</Link>
      ) : (
        <Link href="/shop?category=certificates" className="block rounded-xl border p-4 font-semibold text-ink">
          Сертификаты
        </Link>
      )}
      {active && <h2 className="text-xl font-semibold text-ink">Сертификаты</h2>}
      {active && (catalogFailed ? (
        <div role="alert">
          <p>Не удалось загрузить предложения.</p>
          <button type="button" className="underline" onClick={() => void refresh(needsRefresh)}>Повторить загрузку</button>
        </div>
      ) : offers === null ? (
        <p role="status">Загружаем предложения…</p>
      ) : offers.length === 0 ? (
        <p>Сейчас нет доступных сертификатов</p>
      ) : (
        <ul className="space-y-3">
          {offers.map(offer => (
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
          <p className="font-semibold">Итого {formatRubles.format(cart.reduce((sum, item) => sum + item.offer.price_rub, 0))}</p>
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
      {order && (
        <section role="status" className="rounded-xl border p-4">
          <h2 className="font-semibold">Заказ создан</h2>
          <p>Ожидает оплаты · {formatRubles.format(order.total_rub)}</p>
        </section>
      )}
    </>
  );
}
