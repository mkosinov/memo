import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError, type NotificationSettings } from '@memo/api-client';

// The page reads its table state through useTableUrlState → next/navigation
// App Router APIs; jsdom has no router, so stand in a static one (canon:
// ClientsFilters.test.tsx). No URL interaction is asserted here.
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
    getNotificationSettings: vi.fn(),
    updateNotificationSettings: vi.fn(),
    clearNotificationQueue: vi.fn(),
  };
});

import {
  clearNotificationQueue,
  getNotificationSettings,
  listNotificationDeliveries,
  NotificationSettingsSchema,
  NotificationSettingsWriteBodySchema,
  updateNotificationSettings,
} from '@memo/api-client';
import NotificationsDeliveriesPage from '../app/(main)/notifications/deliveries/page';

const mockList = vi.mocked(listNotificationDeliveries);
const mockSettings = vi.mocked(getNotificationSettings);
const mockUpdate = vi.mocked(updateNotificationSettings);
const mockClear = vi.mocked(clearNotificationQueue);

// ─── Test data ───────────────────────────────────────────────────────────────

function settings(overrides: Partial<NotificationSettings> = {}): NotificationSettings {
  return { sending_paused: false, queue_length: 0, ...overrides };
}

function emptyList() {
  return { items: [], total: 0, page: 1, per_page: 20 };
}

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <NotificationsDeliveriesPage />
    </QueryClientProvider>,
  );
}

const getToggle = () =>
  screen.getByTestId('notifications-pause-toggle') as HTMLInputElement;
const clearButton = () =>
  screen.getByTestId('notifications-clear-queue-button') as HTMLButtonElement;

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('Notifications stop-crane (#818)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockList.mockResolvedValue(emptyList());
    mockSettings.mockResolvedValue(settings());
  });
  afterEach(() => vi.restoreAllMocks());

  it('renders the pause state and the queue counter from GET settings', async () => {
    mockSettings.mockResolvedValue(settings({ sending_paused: true, queue_length: 5 }));
    renderPage();
    expect(await screen.findByTestId('notifications-pause-toggle')).toBeChecked();
    expect(screen.getByText('Отправка на паузе')).toBeInTheDocument();
    expect(clearButton().textContent).toBe('Очистить очередь (5)');
    expect(clearButton()).toBeEnabled();
    // No hint on pause.
    expect(screen.queryByTestId('notifications-clear-queue-hint')).toBeNull();
  });

  it('clear button is inactive with a hint while NOT paused', async () => {
    mockSettings.mockResolvedValue(settings({ sending_paused: false, queue_length: 3 }));
    renderPage();
    expect(await screen.findByTestId('notifications-pause-toggle')).not.toBeChecked();
    expect(clearButton()).toBeDisabled();
    expect(screen.getByTestId('notifications-clear-queue-hint').textContent).toBe(
      'Кнопка активна только на паузе',
    );
  });

  it('flipping calls PATCH with the opposite value and applies the response state', async () => {
    mockSettings.mockResolvedValue(settings({ sending_paused: false, queue_length: 3 }));
    mockUpdate.mockResolvedValue(settings({ sending_paused: true, queue_length: 3 }));
    renderPage();
    fireEvent.click(await screen.findByTestId('notifications-pause-toggle'));
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockUpdate).toHaveBeenCalledWith({ sending_paused: true });
    // The state comes from the PATCH answer — including the counter.
    await waitFor(() => expect(getToggle()).toBeChecked());
    expect(screen.getByText('Отправка на паузе')).toBeInTheDocument();
    expect(clearButton().textContent).toBe('Очистить очередь (3)');
    expect(clearButton()).toBeEnabled();
  });

  it('disables the toggle while the PATCH is in flight', async () => {
    let resolvePatch!: (value: NotificationSettings) => void;
    mockSettings.mockResolvedValue(settings({ sending_paused: false }));
    mockUpdate.mockImplementation(
      () =>
        new Promise<NotificationSettings>((resolve) => {
          resolvePatch = resolve;
        }),
    );
    renderPage();
    fireEvent.click(await screen.findByTestId('notifications-pause-toggle'));
    expect(getToggle()).toBeDisabled();
    resolvePatch(settings({ sending_paused: true }));
    await waitFor(() => expect(getToggle()).toBeEnabled());
    expect(getToggle()).toBeChecked();
  });

  it('PATCH failure keeps the old state and shows a notice', async () => {
    mockSettings.mockResolvedValue(settings({ sending_paused: false }));
    mockUpdate.mockRejectedValue(new ApiError(500, 'бэкенд недоступен'));
    renderPage();
    fireEvent.click(await screen.findByTestId('notifications-pause-toggle'));
    expect(await screen.findByRole('alert')).toHaveTextContent('бэкенд недоступен');
    expect(getToggle()).not.toBeChecked();
    expect(getToggle()).toBeEnabled();
    // No flip was applied to the cache.
    expect(screen.getByText('Отправка активна')).toBeInTheDocument();
  });

  it('paused state opens the confirmation showing the task count', async () => {
    mockSettings.mockResolvedValue(settings({ sending_paused: true, queue_length: 7 }));
    renderPage();
    fireEvent.click(await screen.findByTestId('notifications-clear-queue-button'));
    const dialog = await screen.findByRole('dialog', { name: 'Подтвердить очистку очереди' });
    expect(dialog.textContent).toContain('Будет удалено задач: 7');
    expect(mockClear).not.toHaveBeenCalled();
  });

  it('cancel closes the confirmation without POST', async () => {
    mockSettings.mockResolvedValue(settings({ sending_paused: true, queue_length: 7 }));
    renderPage();
    fireEvent.click(await screen.findByTestId('notifications-clear-queue-button'));
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByText('Отмена'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mockClear).not.toHaveBeenCalled();
  });

  it('confirm calls POST and updates the counter from the response', async () => {
    mockSettings.mockResolvedValue(settings({ sending_paused: true, queue_length: 7 }));
    mockClear.mockResolvedValue({ cleared: 7 });
    renderPage();
    fireEvent.click(await screen.findByTestId('notifications-clear-queue-button'));
    fireEvent.click(await screen.findByTestId('notifications-clear-queue-confirm-button'));
    expect(mockClear).toHaveBeenCalledTimes(1);
    // The counter shrinks by the cleared N; the dialog closes.
    await waitFor(() => expect(clearButton().textContent).toBe('Очистить очередь (0)'));
    expect(screen.queryByRole('dialog')).toBeNull();
    // Still paused: the button stays enabled, no error notice.
    expect(clearButton()).toBeEnabled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('409 shows the «сначала поставьте паузу» notice and disables the button', async () => {
    mockSettings.mockResolvedValue(settings({ sending_paused: true, queue_length: 4 }));
    mockClear.mockRejectedValue(
      new ApiError(409, 'сначала поставьте паузу', 'NOTIFICATION_QUEUE_CLEAR_REQUIRES_PAUSE'),
    );
    renderPage();
    fireEvent.click(await screen.findByTestId('notifications-clear-queue-button'));
    fireEvent.click(await screen.findByTestId('notifications-clear-queue-confirm-button'));
    expect(await screen.findByRole('alert')).toHaveTextContent('сначала поставьте паузу');
    // The server's truth (not paused) replaces the stale cache: the button
    // is inactive and the hint explains why.
    expect(clearButton()).toBeDisabled();
    expect(screen.getByTestId('notifications-clear-queue-hint')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows the loading state while GET settings is in flight', async () => {
    mockSettings.mockImplementation(() => new Promise<NotificationSettings>(() => {}));
    renderPage();
    expect(await screen.findByText('Загрузка настроек...')).toBeInTheDocument();
    expect(screen.queryByTestId('notifications-pause-toggle')).toBeNull();
  });

  it('shows the error state when GET settings fails', async () => {
    mockSettings.mockRejectedValue(new ApiError(500, 'бэкенд недоступен'));
    renderPage();
    expect(await screen.findByText('Не удалось загрузить настройки')).toBeInTheDocument();
    expect(screen.queryByTestId('notifications-pause-toggle')).toBeNull();
    expect(screen.queryByTestId('notifications-clear-queue-button')).toBeNull();
  });

  it('Zod contract mirrors the backend pydantic schemas', () => {
    // Response shape: the pause flag AND the counter, nothing else.
    expect(
      NotificationSettingsSchema.safeParse({ sending_paused: true, queue_length: 0 }).success,
    ).toBe(true);
    expect(NotificationSettingsSchema.safeParse({ sending_paused: true, queue_length: -1 }).success).toBe(false);
    expect(
      NotificationSettingsSchema.safeParse({ sending_paused: true, queue_length: 0, extra: 1 }).success,
    ).toBe(false);
    // PATCH body: strictly one field (backend extra="forbid").
    expect(NotificationSettingsWriteBodySchema.safeParse({ sending_paused: true }).success).toBe(true);
    expect(
      NotificationSettingsWriteBodySchema.safeParse({ sending_paused: true, queue_length: 5 }).success,
    ).toBe(false);
  });
});
