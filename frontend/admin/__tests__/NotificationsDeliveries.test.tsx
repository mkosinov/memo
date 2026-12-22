import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { NotificationDelivery } from '@memo/api-client';

// The page reads its table state through useTableUrlState → next/navigation
// App Router APIs; jsdom has no router, so stand in a static one (canon:
// ClientsFilters.test.tsx).
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/notifications/deliveries',
}));

// #480 canon: spread the actual module — only the fetch fns are overridden,
// the Zod schemas below stay REAL (the contract assertions parse with them).
vi.mock('@memo/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memo/api-client')>();
  return {
    ...actual,
    listNotificationDeliveries: vi.fn(),
    getNotificationDelivery: vi.fn(),
    resendNotification: vi.fn(),
    // #818: the page now mounts the stop-crane block next to the journal —
    // keep its fetch fns out of the network too.
    getNotificationSettings: vi.fn(),
    updateNotificationSettings: vi.fn(),
    clearNotificationQueue: vi.fn(),
  };
});

import {
  listNotificationDeliveries,
  getNotificationSettings,
  NotificationDeliveryRecipientSchema,
  NotificationDeliverySchema,
} from '@memo/api-client';
import NotificationsDeliveriesPage from '../app/(main)/notifications/deliveries/page';

const mockList = vi.mocked(listNotificationDeliveries);
const mockSettings = vi.mocked(getNotificationSettings);

// ─── Test data ───────────────────────────────────────────────────────────────

const id = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;

function row(overrides: Partial<NotificationDelivery> & { id: string }): NotificationDelivery {
  return {
    created_at: '2026-12-19T10:00:00Z',
    event: { type: 'new_record', occurred_at: '2026-12-19T09:00:00Z' },
    client: null,
    recipient: { type: 'client', name: '' },
    address: '+79991234567',
    channels: ['telegram'],
    state: 'sent',
    skip_reason: null,
    last_error: null,
    recipient_status: null,
    recipient_status_supported: false,
    status_observed_at: null,
    status_source: null,
    is_legacy: false,
    ...overrides,
  };
}

function envelope(items: NotificationDelivery[]) {
  return { items, total: items.length, page: 1, per_page: 20 };
}

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <NotificationsDeliveriesPage />
    </QueryClientProvider>,
  );
}

// Column order: Время · Событие · Получатель · Канал · Исход · Сведения · Причина.
const recipientCell = (tr: HTMLElement) => tr.querySelectorAll('td')[2];
const reasonCell = (tr: HTMLElement) => tr.querySelectorAll('td')[6];

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('NotificationsDeliveries page — recipient column (#817)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // The stop-crane block mounts with the page; default to a running
    // (non-paused) subsystem unless a test overrides it.
    mockSettings.mockResolvedValue({ sending_paused: false, queue_length: 0 });
  });
  afterEach(() => vi.restoreAllMocks());

  it('renders «Клиент» + the client name for client rows', async () => {
    mockList.mockResolvedValue(
      envelope([row({ id: id(1), recipient: { type: 'client', name: 'Анна Клиентова' } })]),
    );
    renderPage();
    const tr = await screen.findByTestId('notifications-delivery-row');
    // The label and the name are bare text nodes inside the cell (split by
    // <br/>), so the cell's textContent is the rendered outcome.
    expect(recipientCell(tr).textContent).toBe('КлиентАнна Клиентова');
  });

  it('renders «Мастер»/«Администратор» labels with the staff card names', async () => {
    mockList.mockResolvedValue(
      envelope([
        row({ id: id(1), recipient: { type: 'master', name: 'Иванова Мария' } }),
        row({ id: id(2), recipient: { type: 'admin', name: 'Админова Ольга' } }),
      ]),
    );
    renderPage();
    const trs = await screen.findAllByTestId('notifications-delivery-row');
    expect(trs.map((tr) => recipientCell(tr).textContent)).toEqual([
      'МастерИванова Мария',
      'АдминистраторАдминова Ольга',
    ]);
  });

  it('renders the type label only when the name is empty (skip without a card)', async () => {
    mockList.mockResolvedValue(
      envelope([row({ id: id(1), state: 'skipped', skip_reason: 'no_recipient' })]),
    );
    renderPage();
    const tr = await screen.findByTestId('notifications-delivery-row');
    const cell = recipientCell(tr);
    expect(cell.textContent).toBe('Клиент');
    expect(cell.querySelector('br')).toBeNull();
  });

  // The four values the backend skip gate actually writes
  // (client chain notify_off → no_recipient → no_consent → past_event).
  it.each([
    { reason: 'notify_off', label: 'Оповещения выключены' },
    { reason: 'no_recipient', label: 'Нет получателя' },
    { reason: 'no_consent', label: 'Нет согласия' },
    { reason: 'past_event', label: 'Событие в прошлом' },
  ])('renders the skip-reason label for $reason', async ({ reason, label }) => {
    mockList.mockResolvedValue(
      envelope([
        row({
          id: id(1),
          state: 'skipped',
          skip_reason: reason,
          recipient: { type: 'admin', name: '' },
        }),
      ]),
    );
    renderPage();
    const tr = await screen.findByTestId('notifications-delivery-row');
    expect(reasonCell(tr).textContent).toBe(label);
  });

  it('rejects unknown recipient types and recipient-less rows per the Zod contract', () => {
    // The strict enum — an unknown type can never reach the screen.
    expect(
      NotificationDeliveryRecipientSchema.safeParse({ type: 'owner', name: 'X' }).success,
    ).toBe(false);
    expect(
      NotificationDeliveryRecipientSchema.safeParse({ type: 'admin', name: 'Ольга' }).success,
    ).toBe(true);
    // Pre-#817 shape (no recipient field) is a contract violation now —
    // the backend always sends it.
    const withoutRecipient: Record<string, unknown> = row({ id: id(3) });
    delete withoutRecipient.recipient;
    expect(NotificationDeliverySchema.safeParse(withoutRecipient).success).toBe(false);
  });
});
