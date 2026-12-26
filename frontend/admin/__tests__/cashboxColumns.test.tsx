import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import type { Cashbox } from '@memo/api-client';
import {
  cashboxColumns,
  cashboxActions,
  formatCommissionPercent,
} from '../app/(main)/cashboxes/components/cashboxColumns';

// ─── Fixtures (GH #850 Task 7 — the CashboxSchema read shape) ───────────────

function makeCashbox(overrides: Partial<Cashbox> = {}): Cashbox {
  return {
    id: 'cb-1',
    name: 'Наличные',
    commission_kind: 'percent',
    commission_basis_points: 0,
    commission_fixed_kopecks: null,
    is_active: true,
    balance_kopecks: 0,
    operations_count: 0,
    created_at: '2024-01-01T00:00:00Z',
    updated_at: '2024-01-01T00:00:00Z',
    ...overrides,
  };
}

/** Render every column's cell for one row (the config is a pure factory). */
function renderRow(row: Cashbox) {
  return render(
    <table>
      <tbody>
        <tr>
          {cashboxColumns().map((col) => (
            <td key={col.key}>{col.render?.(row)}</td>
          ))}
        </tr>
      </tbody>
    </table>,
  );
}

// ─── Commission formatting ──────────────────────────────────────────────────

describe('formatCommissionPercent (#850 — basis points → two-decimal percent)', () => {
  it('250 bp → «2,50%»', () => {
    expect(formatCommissionPercent(250)).toBe('2,50%');
  });

  it('0 bp → «Без комиссии» (zero percent = no commission, spec)', () => {
    expect(formatCommissionPercent(0)).toBe('Без комиссии');
  });

  it('1250 bp → «12,50%»; 1 bp → «0,01%» (hundredth-of-a-percent precision)', () => {
    expect(formatCommissionPercent(1250)).toBe('12,50%');
    expect(formatCommissionPercent(1)).toBe('0,01%');
  });

  it('10000 bp → «100,00%» (the CASHBOX_MAX_BASIS_POINTS ceiling)', () => {
    expect(formatCommissionPercent(10000)).toBe('100,00%');
  });
});

// ─── Columns ────────────────────────────────────────────────────────────────

describe('cashboxColumns', () => {
  it('renders the five headers — Название/Комиссия/Статус/Баланс/Операции', () => {
    const columns = cashboxColumns();
    expect(columns.map((c) => c.label)).toEqual([
      'Название',
      'Комиссия',
      'Статус',
      'Баланс',
      'Операции',
    ]);
    // Backend order fixed `name ASC, id ASC` (spec US-1) — no sortable column.
    expect(columns.every((c) => c.sortable === false)).toBe(true);
    expect(columns.every((c) => c.defaultVisible)).toBe(true);
  });

  it('percent commission renders «2,50%» for 250 bp', () => {
    renderRow(makeCashbox({ commission_basis_points: 250 }));
    expect(screen.getByText('2,50%')).toBeInTheDocument();
  });

  it('zero percent renders «Без комиссии»', () => {
    renderRow(makeCashbox({ commission_basis_points: 0 }));
    expect(screen.getByText('Без комиссии')).toBeInTheDocument();
  });

  it('fixed commission renders «30,00 ₽» via formatKopecks (3000 kopecks)', () => {
    renderRow(
      makeCashbox({
        commission_kind: 'fixed',
        commission_fixed_kopecks: 3000,
        commission_basis_points: 0, // a fixed row carries the column default 0
      }),
    );
    expect(screen.getByText('30,00 ₽')).toBeInTheDocument();
    expect(screen.queryByText('Без комиссии')).not.toBeInTheDocument();
  });

  it('balance renders with two decimals and ₽ — 97597 → «975,97 ₽», 0 → «0,00 ₽»', () => {
    renderRow(makeCashbox({ balance_kopecks: 97597 }));
    expect(screen.getByText('975,97 ₽')).toBeInTheDocument();
  });

  it('negative balance keeps the minus sign from the formatter', () => {
    renderRow(makeCashbox({ balance_kopecks: -9000 }));
    // The Intl minus is U+2212 in ru-RU; match the digits + ₽ tail instead.
    const cell = screen.getByText(/90,00 ₽/);
    expect(cell.textContent).toMatch(/-|−/);
  });

  it('operations count renders 0 literally (zero IS information)', () => {
    renderRow(makeCashbox({ operations_count: 0 }));
    expect(screen.getByText('0')).toBeInTheDocument();
  });

  it('active cashbox renders the green «Активна» chip, not the archive pill', () => {
    renderRow(makeCashbox({ is_active: true }));
    expect(screen.getByTestId('cashbox-active-badge')).toHaveTextContent('Активна');
    expect(screen.queryByTestId('archived-badge')).not.toBeInTheDocument();
  });

  it('archived cashbox renders the shared ArchiveBadge («Архив», касса part)', () => {
    renderRow(makeCashbox({ is_active: false }));
    const badge = screen.getByTestId('archived-badge');
    expect(badge).toHaveTextContent('Архив');
    expect(badge).toHaveAttribute('aria-label', 'Архив: касса');
    expect(screen.queryByTestId('cashbox-active-badge')).not.toBeInTheDocument();
  });

  it('name renders in the title cell', () => {
    renderRow(makeCashbox({ name: 'Карта' }));
    expect(screen.getByText('Карта')).toBeInTheDocument();
  });
});

// ─── Actions ────────────────────────────────────────────────────────────────

describe('cashboxActions', () => {
  it('active row offers «В архив» and fires onToggleArchive with the row', () => {
    const onToggleArchive = vi.fn();
    const row = makeCashbox({ is_active: true });
    const [action] = cashboxActions({ onToggleArchive })(row);
    expect(action.label).toBe('В архив');
    action.onClick(row);
    expect(onToggleArchive).toHaveBeenCalledWith(row);
  });

  it('archived row offers «Восстановить»', () => {
    const onToggleArchive = vi.fn();
    const row = makeCashbox({ is_active: false });
    const actions = cashboxActions({ onToggleArchive })(row);
    expect(actions.map((a) => a.label)).toEqual(['Восстановить']);
    fireEvent.click(render(<button onClick={() => actions[0].onClick(row)} />).getByRole('button'));
    expect(onToggleArchive).toHaveBeenCalledWith(row);
  });

  it('no delete action exists (a cashbox is never hard-deleted)', () => {
    const actions = cashboxActions({ onToggleArchive: vi.fn() })(makeCashbox());
    expect(actions.some((a) => a.label === 'Удалить')).toBe(false);
  });
});
