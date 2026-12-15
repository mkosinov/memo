/**
 * Tests for RecordCard — the mobile (below md) replacement of the records
 * table row (#808 Task 6, spec docs/specs/2026-12-15-mobile-admin-pwa-design.md
 * §«Записи (/records)»). Pins the 1:1 data vocabulary with the desktop row:
 * client, service/activity (DiamondIcon for private), date-time via the same
 * parseLocalISO/formatters, master (color dot + name), StatusBadge, price —
 * all read from the denormalized RecordView fields. The whole card is the
 * touch target; the tap calls onSelect (the same selection path the desktop
 * row click uses — part 1b wires it to the fullscreen details).
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { createMockRecordView } from './helpers/mockData';
import { RecordCard } from '../app/(main)/records/components/RecordCard';

describe('RecordCard — row vocabulary 1:1 (#808 spec «Записи (/records)»)', () => {
  it('renders client, service, date-time, master, status badge and price from the RecordView row', () => {
    render(<RecordCard record={createMockRecordView()} onSelect={vi.fn()} />);

    expect(screen.getByTestId('record-card-rec-1')).toBeInTheDocument();
    expect(screen.getByText('Анна Смирнова')).toBeInTheDocument();
    expect(screen.getByText('Рисование акварелью')).toBeInTheDocument();
    expect(screen.getByText('15 июня')).toBeInTheDocument();
    expect(screen.getByText('10:00')).toBeInTheDocument();
    expect(screen.getByText('Иванова Мария')).toBeInTheDocument();
    expect(screen.getByTestId('status-badge-waiting')).toBeInTheDocument();
    expect(screen.getByText('2 500₽')).toBeInTheDocument();
  });

  it('renders the master color dot with the row master_color (table master-cell vocabulary)', () => {
    const { container } = render(
      <RecordCard record={createMockRecordView()} onSelect={vi.fn()} />,
    );
    const dot = container.querySelector('[title="Иванова Мария"]') as HTMLElement;
    expect(dot).toBeTruthy();
    expect(dot.style.backgroundColor).toBe('rgb(231, 76, 60)');
  });

  it('renders the DiamondIcon for private activities only (service-cell vocabulary)', () => {
    const { rerender } = render(
      <RecordCard
        record={createMockRecordView({ is_private: true, service_title: 'Йога' })}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByLabelText('Индивидуальное занятие')).toBeInTheDocument();

    rerender(
      <RecordCard
        record={createMockRecordView({ is_private: false, service_title: 'Йога' })}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.queryByLabelText('Индивидуальное занятие')).not.toBeInTheDocument();
  });
});

describe('RecordCard — selection (the table row-click contract)', () => {
  it('tap anywhere on the card calls onSelect with the record', () => {
    const onSelect = vi.fn();
    const record = createMockRecordView();
    render(<RecordCard record={record} onSelect={onSelect} />);

    fireEvent.click(screen.getByTestId('record-card-rec-1'));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(record);
  });
});
