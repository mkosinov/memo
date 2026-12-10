export interface CounterStepperProps {
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
}

/** «− значение +» одним блоком: светлая подложка-«таблетка», кнопки без
 * собственных границ (решение владельца 09.12.2026 по #799: компактный
 * степпер 92 px вместо пары круглых кнопок с зазорами). Общий блок
 * Counter и тарифной строки формы записи (решение владельца 07.12.2026:
 * степпер слева, название с описанием в центре, цена справа). */
export function CounterStepper({ value, onChange, min = 0, max = 99 }: CounterStepperProps) {
  const atMin = value <= min;
  const atMax = value >= max;

  return (
    <div className="inline-flex items-center h-9 rounded-full bg-[#F5F5F5] flex-shrink-0">
      <button
        type="button"
        aria-label="Decrease"
        disabled={atMin}
        onClick={() => onChange(value - 1)}
        className={[
          "w-9 h-9 rounded-full flex items-center justify-center",
          "text-[#1a1a1a] transition active:bg-[#E8E8E8]",
          atMin && "opacity-40 cursor-not-allowed",
        ]
          .filter(Boolean)
          .join(" ")}
      >
        −
      </button>
      <span className="min-w-[20px] text-center text-sm font-semibold tabular-nums">{value}</span>
      <button
        type="button"
        aria-label="Increase"
        disabled={atMax}
        onClick={() => onChange(value + 1)}
        className={[
          "w-9 h-9 rounded-full flex items-center justify-center",
          "text-[#1a1a1a] transition active:bg-[#E8E8E8]",
          atMax && "opacity-40 cursor-not-allowed",
        ]
          .filter(Boolean)
          .join(" ")}
      >
        +
      </button>
    </div>
  );
}

export interface CounterProps {
  label: string;
  subLabel?: string;
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  /** Optional data-testid for the counter row (e.g. tariff-counter-{id}, #499). */
  testId?: string;
}

export function Counter({
  label,
  subLabel,
  value,
  onChange,
  min = 0,
  max = 99,
  testId,
}: CounterProps) {
  return (
    <div className="flex items-center justify-between" data-testid={testId}>
      <div>
        <div className="text-base text-[#1a1a1a]">{label}</div>
        {subLabel && (
          <div className="text-sm text-[#888888]">{subLabel}</div>
        )}
      </div>
      <CounterStepper value={value} onChange={onChange} min={min} max={max} />
    </div>
  );
}

export default Counter;
