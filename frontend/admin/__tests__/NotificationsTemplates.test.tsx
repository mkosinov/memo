import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { NotificationTemplate, NotificationTemplateEvent } from '@memo/api-client';

// The page reads its table state through useTableUrlState → next/navigation
// App Router APIs. The STATEFUL mock (canon: useRecordsUrlState.test.tsx)
// lets a filter change flow through router.push back into the page, so the
// filter interaction is exercised end-to-end instead of hand-poked.
vi.mock('next/navigation', async () => await import('./helpers/nextNavigationMock'));
import { __resetNavigation } from './helpers/nextNavigationMock';

// #480 canon: spread the actual module — only the fetch fns are overridden,
// the real schemas stay importable for contract-adjacent assertions.
vi.mock('@memo/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memo/api-client')>();
  return {
    ...actual,
    listNotificationTemplates: vi.fn(),
    createNotificationTemplate: vi.fn(),
    updateNotificationTemplate: vi.fn(),
    deleteNotificationTemplate: vi.fn(),
    previewNotificationTemplate: vi.fn(),
  };
});

import {
  createNotificationTemplate, listNotificationTemplates, previewNotificationTemplate,
} from '@memo/api-client';
import NotificationsTemplatesPage from '../app/(main)/notifications/templates/page';

const mockList = vi.mocked(listNotificationTemplates);
const mockCreate = vi.mocked(createNotificationTemplate);
const mockPreview = vi.mocked(previewNotificationTemplate);

// ─── Test data ───────────────────────────────────────────────────────────────

const id = (n: number) => `22222222-2222-4222-8222-${String(n).padStart(12, '0')}`;

function templateRow(
  event_type: NotificationTemplateEvent,
  n: number,
  is_default = false,
): NotificationTemplate {
  return {
    id: id(n),
    event_type,
    channel: null,
    title: is_default ? 'По умолчанию' : `Шаблон ${n}`,
    body: 'Привет',
    is_default,
    created_at: '2026-12-20T12:00:00Z',
    updated_at: '2026-12-20T12:00:00Z',
  };
}

function envelope(items: NotificationTemplate[]) {
  return { items, total: items.length, page: 1, per_page: 20 };
}

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <NotificationsTemplatesPage />
    </QueryClientProvider>,
  );
}

const tbodyRows = () =>
  screen.getByTestId('notification-templates-table').querySelectorAll('tbody tr');
const eventCell = (tr: Element) => tr.querySelectorAll('td')[0].textContent;

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('NotificationsTemplates page — four event codes (#817)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetNavigation('', '/notifications/templates');
  });
  afterEach(() => vi.restoreAllMocks());

  it('offers «Все» plus exactly the four event codes with Russian labels in the «Событие» filter', async () => {
    mockList.mockResolvedValue(envelope([]));
    renderPage();
    const filter = await screen.findByTestId('notification-template-event-filter');
    const options = Array.from(filter.querySelectorAll('option'));
    expect(options.map((o) => o.value)).toEqual([
      '',
      'new_record',
      'new_record_client',
      'new_record_master',
      'new_record_admin',
    ]);
    expect(options[0].textContent).toBe('Все');
    expect(options.slice(1).map((o) => o.textContent)).toEqual([
      'Новая запись',
      'Новая запись — клиенту',
      'Новая запись — мастеру',
      'Новая запись — администратору',
    ]);
  });

  it('offers the same four codes in the form selector and writes the chosen code into the save payload', async () => {
    mockList.mockResolvedValue(envelope([]));
    renderPage();
    fireEvent.click(await screen.findByText('Создать шаблон'));
    const form = await screen.findByTestId('notification-template-form');
    const eventSelect = within(form).getByLabelText('Событие');
    expect(Array.from(eventSelect.querySelectorAll('option')).map((o) => o.value)).toEqual([
      'new_record',
      'new_record_client',
      'new_record_master',
      'new_record_admin',
    ]);
    fireEvent.change(eventSelect, { target: { value: 'new_record_admin' } });
    fireEvent.change(within(form).getByLabelText('Название'), { target: { value: 'Админский' } });
    fireEvent.change(within(form).getByLabelText('Текст'), {
      target: { value: 'Привет, {{ client.name }}' },
    });
    mockCreate.mockResolvedValue(templateRow('new_record_admin', 9));
    fireEvent.click(within(form).getByText('Сохранить'));
    await waitFor(() => {
      expect(mockCreate).toHaveBeenCalledWith({
        event_type: 'new_record_admin',
        channel: 'telegram',
        title: 'Админский',
        body: 'Привет, {{ client.name }}',
      });
    });
  });

  it('renders each row label from the EVENT_LABELS map per that row event_type', async () => {
    mockList.mockResolvedValue(
      envelope([
        templateRow('new_record', 1),
        templateRow('new_record_client', 2),
        templateRow('new_record_master', 3),
        templateRow('new_record_admin', 4),
      ]),
    );
    renderPage();
    await screen.findByTestId('notification-templates-table');
    const trs = tbodyRows();
    expect(trs).toHaveLength(4);
    expect(Array.from(trs).map(eventCell)).toEqual([
      'Новая запись',
      'Новая запись — клиенту',
      'Новая запись — мастеру',
      'Новая запись — администратору',
    ]);
  });

  it('filtering by a code requests that code and shows only the matching rows', async () => {
    mockList
      .mockResolvedValueOnce(
        envelope([templateRow('new_record_client', 1), templateRow('new_record_master', 2)]),
      )
      .mockResolvedValueOnce(envelope([templateRow('new_record_client', 1)]));
    renderPage();
    await screen.findByTestId('notification-templates-table');
    fireEvent.change(screen.getByTestId('notification-template-event-filter'), {
      target: { value: 'new_record_client' },
    });
    await waitFor(() => {
      expect(mockList).toHaveBeenCalledWith(
        expect.objectContaining({ event: 'new_record_client', page: 1 }),
      );
    });
    // The refetch with the new query key resolves into exactly one row.
    await waitFor(() => expect(tbodyRows()).toHaveLength(1));
    expect(eventCell(tbodyRows()[0])).toBe('Новая запись — клиенту');
    expect(within(screen.getByTestId('notification-templates-table')).queryByText('Новая запись — мастеру')).toBeNull();
  });

  it('disables the event selector when editing a default template (default protection UX)', async () => {
    mockList.mockResolvedValue(envelope([templateRow('new_record_client', 1, true)]));
    renderPage();
    const tr = await screen.findByTestId('notification-template-default');
    fireEvent.click(within(tr).getByText('Изменить'));
    const form = await screen.findByTestId('notification-template-form');
    expect(within(form).getByLabelText('Событие')).toBeDisabled();
  });
});

// ─── GH #854: vars hint, editor limit, preview auto-scroll ──────────────────

describe('NotificationsTemplates page — vars hint, editor limit, preview auto-scroll (#854)', () => {
  const scrollSpy = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    __resetNavigation('', '/notifications/templates');
    // jsdom has no scrollIntoView; the page calls it optionally, so a plain
    // prototype stub stands in for the browser API.
    Element.prototype.scrollIntoView = scrollSpy;
  });

  afterEach(() => {
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    vi.restoreAllMocks();
  });

  it('shows the vars hint under the body field with client.name and fmt_time visible', async () => {
    mockList.mockResolvedValue(envelope([]));
    renderPage();
    fireEvent.click(await screen.findByText('Создать шаблон'));
    const form = await screen.findByTestId('notification-template-form');
    const hint = within(form).getByTestId('notification-template-vars');
    expect(hint).toHaveTextContent('client.name');
    expect(hint).toHaveTextContent('fmt_time');
    expect(hint).toHaveTextContent('money');
  });

  it('raises the body editor limit to 16384 (whole chain moves off 4096)', async () => {
    mockList.mockResolvedValue(envelope([]));
    renderPage();
    fireEvent.click(await screen.findByText('Создать шаблон'));
    const form = await screen.findByTestId('notification-template-form');
    expect(within(form).getByLabelText('Текст')).toHaveAttribute('maxLength', '16384');
  });

  it('scrolls the preview block into view after a SUCCESSFUL «Пробный рендер», not after a failure', async () => {
    mockList.mockResolvedValue(envelope([]));
    renderPage();
    fireEvent.click(await screen.findByText('Создать шаблон'));
    const form = await screen.findByTestId('notification-template-form');
    fireEvent.change(within(form).getByLabelText('Текст'), {
      target: { value: 'Привет, {{ client.name }}' },
    });

    mockPreview.mockRejectedValueOnce(new Error('render failed'));
    fireEvent.click(within(form).getByText('Пробный рендер'));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Не удалось выполнить действие');
    });
    expect(screen.queryByTestId('notification-template-preview')).toBeNull();
    expect(scrollSpy).not.toHaveBeenCalled();

    mockPreview.mockResolvedValueOnce({
      samples: [
        { render_mode: 'none', rendered_text: 'Привет' },
        { render_mode: 'html', rendered_text: '<b>Привет</b>' },
      ],
    });
    fireEvent.click(within(form).getByText('Пробный рендер'));
    const previewBlock = await screen.findByTestId('notification-template-preview');
    expect(previewBlock).toHaveTextContent('Привет');
    await waitFor(() => expect(scrollSpy).toHaveBeenCalledTimes(1));
    expect(scrollSpy).toHaveBeenCalledWith({ block: 'start', behavior: 'smooth' });
  });
});
