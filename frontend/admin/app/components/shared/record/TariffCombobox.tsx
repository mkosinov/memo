'use client';

import { useEffect, useRef, useState } from 'react';

interface TariffOption { id: string; title: string; price: number }

interface Props {
  tariffId: string | null;
  price: number;
  tariffs: TariffOption[];
  onChange: (tariffId: string | null, price: number) => void;
  testId?: string;
}

/**
 * A single compound field: editable tariff/price text and a native tariff
 * picker (including the mobile system picker). The display contains only the
 * tariff title, or the manual base price. The picker contains titles + prices.
 * Manual entry is a distinct tariff-less visit, not a discount.
 */
export function TariffCombobox({ tariffId, price, tariffs, onChange, testId }: Props) {
  const title = tariffs.find((tariff) => tariff.id === tariffId)?.title;
  const display = title ?? String(price);
  const [draft, setDraft] = useState(display);
  const dirty = useRef(false);
  useEffect(() => {
    setDraft(display);
    dirty.current = false;
  }, [display]);

  const commit = () => {
    if (!dirty.current) return;
    dirty.current = false;
    const value = draft.trim();
    const amount = Number(value);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(amount) || amount > 2147483647) {
      setDraft(display);
      return;
    }
    setDraft(String(amount));
    onChange(null, amount);
  };
  return (
    <div className="flex min-w-0 items-center rounded border bg-white focus-within:ring-1 focus-within:ring-brand"
      style={{ borderColor: 'var(--line)' }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) commit();
      }}>
      <input
        type="text"
        inputMode="numeric"
        aria-label="Тариф или своя цена"
        title="Выберите тариф или введите цену вручную"
        className="min-w-0 flex-1 bg-transparent px-2 py-0.5 text-sm outline-none max-md:min-h-11"
        value={draft}
        data-testid={testId ? `${testId}-manual` : undefined}
        onFocus={(event) => event.target.select()}
        onChange={(event) => { dirty.current = true; setDraft(event.target.value); }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commit();
          if (event.key === 'Escape') {
            dirty.current = false;
            setDraft(display);
          }
        }}
      />
      <div className="relative w-6 shrink-0">
      <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-ink-mid" aria-hidden="true">⌄</span>
      <select
        aria-label="Тариф"
        title="Выбрать тариф"
        data-testid={testId}
        value={tariffId ?? ''}
        className="relative w-full cursor-pointer appearance-none bg-transparent text-transparent text-sm outline-none max-md:min-h-11"
        onChange={(event) => {
          dirty.current = false;
          const selected = tariffs.find((tariff) => tariff.id === event.target.value);
          setDraft(selected?.title ?? String(price));
          onChange(selected?.id ?? null, selected?.price ?? price);
        }}
      >
        <option className="text-ink" value="">Без тарифа</option>
        {tariffs.map((tariff) => (
          <option className="text-ink" key={tariff.id} value={tariff.id}>{tariff.title} ({tariff.price} ₽)</option>
        ))}
      </select>
      </div>
    </div>
  );
}
