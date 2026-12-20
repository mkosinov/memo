import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import React from 'react';
import { ClientCardModal } from '../app/(main)/clients/components/ClientCardModal';
import type { ClientWithStats, DependencyNode } from '@memo/api-client';
import { ApiError } from '@memo/api-client';
import { formatPhoneDisplay } from '@memo/phone';

// ─── Dependency tree fixtures (mirror backend src/domain/deletion.py) ─────

const DEPS_CHOICE: DependencyNode[] = [
  { entity: 'records', auto: false, relation: 'Запись', count: 2, allowed_actions: ['nullify'], message: null },
  { entity: 'client_tags', auto: true, relation: 'Тег', count: 1, allowed_actions: ['cascade'], message: null },
];

// ─── Mock child components ────────────────────────────────────────────────

vi.mock('../app/(main)/clients/components/ClientInfoTab', () => ({
  ClientInfoTab: ({ client, onSave }: any) => (
    <div data-testid="client-info-tab">
      <span data-testid="info-client-name">{client?.name}</span>
      <button data-testid="info-save" onClick={() => onSave({ name: 'updated', phone: null, email: null, channel: null })}>Save</button>
    </div>
  ),
}));

// Payment summary state for the enhanced mock
// Use vi.hoisted + getter pattern so vi.mock factory always reads fresh values
const getMockRecordTabState = vi.hoisted(() => {
  const state = { total: 0, paid: 0, remaining: 0, hasChanges: false };
  return {
    getState: () => state,
    setTotal: (v: number) => { state.total = v; },
    setPaid: (v: number) => { state.paid = v; },
    setRemaining: (v: number) => { state.remaining = v; },
    reset: (overrides?: Partial<typeof state>) => {
      Object.assign(state, { total: 0, paid: 0, remaining: 0, hasChanges: false, ...overrides });
    },
  };
});

vi.mock('../app/(main)/clients/components/ClientRecordTab', () => ({
  ClientRecordTab: ({ recordId, clientId, onClose, onSave }: any) => {
    const [comment, setComment] = React.useState('');
    const [isDirty, setIsDirty] = React.useState(false);
    const state = getMockRecordTabState.getState();

    return (
      <div data-testid="client-record-tab">
        <span data-testid="record-id">{recordId}</span>
        <span data-testid="record-client-id">{clientId}</span>
        {/* Payment summary */}
        <div data-testid="payment-summary">
          <span data-testid="total-price">{state.total.toLocaleString('ru-RU')} ₽</span>
          <span data-testid="paid-amount">{state.paid.toLocaleString('ru-RU')} ₽</span>
          <span data-testid="remaining-amount">{state.remaining.toLocaleString('ru-RU')} ₽</span>
        </div>
        {/* Comment field to test dirty state */}
        <textarea
          data-testid="record-comment"
          value={comment}
          onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => {
            setComment(e.target.value);
            setIsDirty(true);
          }}
          placeholder="Комментарий"
        />
        <button
          data-testid="btn-save-record"
          disabled={!isDirty}
          onClick={() => onSave?.({ comment })}
        >
          Сохранить
        </button>
        <button data-testid="record-close" onClick={onClose}>Close</button>
      </div>
    );
  },
}));

// ─── React Query Mock ────────────────────────────────────────────────────

const mockUseQuery = vi.fn().mockReturnValue({ data: [], isLoading: false });

// Helper: set up mock to return records for the records query and activities for the activities query
function mockQueriesForRecordsAndActivities(records: any[] = mockRecords, activities: any[] = mockActivities) {
  mockUseQuery.mockImplementation((...args: any[]) => {
    const queryKey = args[0]?.queryKey ?? args[1]?.queryKey ?? [];
    if (queryKey[0] === 'records') return { data: records, isLoading: false };
    if (queryKey[0] === 'activities') return { data: activities, isLoading: false };
    return { data: [], isLoading: false };
  });
}

vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>();
  return {
    ...actual,
    useQuery: (...args: any[]) => mockUseQuery(...args),
  };
});

// ─── API Client Mock ──────────────────────────────────────────────────────

vi.mock('@memo/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memo/api-client')>();
  return {
    ...actual,
    getRecords: vi.fn().mockResolvedValue({ items: [], total: 0, page: 1, per_page: 100 }),
  };
});

// ─── Mutation hook mocks (GH #140 — ClientCardModal owns hook instances;
// GH #345 — useDeleteClient returns the deferred-conveyor surface) ─────

const createHook = { mutateAsync: vi.fn() };
const updateHook = { mutateAsync: vi.fn() };
const patchHook = { mutateAsync: vi.fn() };
const deleteHook = {
  removeClient: vi.fn(),
  removeClientResolved: vi.fn(),
  isPending: false,
};
const archiveHook = { mutateAsync: vi.fn() };
const restoreHook = { mutateAsync: vi.fn() };

vi.mock('@/hooks/useClientsMutations', () => ({
  useCreateClient: () => createHook,
  useUpdateClient: () => updateHook,
  usePatchClient: () => patchHook,
  useDeleteClient: () => deleteHook,
  useArchiveClient: () => archiveHook,
  useRestoreClient: () => restoreHook,
}));

vi.mock('@/contexts/UIContext', () => ({
  useUI: vi.fn(() => ({ showToast: vi.fn() })),
}));

beforeEach(() => {
  createHook.mutateAsync = vi.fn().mockResolvedValue({});
  updateHook.mutateAsync = vi.fn().mockResolvedValue(undefined);
  patchHook.mutateAsync = vi.fn().mockResolvedValue(undefined);
  deleteHook.removeClient = vi.fn().mockResolvedValue(undefined);
  deleteHook.removeClientResolved = vi.fn().mockResolvedValue(undefined);
  deleteHook.isPending = false;
  archiveHook.mutateAsync = vi.fn().mockResolvedValue({});
  restoreHook.mutateAsync = vi.fn().mockResolvedValue({});
  mockUseQuery.mockReturnValue({ data: [], isLoading: false });
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ─── Mock data ────────────────────────────────────────────────────────────

const mockClientWithStats: ClientWithStats = {
  id: 'c1',
  name: 'Анна Иванова',
  phone: '+7 (900) 123-45-67',
  email: 'anna@test.com',
  channel: 'telegram',
  created_at: '2026-01-01T00:00:00',
  updated_at: '2026-01-01T00:00:00',
  archived: false,
  notification_enabled: true,
  records_count: 5,
  last_record: '2026-05-10',
  total_paid: 17500,
  missed_records: 1,
};

const mockRecords = [
  {
    id: 'rec1',
    activity_id: 'ev_1',
    client_id: 'c1',
    status: 'confirmed',
    seats: 1,
    comment: null,
    created_at: '2026-05-10T10:00:00',
    updated_at: '2026-05-10T10:00:00',
    visits: [],
  },
  {
    id: 'rec2',
    activity_id: 'ev_2',
    client_id: 'c1',
    status: 'pending',
    seats: 2,
    comment: null,
    created_at: '2026-04-20T10:00:00',
    updated_at: '2026-04-20T10:00:00',
    visits: [],
  },
];

const mockActivities = [
  { id: 'ev_1', start: '2026-05-10T14:00:00', duration: 150 }, // integer minutes (GH #142 canon)
  { id: 'ev_2', start: '2026-04-20T18:00:00', duration: 120 },
];

// ─── Tests ────────────────────────────────────────────────────────────────

describe('ClientCardModal', () => {
  const defaultProps = {
    client: mockClientWithStats,
    isOpen: true,
    onClose: vi.fn(),
    mode: 'view' as const,
  };

  it('renders nothing when isOpen is false', () => {
    render(<ClientCardModal {...defaultProps} isOpen={false} />);
    expect(screen.queryByTestId('client-card-modal')).not.toBeInTheDocument();
  });

  it('renders modal when isOpen is true', () => {
    render(<ClientCardModal {...defaultProps} />);
    expect(screen.getByTestId('client-card-modal')).toBeInTheDocument();
  });

  it('shows client name in left panel header', () => {
    render(<ClientCardModal {...defaultProps} />);
    const leftPanel = screen.getByTestId('client-card-left-panel');
    expect(within(leftPanel).getByText('Анна Иванова')).toBeInTheDocument();
  });

  it('shows client phone in left panel header', () => {
    render(<ClientCardModal {...defaultProps} />);
    const leftPanel = screen.getByTestId('client-card-left-panel');
    // GH #414: the stored '+7 (900) 123-45-67' renders grouped.
    expect(within(leftPanel).getByText('+7 900 123 45 67')).toBeInTheDocument();
  });

  it('shows "Дорогой гость" when client is null (create mode)', () => {
    render(<ClientCardModal {...defaultProps} client={null} mode="create" />);
    expect(screen.getByText('Дорогой гость')).toBeInTheDocument();
  });

  it('shows "Не указан" when phone is missing', () => {
    const noPhoneClient = { ...mockClientWithStats, phone: '' };
    render(<ClientCardModal {...defaultProps} client={noPhoneClient} />);
    expect(screen.getByText('Не указан')).toBeInTheDocument();
  });

  // ─── Phone display through the shared formatter (GH #414 Task 9) ───────
  // Legacy seed-row spellings → the grouped display (spec §Форматирование,
  // показ); the second pin locks the left-panel header to
  // `formatPhoneDisplay` — the automatable seed-row eyeball check.
  it.each([
    ['+79991234567', '+7 999 123 45 67'], // compact storage (current seeds)
    ['+7 999 123-45-67', '+7 999 123 45 67'], // legacy spaced/hyphenated
    ['8 999 123-45-67', '+7 999 123 45 67'], // legacy trunk-prefixed
    ['спам', 'спам'], // garbage → verbatim (tolerance to legacy rows)
  ] as Array<[string, string]>)(
    'left panel header renders stored %s as %s (formatPhoneDisplay)',
    (stored, expected) => {
      render(<ClientCardModal {...defaultProps} client={{ ...mockClientWithStats, phone: stored }} />);
      const leftPanel = screen.getByTestId('client-card-left-panel');
      expect(within(leftPanel).getByText(expected)).toBeInTheDocument();
      expect(expected).toBe(formatPhoneDisplay(stored));
    },
  );

  it('has "Клиент" tab button', () => {
    render(<ClientCardModal {...defaultProps} />);
    expect(screen.getByText('Клиент')).toBeInTheDocument();
  });

  it('calls onClose on backdrop click', () => {
    const onClose = vi.fn();
    render(<ClientCardModal {...defaultProps} onClose={onClose} />);
    fireEvent.click(screen.getByTestId('client-card-backdrop'));
    expect(onClose).toHaveBeenCalled();
  });

  it('resets active tab to client when modal opens', () => {
    const { rerender } = render(<ClientCardModal {...defaultProps} isOpen={false} />);
    // Open the modal
    rerender(<ClientCardModal {...defaultProps} isOpen={true} />);
    // ClientInfoTab should be shown (default tab is 'client')
    expect(screen.getByTestId('client-info-tab')).toBeInTheDocument();
  });

  it('switches to record tab when record button is clicked', () => {
    mockQueriesForRecordsAndActivities();
    render(<ClientCardModal {...defaultProps} />);
    // Click on first record tab
    fireEvent.click(screen.getByText('10.05.2026'));
    expect(screen.getByTestId('client-record-tab')).toBeInTheDocument();
    expect(screen.getByTestId('record-id').textContent).toBe('rec1');
  });

  it('passes clientId to ClientRecordTab', () => {
    mockQueriesForRecordsAndActivities();
    render(<ClientCardModal {...defaultProps} />);
    fireEvent.click(screen.getByText('10.05.2026'));
    expect(screen.getByTestId('record-client-id').textContent).toBe('c1');
  });

  it('shows ClientInfoTab by default (client tab active)', () => {
    render(<ClientCardModal {...defaultProps} />);
    expect(screen.getByTestId('client-info-tab')).toBeInTheDocument();
    expect(screen.getByTestId('info-client-name').textContent).toBe('Анна Иванова');
  });

  it('shows record date buttons for each record', () => {
    mockQueriesForRecordsAndActivities();
    render(<ClientCardModal {...defaultProps} />);
    // Should have 2 record tabs + 1 client tab
    expect(screen.getByText('10.05.2026')).toBeInTheDocument();
    expect(screen.getByText('20.04.2026')).toBeInTheDocument();
  });

  it('shows activity date and time in record tab buttons', () => {
    // Uses custom activities with different times
    mockQueriesForRecordsAndActivities(mockRecords, [
      { id: 'ev_1', start: '2026-05-10T14:00:00', duration: 150 }, // integer minutes (GH #142 canon)
      { id: 'ev_2', start: '2026-04-20T18:00:00', duration: 120 },
    ]);
    render(<ClientCardModal {...defaultProps} />);
    // Should show activity start dates, not record created_at
    expect(screen.getByText('10.05.2026')).toBeInTheDocument();
    expect(screen.getByText('14:00')).toBeInTheDocument();
    expect(screen.getByText('20.04.2026')).toBeInTheDocument();
    expect(screen.getByText('18:00')).toBeInTheDocument();
  });

  it('renders two-panel layout (left panel + right panel)', () => {
    const { container } = render(<ClientCardModal {...defaultProps} />);
    const modal = screen.getByTestId('client-card-modal');
    // Modal should contain a left panel and a right panel
    expect(modal.querySelector('[data-testid="client-card-left-panel"]')).toBeInTheDocument();
    expect(modal.querySelector('[data-testid="client-card-right-panel"]')).toBeInTheDocument();
  });

  it('ClientInfoTab onSave calls the update hook', () => {
    render(<ClientCardModal {...defaultProps} />);
    fireEvent.click(screen.getByTestId('info-save'));
    expect(updateHook.mutateAsync).toHaveBeenCalledWith({
      id: 'c1',
      data: { name: 'updated', phone: null, email: null, channel: null },
    });
  });

  it('footer «Удалить» with 409 + dependencies triggers the DeleteDialog flow (no window.confirm)', async () => {
    deleteHook.removeClient = vi.fn().mockRejectedValue(
      new ApiError(409, 'Удаление невозможно', 'CONFLICT', DEPS_CHOICE),
    );
    const onClose = vi.fn();
    render(<ClientCardModal {...defaultProps} onClose={onClose} />);
    fireEvent.click(screen.getByText('Удалить'));

    await waitFor(() => expect(deleteHook.removeClient).toHaveBeenCalledWith(mockClientWithStats));
    // 409 + dependencies → DeleteDialog opens
    await waitFor(() => expect(screen.getByTestId('delete-dialog')).toBeInTheDocument());
    expect(screen.getByTestId('delete-dialog-title').textContent).toContain('Анна Иванова');
  });

  it('footer "Удалить" with 204 dry-run success closes the modal immediately', async () => {
    deleteHook.removeClient = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(<ClientCardModal {...defaultProps} onClose={onClose} />);
    fireEvent.click(screen.getByText('Удалить'));

    await waitFor(() => expect(deleteHook.removeClient).toHaveBeenCalledWith(mockClientWithStats));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(screen.queryByTestId('delete-dialog')).not.toBeInTheDocument();
  });

  it('Mode B "Архивировать" calls the archive hook and closes the modal', async () => {
    const blocked: DependencyNode[] = [
      { entity: 'activities', auto: false, relation: 'Активность', count: 1, allowed_actions: [], message: null },
    ];
    deleteHook.removeClient = vi.fn().mockRejectedValue(
      new ApiError(409, 'Удаление невозможно', 'CONFLICT', blocked),
    );
    archiveHook.mutateAsync = vi.fn().mockResolvedValue({ ...mockClientWithStats, archived: true });
    const onClose = vi.fn();
    render(<ClientCardModal {...defaultProps} onClose={onClose} />);
    fireEvent.click(screen.getByText('Удалить'));

    await waitFor(() => expect(screen.getByTestId('delete-dialog-archive-btn')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('delete-dialog-archive-btn'));

    await waitFor(() => expect(archiveHook.mutateAsync).toHaveBeenCalledWith('c1'));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('shows "В архив" button for an active client and "Восстановить" for an archived one (#198)', async () => {
    archiveHook.mutateAsync = vi.fn().mockResolvedValue({ ...mockClientWithStats, archived: true });
    restoreHook.mutateAsync = vi.fn().mockResolvedValue({ ...mockClientWithStats, archived: false });
    const onClose = vi.fn();

    const { unmount } = render(<ClientCardModal {...defaultProps} onClose={onClose} />);
    fireEvent.click(screen.getByText('В архив'));
    await waitFor(() => expect(archiveHook.mutateAsync).toHaveBeenCalledWith('c1'));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    unmount();

    const archivedClient = { ...mockClientWithStats, archived: true };
    render(<ClientCardModal {...defaultProps} client={archivedClient} onClose={onClose} />);
    fireEvent.click(screen.getByText('Восстановить'));
    await waitFor(() => expect(restoreHook.mutateAsync).toHaveBeenCalledWith('c1'));
  });

  // ─── Tab switching edge cases ───────────────────────────────────────────

  describe('tab switching', () => {
    it('switches back to client tab from record tab', () => {
      mockQueriesForRecordsAndActivities();
      render(<ClientCardModal {...defaultProps} />);

      // Start on client tab
      expect(screen.getByTestId('client-info-tab')).toBeInTheDocument();

      // Switch to a record tab
      fireEvent.click(screen.getByText('10.05.2026'));
      expect(screen.getByTestId('client-record-tab')).toBeInTheDocument();

      // Switch back to client tab
      fireEvent.click(screen.getByText('Клиент'));
      expect(screen.getByTestId('client-info-tab')).toBeInTheDocument();
      expect(screen.queryByTestId('client-record-tab')).not.toBeInTheDocument();
    });

    it('resets to client tab when modal is closed and reopened', () => {
      mockQueriesForRecordsAndActivities();
      const { rerender } = render(
        <ClientCardModal {...defaultProps} isOpen={true} />,
      );

      // Switch to record tab
      fireEvent.click(screen.getByText('10.05.2026'));
      expect(screen.getByTestId('client-record-tab')).toBeInTheDocument();

      // Close modal
      rerender(<ClientCardModal {...defaultProps} isOpen={false} />);
      expect(screen.queryByTestId('client-card-modal')).not.toBeInTheDocument();

      // Reopen modal
      rerender(<ClientCardModal {...defaultProps} isOpen={true} />);
      // Should reset to client tab
      expect(screen.getByTestId('client-info-tab')).toBeInTheDocument();
    });

    it('renders the correct record tab content for different records', () => {
      mockQueriesForRecordsAndActivities();
      render(<ClientCardModal {...defaultProps} />);

      // Click first record
      fireEvent.click(screen.getByText('10.05.2026'));
      expect(screen.getByTestId('record-id').textContent).toBe('rec1');

      // Switch back to client, then click second record
      fireEvent.click(screen.getByText('Клиент'));
      fireEvent.click(screen.getByText('20.04.2026'));
      expect(screen.getByTestId('record-id').textContent).toBe('rec2');
    });

    it('Клиент tab has active styling when selected', () => {
      render(<ClientCardModal {...defaultProps} />);
      const clientTab = screen.getByText('Клиент');
      expect(clientTab.className).toContain('bg-brand');
      expect(clientTab.className).toContain('text-white');
    });

    it('does not render record tabs when client has no records', () => {
      mockUseQuery.mockReturnValue({ data: [], isLoading: false });
      render(<ClientCardModal {...defaultProps} />);
      expect(screen.getByText('Клиент')).toBeInTheDocument();
      // No date-based record buttons
      expect(screen.queryByText(/10\.05\.2026/)).not.toBeInTheDocument();
    });
  });

  // ─── Modal close behavior ───────────────────────────────────────────────

  describe('modal close behavior', () => {
    it('does not call onClose when clicking inside the modal content', () => {
      const onClose = vi.fn();
      render(<ClientCardModal {...defaultProps} onClose={onClose} />);
      // Click on the modal body
      fireEvent.click(screen.getByTestId('client-card-left-panel'));
      expect(onClose).not.toHaveBeenCalled();
    });

    it('passing null client in view mode still renders modal header', () => {
      render(<ClientCardModal {...defaultProps} client={null} mode="view" />);
      expect(screen.getByTestId('client-card-modal')).toBeInTheDocument();
    });

    it('closes modal on Escape key', () => {
      const onClose = vi.fn();
      render(<ClientCardModal {...defaultProps} onClose={onClose} />);
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(onClose).toHaveBeenCalled();
    });

    it('does not close modal on other key presses', () => {
      const onClose = vi.fn();
      render(<ClientCardModal {...defaultProps} onClose={onClose} />);
      fireEvent.keyDown(document, { key: 'Enter' });
      expect(onClose).not.toHaveBeenCalled();
    });

    it('does not close on Escape when modal is closed', () => {
      const onClose = vi.fn();
      render(<ClientCardModal {...defaultProps} isOpen={false} onClose={onClose} />);
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(onClose).not.toHaveBeenCalled();
    });
  });

  // ─── Create mode — keep modal open ─────────────────────────────────────

  describe('create mode', () => {
    it('calls onClientCreated instead of onClose after successful create', async () => {
      const onClientCreated = vi.fn();
      // createClient returns ClientResponse — WITHOUT stats fields (#301: the
      // modal must complete the shape with honest zeros, never `as any`).
      const createdResponse = {
        id: 'new-c1',
        name: 'Новый',
        phone: null,
        email: null,
        channel: null,
        created_at: '2026-01-01T00:00:00',
        updated_at: '2026-01-01T00:00:00',
        archived: false,
      };
      createHook.mutateAsync = vi.fn().mockResolvedValue(createdResponse);

      render(
        <ClientCardModal
          {...defaultProps}
          client={null}
          mode="create"
          onClientCreated={onClientCreated}
        />,
      );

      fireEvent.click(screen.getByTestId('info-save'));

      // Wait for async create
      const { waitFor } = await import('@testing-library/react');
      await waitFor(() => {
        expect(createHook.mutateAsync).toHaveBeenCalled();
      });
      // Honest zeros: a brand-new client has no records/payments history yet.
      expect(onClientCreated).toHaveBeenCalledWith({
        ...createdResponse,
        records_count: 0,
        last_record: null,
        total_paid: 0,
        missed_records: 0,
      });
    });
  });
});

// ─── Record tab integration: payment summary + save button ─────────────

describe('ClientCardModal — Record tab integration', () => {
  const defaultProps = {
    client: mockClientWithStats,
    isOpen: true,
    onClose: vi.fn(),
    mode: 'view' as const,
  };

  beforeEach(() => {
    mockUseQuery.mockReturnValue({ data: [], isLoading: false });
    // Reset payment summary mock state
    getMockRecordTabState.reset({ total: 7000, paid: 3500, remaining: 3500 });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('record tab shows payment summary with correct totals', async () => {
    // Set up records with visits and payments
    getMockRecordTabState.reset({ total: 7000, paid: 3500, remaining: 3500 });
    mockQueriesForRecordsAndActivities();

    render(<ClientCardModal {...defaultProps} />);

    // Switch to record tab
    fireEvent.click(screen.getByText('10.05.2026'));

    await waitFor(() => {
      expect(screen.getByTestId('client-record-tab')).toBeInTheDocument();
    });

    // Verify payment summary displays correct totals
    // Note: toLocaleString('ru-RU') uses non-breaking space (U+00A0) as thousands separator
    const nbsp = '\u00A0';
    expect(screen.getByTestId('total-price').textContent).toBe(`7${nbsp}000 ₽`);
    expect(screen.getByTestId('paid-amount').textContent).toBe(`3${nbsp}500 ₽`);
    expect(screen.getByTestId('remaining-amount').textContent).toBe(`3${nbsp}500 ₽`);
  });

  it('record tab shows zero remaining when fully paid', async () => {
    getMockRecordTabState.reset({ total: 3500, paid: 3500, remaining: 0 });
    mockQueriesForRecordsAndActivities();

    render(<ClientCardModal {...defaultProps} />);

    fireEvent.click(screen.getByText('10.05.2026'));

    await waitFor(() => {
      expect(screen.getByTestId('client-record-tab')).toBeInTheDocument();
    });

    const nbsp = '\u00A0';
    expect(screen.getByTestId('total-price').textContent).toBe(`3${nbsp}500 ₽`);
    expect(screen.getByTestId('paid-amount').textContent).toBe(`3${nbsp}500 ₽`);
    expect(screen.getByTestId('remaining-amount').textContent).toBe('0 ₽');
  });

  it('record tab save button activates on comment change', async () => {
    mockQueriesForRecordsAndActivities();

    render(<ClientCardModal {...defaultProps} />);

    fireEvent.click(screen.getByText('10.05.2026'));

    await waitFor(() => {
      expect(screen.getByTestId('client-record-tab')).toBeInTheDocument();
    });

    // Save button should be disabled initially
    const saveBtn = screen.getByTestId('btn-save-record');
    expect(saveBtn).toBeDisabled();

    // Change comment
    fireEvent.change(screen.getByTestId('record-comment'), {
      target: { value: 'Новый комментарий' },
    });

    // Save button should now be enabled
    expect(saveBtn).toBeEnabled();
  });

  it('record tab save button disables after cancel (no cancel in mock, but test dirty state)', async () => {
    mockQueriesForRecordsAndActivities();

    render(<ClientCardModal {...defaultProps} />);

    fireEvent.click(screen.getByText('10.05.2026'));

    await waitFor(() => {
      expect(screen.getByTestId('client-record-tab')).toBeInTheDocument();
    });

    // Save should be disabled
    const saveBtn = screen.getByTestId('btn-save-record');
    expect(saveBtn).toBeDisabled();

    // Change to dirty
    fireEvent.change(screen.getByTestId('record-comment'), {
      target: { value: 'Тест' },
    });
    expect(saveBtn).toBeEnabled();
  });
});
