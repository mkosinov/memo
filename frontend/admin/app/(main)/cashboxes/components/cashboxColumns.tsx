'use client';

import type { Cashbox } from '@memo/api-client';
import { formatKopecks } from '@/app/lib/format/money';
import { ArchiveBadge } from '@/app/components/shared/ArchiveBadge';
import type { ColumnDef, RowAction } from '@/app/components/shared/tableTypes';

// ─── Helpers ──────────────────────────────────────────────────────────────

/**
 * Basis points → percent label with exactly two decimals (spec «Данные и
 * инварианты»: 250 bp = 2,50%). Integer math on the bp value — no float
 * beyond the final Intl-style string shaping; `0` bp means «без комиссии»
 * (spec: «Нулевая процентная ставка означает отсутствие комиссии»).
 */
export function formatCommissionPercent(basisPoints: number): string {
  if (basisPoints === 0) return 'Без комиссии';
  return `${(basisPoints / 100).toFixed(2).replace('.', ',')}%`;
}

/** Commission cell for one row — kind picks the meaningful rate column. */
function commissionLabel(c: Cashbox): string {
  if (c.commission_kind === 'fixed') {
    // A fixed rule always carries the amount (null = percent rule, per the
    // CashboxSchema contract); `?? 0` is only a TS narrowing aid.
    return formatKopecks(c.commission_fixed_kopecks ?? 0);
  }
  return formatCommissionPercent(c.commission_basis_points);
}

/**
 * Columns config for the Cashboxes table (GH #850 Task 7, the
 * serviceColumns shape). Every column is `sortable: false` — the backend
 * order is fixed at `name ASC, id ASC` (spec US-1), so there is no sort
 * whitelist mapping to reference (the positions/specialties precedent).
 */
export const cashboxColumns = (): ColumnDef<Cashbox>[] => [
  {
    key: 'name',
    label: 'Название',
    defaultVisible: true,
    sortable: false,
    render: (c) => (
      <span className="font-medium" style={{ color: 'var(--ink)' }}>
        {c.name}
      </span>
    ),
  },
  {
    key: 'commission',
    label: 'Комиссия',
    defaultVisible: true,
    sortable: false,
    // percent → «2,50%» (250 bp), zero percent → «Без комиссии»;
    // fixed → «30,00 ₽» via the shared two-decimal money formatter.
    render: (c) => (
      <span style={{ color: 'var(--ink-mid)' }}>{commissionLabel(c)}</span>
    ),
  },
  {
    key: 'status',
    label: 'Статус',
    defaultVisible: true,
    sortable: false,
    // Inverted response field: `is_active` false → the shared archive pill
    // (ArchiveBadge, GH #850 adds the «касса» part), true → the green chip
    // the services/materials status cells use.
    render: (c) =>
      c.is_active ? (
        <span
          data-testid="cashbox-active-badge"
          className="inline-flex px-2 py-0.5 rounded-full text-xs font-medium"
          style={{
            backgroundColor: 'var(--success-bg, #dcfce7)',
            color: 'var(--success, #16a34a)',
          }}
        >
          Активна
        </span>
      ) : (
        <ArchiveBadge parts={['касса']} />
      ),
  },
  {
    key: 'balance',
    label: 'Баланс',
    defaultVisible: true,
    sortable: false,
    // Ledger aggregate in integer kopecks → ru-RU currency with two decimals
    // («975,97 ₽»; zero renders «0,00 ₽», a negative keeps the Intl minus —
    // the «Расхождение» marker lives on the Task 8 detail page header).
    render: (c) => (
      <span style={{ color: 'var(--ink-mid)' }}>{formatKopecks(c.balance_kopecks)}</span>
    ),
  },
  {
    key: 'operations',
    label: 'Операции',
    defaultVisible: true,
    sortable: false,
    // Ledger row count — zero IS information (an empty cashbox), renders
    // literally (the materials «Где используется» precedent).
    render: (c) => <span style={{ color: 'var(--ink-mid)' }}>{c.operations_count}</span>,
  },
];

/**
 * Action config factory (§6.3). The directory has NO delete — a cashbox with
 * operations is never hard-deleted (spec «Данные и инварианты»), and the
 * api-client exposes no delete endpoint. One toggle action, label driven by
 * the inverted `is_active` field (the services archived-label precedent).
 */
export const cashboxActions = (cbs: {
  onToggleArchive: (c: Cashbox) => void;
}): ((row: Cashbox) => RowAction<Cashbox>[]) => {
  return (row: Cashbox): RowAction<Cashbox>[] => [
    {
      label: row.is_active ? 'В архив' : 'Восстановить',
      onClick: () => cbs.onToggleArchive(row),
    },
  ];
};
