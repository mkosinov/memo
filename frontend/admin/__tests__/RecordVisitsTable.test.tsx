/**
 * Tests for RecordVisitsTable — row-state management.
 *
 * Spec (#127 Task 5):
 *   - Saved rows = useMemo(() => visits.map(v => visitResponseToRow(v, visitorsMap)), [visits, visitorsMap])
 *   - Draft rows (id === null) = separate useState
 *   - Render = [...savedRows, ...drafts]
 *   - handleAddClick → setDrafts(...)
 *   - handleRemove (draft) → setDrafts(prev => prev.filter(r => r !== row))
 *   - handleDeleteRow (saved) → call onDeleteVisit(id) — NO local filter
 *   - onSaved → preserve submitted name/age until the cache catches up
 *
 * The component must NOT use a useEffect to re-sync local state from the visits
 * prop (this was the source of Bug #3 "row disappears" — the effect overwrote
 * local editing state mid-edit).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';

// ─── Mock UIContext ──────────────────────────────────────────────────────────

vi.mock('@/contexts/UIContext', () => ({
  useUI: vi.fn(),
}));

import { useUI } from '@/contexts/UIContext';
const mockUseUI = vi.mocked(useUI);

import { RecordVisitsTable } from '../app/components/shared/record/blocks/RecordVisitsTable';
import type { VisitResponse, TariffResponse } from '@memo/api-client';

// ─── Mock data ───────────────────────────────────────────────────────────────

const mockTariffs: TariffResponse[] = [
  { id: 't1', service_id: 's1', title: 'Взрослый', price: 3500, description: null, audience: 'adult', tariff_type: 'group' },
  { id: 't2', service_id: 's1', title: 'Детский', price: 2500, description: null, audience: 'kid', tariff_type: 'group' },
];

const emptyVisitorsMap = new Map<string, { name: string; age: number | null }>();

/** Standard "save" response — mirrors what `addVisit` returns. */
const SAVED_VISIT: VisitResponse = {
  id: 'v_new',
  record_id: 'r1',
  visitor_id: 'vis_new',
  tariff_id: 't1',
  price: 3500,
  custom_price: null,
  status: 'waiting',
  created_at: '',
  updated_at: '',
};

// ─── Helper ──────────────────────────────────────────────────────────────────

afterEach(() => vi.restoreAllMocks());

function makeMocks(opts: {
  onAddVisit?: (data: any) => Promise<VisitResponse>;
  onPatchVisit?: (id: string, data: any) => Promise<VisitResponse>;
  onDeleteVisit?: (id: string) => Promise<void>;
} = {}) {
  return {
    onAddVisit: opts.onAddVisit ?? vi.fn().mockResolvedValue(SAVED_VISIT),
    onPatchVisit: opts.onPatchVisit ?? vi.fn().mockImplementation(async (id) => ({
      id,
      record_id: 'r1',
      visitor_id: `vis_${id}`,
      tariff_id: 't1',
      price: 3500,
      custom_price: null,
      status: 'waiting',
      created_at: '',
      updated_at: '',
    } as VisitResponse)),
    onDeleteVisit: opts.onDeleteVisit ?? vi.fn().mockResolvedValue(undefined),
    onChangeVisitor: vi.fn(),
    // #257 D7: single point PATCH /visits/{id} {visitor_id} — never rejects in
    // production (the caller's wrapper catches and toasts), but tests mock the raw
    // rejection path to verify the row returns to «Аноним».
    onConvertAnonymousVisit: vi.fn().mockResolvedValue(undefined),
  };
}

function renderVisitsTable(
  opts: {
    visits?: VisitResponse[];
    visitorsMap?: Map<string, { name: string; age: number | null }>;
    mocks?: ReturnType<typeof makeMocks>;
  } = {},
) {
  const showToast = vi.fn();
  mockUseUI.mockReturnValue({
    deleteMode: false,
    toggleDeleteMode: vi.fn(),
    toasts: [],
    showToast,
    hideToast: vi.fn(),
    restartCountdown: vi.fn(),
    sidebarCollapsed: false,
    toggleSidebar: vi.fn(),
    rightPanelCollapsed: true,
    toggleRightPanel: vi.fn(),
    theme: 'light' as const,
    toggleTheme: vi.fn(),
  });

  const mocks = opts.mocks ?? makeMocks();

  const utils = render(
    <RecordVisitsTable
      visits={opts.visits ?? []}
      visitorsMap={opts.visitorsMap ?? emptyVisitorsMap}
      tariffs={mockTariffs}
      totalCost={0}
      clientId="c1"
      onAddVisit={mocks.onAddVisit}
      onPatchVisit={mocks.onPatchVisit}
      onDeleteVisit={mocks.onDeleteVisit}
      onChangeVisitor={mocks.onChangeVisitor}
      onConvertAnonymousVisit={mocks.onConvertAnonymousVisit}
    />,
  );

  return { ...mocks, showToast, ...utils };
}

function rerender(
  utils: ReturnType<typeof render>,
  opts: {
    visits?: VisitResponse[];
    visitorsMap?: Map<string, { name: string; age: number | null }>;
    mocks?: ReturnType<typeof makeMocks>;
  },
) {
  const mocks = opts.mocks ?? makeMocks();
  utils.rerender(
    <RecordVisitsTable
      visits={opts.visits ?? []}
      visitorsMap={opts.visitorsMap ?? emptyVisitorsMap}
      tariffs={mockTariffs}
      totalCost={0}
      clientId="c1"
      onAddVisit={mocks.onAddVisit}
      onPatchVisit={mocks.onPatchVisit}
      onDeleteVisit={mocks.onDeleteVisit}
      onChangeVisitor={mocks.onChangeVisitor}
      onConvertAnonymousVisit={mocks.onConvertAnonymousVisit}
    />,
  );
  return mocks;
}

// ─── Tests: existing behavior preserved ──────────────────────────────────────

describe('RecordVisitsTable — new-row save (preserves existing behavior)', () => {
  it('saves anonymous visit (blank name) on Enter', async () => {
    const { onAddVisit } = renderVisitsTable();

    fireEvent.click(screen.getByTestId('btn-add-visitor'));
    expect(screen.getByTestId('visit-row-new')).toBeInTheDocument();

    const nameInput = screen.getByTestId('add-visitor-name');
    fireEvent.keyDown(nameInput, { key: 'Enter' });

    await waitFor(() => expect(onAddVisit).toHaveBeenCalledTimes(1));
    expect(onAddVisit).toHaveBeenCalledWith(
      expect.objectContaining({ name: '' }),
    );
  });

  it('saves visit with only tariff selected (no name, no age)', async () => {
    const { onAddVisit } = renderVisitsTable();

    fireEvent.click(screen.getByTestId('btn-add-visitor'));

    const tariffSelect = screen.getByTestId('add-visitor-tariff');
    fireEvent.change(tariffSelect, { target: { value: 't2' } });

    const nameInput = screen.getByTestId('add-visitor-name');
    fireEvent.keyDown(nameInput, { key: 'Enter' });

    await waitFor(() => expect(onAddVisit).toHaveBeenCalledTimes(1));
    expect(onAddVisit).toHaveBeenCalledWith(
      expect.objectContaining({
        name: '',
        tariff_id: 't2',
        price: 2500,
      }),
    );
  });
});

// ─── Tests: default-tariff resolver (GH #284, spec §2.4–2.5) ──────────────────

describe('RecordVisitsTable — default tariff via resolver (GH #284)', () => {
  it('draft row defaults to the first adult tariff, not the first in list', () => {
    // Spec §2.4: empty age → «взрослая» сторона → first tariff with audience="adult".
    // mockTariffs = [Взрослый(adult, 3500), Детский(kid, 2500)] — first IS adult here,
    // so use a kid-first list to prove the classifier (not position) picks it.
    const kidFirstTariffs: TariffResponse[] = [
      { id: 't2', service_id: 's1', title: 'Детский', price: 2500, description: null, audience: 'kid', tariff_type: 'group' },
      { id: 't1', service_id: 's1', title: 'Взрослый', price: 3500, description: null, audience: 'adult', tariff_type: 'group' },
    ];
    render(<RecordVisitsTable
      visits={[]}
      visitorsMap={emptyVisitorsMap}
      tariffs={kidFirstTariffs}
      totalCost={0}
      clientId="c1"
      onAddVisit={vi.fn().mockResolvedValue(SAVED_VISIT)}
      onPatchVisit={vi.fn().mockResolvedValue(SAVED_VISIT)}
      onDeleteVisit={vi.fn().mockResolvedValue(undefined)}
      onChangeVisitor={vi.fn()}
      onConvertAnonymousVisit={vi.fn().mockResolvedValue(undefined)}
    />);

    fireEvent.click(screen.getByTestId('btn-add-visitor'));

    expect((screen.getByTestId('add-visitor-tariff') as HTMLSelectElement).value).toBe('t1');
  });

  it('age change on a new row ALWAYS re-resolves the tariff and rewrites the price (overwrites manual pick)', () => {
    // Spec §2.5: any age change re-substitutes the tariff by the rule — even
    // clobbering a manual tariff pick (owner decision, no undo mechanism).
    renderVisitsTable();

    fireEvent.click(screen.getByTestId('btn-add-visitor'));

    // Manual pick: Детский (kid, 2500)
    fireEvent.change(screen.getByTestId('add-visitor-tariff'), { target: { value: 't2' } });
    expect((screen.getByTestId('add-visitor-tariff') as HTMLSelectElement).value).toBe('t2');

    // Age 7 (kid) → re-resolve keeps kid side: Детский, price 2500
    fireEvent.change(screen.getByTestId('add-visitor-age'), { target: { value: '7' } });
    expect((screen.getByTestId('add-visitor-tariff') as HTMLSelectElement).value).toBe('t2');
    expect(draftPriceValue()).toBe('2500');

    // Age 14 (teen → adult side) → re-resolve flips to Взрослый, price 3500
    fireEvent.change(screen.getByTestId('add-visitor-age'), { target: { value: '14' } });
    expect((screen.getByTestId('add-visitor-tariff') as HTMLSelectElement).value).toBe('t1');
    expect(draftPriceValue()).toBe('3500');

    // Back to «Взрослый» sentinel → still the adult tariff
    fireEvent.change(screen.getByTestId('add-visitor-age'), { target: { value: 'adult' } });
    expect((screen.getByTestId('add-visitor-tariff') as HTMLSelectElement).value).toBe('t1');
    expect(draftPriceValue()).toBe('3500');
  });

  /** The price input of the single unsaved draft row (row testid = visit-row-new). */
  function draftPriceValue(): string {
    const row = screen.getByTestId('visit-row-new');
    const input = row.querySelector('input[type="number"]') as HTMLInputElement;
    expect(input).toBeTruthy();
    return input.value;
  }
});

// ─── Tests: new behavior (RED — failing against current code) ────────────────

describe('RecordVisitsTable — saved rows derive from visits prop (useMemo)', () => {
  it('renders saved rows derived from visits prop', () => {
    const visits: VisitResponse[] = [
      { ...SAVED_VISIT, id: 'v1', visitor_id: 'vis1' },
      { ...SAVED_VISIT, id: 'v2', visitor_id: 'vis2' },
    ];
    renderVisitsTable({ visits });

    expect(screen.getByTestId('visit-row-v1')).toBeInTheDocument();
    expect(screen.getByTestId('visit-row-v2')).toBeInTheDocument();
  });

  it('saved row disappears when visits prop no longer contains it (cache update)', () => {
    const visits: VisitResponse[] = [
      { ...SAVED_VISIT, id: 'v1', visitor_id: 'vis1' },
      { ...SAVED_VISIT, id: 'v2', visitor_id: 'vis2' },
    ];
    const utils = renderVisitsTable({ visits });
    expect(screen.getByTestId('visit-row-v1')).toBeInTheDocument();

    // Simulate the parent re-rendering after v1 was removed from the cache
    // (e.g. by the optimistic `removeVisit` helper from Task 4).
    const remaining: VisitResponse[] = [
      { ...SAVED_VISIT, id: 'v2', visitor_id: 'vis2' },
    ];
    rerender(utils, { visits: remaining });

    expect(screen.queryByTestId('visit-row-v1')).not.toBeInTheDocument();
    expect(screen.getByTestId('visit-row-v2')).toBeInTheDocument();
  });

  it('does not keep a stale local copy of a deleted saved row', async () => {
    // Parent state has v1 + v2; user clicks × on v1.
    // After the optimistic cache update (parent rerenders with [v2]),
    // v1 must be gone — not kept in a local cache.
    const visits: VisitResponse[] = [
      { ...SAVED_VISIT, id: 'v1', visitor_id: 'vis1' },
      { ...SAVED_VISIT, id: 'v2', visitor_id: 'vis2' },
    ];
    const mocks = makeMocks();
    const utils = renderVisitsTable({ visits, mocks });

    // Click × on v1
    fireEvent.click(screen.getByTestId('visit-row-v1-delete'));

    // onDeleteVisit should be called with the id
    await waitFor(() => expect(mocks.onDeleteVisit).toHaveBeenCalledWith('v1'));

    // Parent rerenders without v1 (optimistic cache update)
    const remaining: VisitResponse[] = [
      { ...SAVED_VISIT, id: 'v2', visitor_id: 'vis2' },
    ];
    rerender(utils, { visits: remaining, mocks });

    // v1 is gone
    expect(screen.queryByTestId('visit-row-v1')).not.toBeInTheDocument();
    // v2 still present
    expect(screen.getByTestId('visit-row-v2')).toBeInTheDocument();
  });

  it('does NOT locally filter the deleted row — if the visits prop still has it, the row stays (cache rollback)', async () => {
    // Spec (Task 5): "handleDeleteRow (saved) → call onDeleteVisit(id) — do NOT
    // locally filter saved rows; the useMemo reacts to the cache change."
    //
    // The new architecture trusts the visits prop as the single source of truth.
    // If the parent doesn't remove the visit (e.g., delete was rolled back
    // server-side, or the cache hasn't been updated yet), the row must stay
    // visible — NOT be hidden by a local filter.
    const visits: VisitResponse[] = [
      { ...SAVED_VISIT, id: 'v1', visitor_id: 'vis1' },
      { ...SAVED_VISIT, id: 'v2', visitor_id: 'vis2' },
    ];
    const mocks = makeMocks();
    const utils = renderVisitsTable({ visits, mocks });

    // Click × on v1 — onDeleteVisit is called
    fireEvent.click(screen.getByTestId('visit-row-v1-delete'));
    await waitFor(() => expect(mocks.onDeleteVisit).toHaveBeenCalledWith('v1'));

    // Simulate a cache rollback: the parent re-renders with the SAME visits
    // (the delete was undone server-side, so the visit is back in the list).
    rerender(utils, { visits, mocks });

    // In the new architecture (useMemo), the row MUST still be visible —
    // there is no local filter to hide it. (The OLD architecture with
    // setRows(prev => prev.filter(...)) would have hidden it.)
    expect(screen.getByTestId('visit-row-v1')).toBeInTheDocument();
    expect(screen.getByTestId('visit-row-v2')).toBeInTheDocument();
  });
});

describe('RecordVisitsTable — drafts isolated from visits prop', () => {
  it('draft row renders alongside saved rows', () => {
    const visits: VisitResponse[] = [
      { ...SAVED_VISIT, id: 'v1', visitor_id: 'vis1' },
    ];
    renderVisitsTable({ visits });

    expect(screen.getByTestId('visit-row-v1')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('btn-add-visitor'));
    expect(screen.getByTestId('visit-row-new')).toBeInTheDocument();
    // saved row is still there
    expect(screen.getByTestId('visit-row-v1')).toBeInTheDocument();
  });

  it('draft editing state is preserved when parent rerenders with the same visits (no useEffect overwrite)', () => {
    // Reproduces Bug #3: in the old code, a useEffect on `visits` re-derived
    // local state and clobbered the user's in-progress draft.
    const visits: VisitResponse[] = [
      { ...SAVED_VISIT, id: 'v1', visitor_id: 'vis1' },
    ];
    const utils = renderVisitsTable({ visits });

    // Add a draft
    fireEvent.click(screen.getByTestId('btn-add-visitor'));
    const nameInput = screen.getByTestId('add-visitor-name');
    fireEvent.change(nameInput, { target: { value: 'Анна' } });
    expect((nameInput as HTMLInputElement).value).toBe('Анна');

    // Parent rerenders with the same visits (new array reference — common after
    // unrelated refetches). The draft input must keep its value.
    const sameVisitsRef: VisitResponse[] = [
      { ...SAVED_VISIT, id: 'v1', visitor_id: 'vis1' },
    ];
    rerender(utils, { visits: sameVisitsRef });

    // The draft row is still there with the typed name
    const draftRow = screen.getByTestId('visit-row-new');
    expect(draftRow).toBeInTheDocument();
    const preservedInput = screen.getByTestId('add-visitor-name') as HTMLInputElement;
    expect(preservedInput.value).toBe('Анна');
  });

  it('handleRemove on a draft row removes only the draft (saved rows untouched)', () => {
    const visits: VisitResponse[] = [
      { ...SAVED_VISIT, id: 'v1', visitor_id: 'vis1' },
    ];
    renderVisitsTable({ visits });

    // Add a draft
    fireEvent.click(screen.getByTestId('btn-add-visitor'));
    expect(screen.getByTestId('visit-row-new')).toBeInTheDocument();

    // Click × on the draft
    fireEvent.click(screen.getByTestId('visit-row-new-delete'));

    // Draft is gone, saved row remains
    expect(screen.queryByTestId('visit-row-new')).not.toBeInTheDocument();
    expect(screen.getByTestId('visit-row-v1')).toBeInTheDocument();
  });
});

describe('RecordVisitsTable — onSaved removes the draft from drafts', () => {
  it('after save, the draft row is removed (the saved row will be served by the cache)', async () => {
    // Simulate the post-save flow:
    // 1. User adds a draft
    // 2. User presses Enter
    // 3. onAddVisit resolves → onSaved fires
    // 4. Parent re-renders with the new visit in `visits` (cache caught up)
    //    AND the visitorsMap has the new visitor.
    const mocks = makeMocks();
    const utils = renderVisitsTable({ mocks });

    // 1. Add draft
    fireEvent.click(screen.getByTestId('btn-add-visitor'));
    const nameInput = screen.getByTestId('add-visitor-name');
    fireEvent.change(nameInput, { target: { value: 'Анна' } });

    // 2. Save
    fireEvent.keyDown(nameInput, { key: 'Enter' });
    await waitFor(() => expect(mocks.onAddVisit).toHaveBeenCalledTimes(1));

    // 3-4. Parent re-renders with the new visit in visits AND visitorsMap.
    // The draft row should NOT be in the DOM anymore — savedRows useMemo
    // produces the row from the cache, and the duplicate draft is removed.
    const newVisitorsMap = new Map<string, { name: string; age: number | null }>([
      ['vis_new', { name: 'Анна', age: null }],
    ]);
    const newVisits: VisitResponse[] = [{ ...SAVED_VISIT, id: 'v_new', visitor_id: 'vis_new' }];
    rerender(utils, { visits: newVisits, visitorsMap: newVisitorsMap, mocks });

    // Draft is gone, saved row appears
    expect(screen.queryByTestId('visit-row-new')).not.toBeInTheDocument();
    expect(screen.getByTestId('visit-row-v_new')).toBeInTheDocument();
    // The name input shows "Анна" (from the visitorsMap)
    const savedRow = screen.getByTestId('visit-row-v_new');
    const savedNameInput = savedRow.querySelector('input[type="text"]') as HTMLInputElement;
    expect(savedNameInput.value).toBe('Анна');
  });

  it('preserves submitted name/age between onSaved and the cache refetch (no flicker to blank)', async () => {
    // Spec note: "Preserve submitted values behavior (name/age) until the
    // cache refetch resolves." Between onAddVisit resolving and the parent
    // rerendering with the new visit + visitorsMap, the user must still see
    // the submitted name (the visitorsMap is still stale).
    const mocks = makeMocks();
    renderVisitsTable({ mocks });

    // Add a draft, type a name, save
    fireEvent.click(screen.getByTestId('btn-add-visitor'));
    const nameInput = screen.getByTestId('add-visitor-name');
    fireEvent.change(nameInput, { target: { value: 'Анна' } });
    fireEvent.keyDown(nameInput, { key: 'Enter' });

    // onAddVisit resolves, onSaved fires — but the parent has NOT rerendered
    // with the new visit yet. The row with id=v_new must still be in the DOM
    // (preserving "Анна") because we're waiting for the cache to catch up.
    await waitFor(() => expect(mocks.onAddVisit).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      const savedRow = screen.getByTestId('visit-row-v_new');
      expect(savedRow).toBeInTheDocument();
    });

    // The name input must show "Анна" (not blank / "Аноним")
    const savedRow = screen.getByTestId('visit-row-v_new');
    const savedNameInput = savedRow.querySelector('input[type="text"]') as HTMLInputElement;
    expect(savedNameInput).toBeTruthy();
    expect(savedNameInput.value).toBe('Анна');
  });
});

// ─── Tests: saved anonymous row conversion (#257 D7/D9, US3) ─────────────────

describe('RecordVisitsTable — saved anonymous row conversion (#257)', () => {
  /** A saved visit with no visitor — the #257 anonymous row. */
  const ANON_VISIT: VisitResponse = { ...SAVED_VISIT, id: 'v1', visitor_id: null };

  function getNameInput(): HTMLInputElement {
    const row = screen.getByTestId('visit-row-v1');
    const input = row.querySelector('input[type="text"]') as HTMLInputElement | null;
    expect(input).toBeTruthy();
    return input as HTMLInputElement;
  }

  it('renders a saved anonymous row with the «Аноним» placeholder name input', () => {
    renderVisitsTable({ visits: [ANON_VISIT] });

    expect(screen.getByTestId('visit-row-v1')).toBeInTheDocument();
    const nameInput = getNameInput();
    expect(nameInput.placeholder).toBe('Аноним');
    expect(nameInput.value).toBe('');
  });

  it('name commit calls onConvertAnonymousVisit with the typed name and the row age', async () => {
    const { onConvertAnonymousVisit } = renderVisitsTable({ visits: [ANON_VISIT] });

    fireEvent.change(getNameInput(), { target: { value: 'Анна' } });
    fireEvent.blur(getNameInput());

    await waitFor(() =>
      expect(onConvertAnonymousVisit).toHaveBeenCalledWith('v1', 'Анна', null),
    );
  });

  it('age commit with a blank name shows a toast and keeps the row anonymous', async () => {
    const { onConvertAnonymousVisit, showToast } = renderVisitsTable({ visits: [ANON_VISIT] });

    fireEvent.change(screen.getByTestId('visit-v1-age'), { target: { value: '7' } });

    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith('Введите имя посетителя', 'error'),
    );
    expect(onConvertAnonymousVisit).not.toHaveBeenCalled();
  });

  it('name commit carries the age selected on the anonymous row', async () => {
    // The age pick (blank-name toast path) must be kept in formState so the
    // subsequent name commit converts the visitor with that age.
    const { onConvertAnonymousVisit } = renderVisitsTable({ visits: [ANON_VISIT] });

    fireEvent.change(screen.getByTestId('visit-v1-age'), { target: { value: '7' } });
    fireEvent.change(getNameInput(), { target: { value: 'Анна' } });
    fireEvent.blur(getNameInput());

    await waitFor(() =>
      expect(onConvertAnonymousVisit).toHaveBeenCalledWith('v1', 'Анна', 7),
    );
  });

  it('failed conversion (production wrapper shape: toast + swallow) returns the row to «Аноним»', async () => {
    // D7: "При ошибке API строка возвращается в состояние «Аноним»."
    // The PRODUCTION wrappers (ClientTab/ClientRecordTab) catch the raw
    // rejection, toast and RESOLVE — the table must reset the row on
    // settlement, not rely on a rejection contract (review-fix 1).
    const mocks = makeMocks();
    const raw = vi.fn().mockRejectedValue(new Error('409'));
    const wrapperToast = vi.fn();
    mocks.onConvertAnonymousVisit = vi.fn(
      async (visitId: string, name: string, age: number | null) => {
        try {
          await raw(visitId, name, age);
        } catch (err) {
          wrapperToast((err as Error).message);
          // Swallowed — resolves normally, like the production wrappers.
        }
      },
    );

    const { showToast } = renderVisitsTable({ visits: [ANON_VISIT], mocks });

    fireEvent.change(getNameInput(), { target: { value: 'Анна' } });
    fireEvent.blur(getNameInput());

    await waitFor(() =>
      expect(mocks.onConvertAnonymousVisit).toHaveBeenCalledWith('v1', 'Анна', null),
    );
    expect(wrapperToast).toHaveBeenCalledWith('409');
    // The row is fully reset on settle — name/age cleared, back to «Аноним».
    await waitFor(() => expect(getNameInput().value).toBe(''));
    expect((screen.getByTestId('visit-v1-age') as HTMLSelectElement).value).toBe('adult');
    // The table itself must not toast — the wrapper owns parseApiError + showToast.
    expect(showToast).not.toHaveBeenCalled();
  });

  it('ignores a second anonymous-branch commit while a conversion is pending', async () => {
    // Review-fix 2: the natural «type name, then pick age» flow must not
    // re-enter the anonymous branch — no duplicate createVisitor/PATCH, no
    // extra toast while conversion #1 is in flight.
    const mocks = makeMocks();
    let resolveConvert!: () => void;
    mocks.onConvertAnonymousVisit = vi.fn(
      () =>
        new Promise<void>((res) => {
          resolveConvert = res;
        }),
    );

    const { showToast } = renderVisitsTable({ visits: [ANON_VISIT], mocks });

    // 1. Name commit → conversion #1 (pending)
    fireEvent.change(getNameInput(), { target: { value: 'Анна' } });
    fireEvent.blur(getNameInput());
    await waitFor(() =>
      expect(mocks.onConvertAnonymousVisit).toHaveBeenCalledTimes(1),
    );

    // 2. Age pick while pending → ignored entirely
    fireEvent.change(screen.getByTestId('visit-v1-age'), { target: { value: '7' } });
    expect(mocks.onConvertAnonymousVisit).toHaveBeenCalledTimes(1);
    expect(showToast).not.toHaveBeenCalled();

    // 3. Settle → the row resets to «Аноним» (settle-reset in finally)
    resolveConvert();
    await waitFor(() => expect(getNameInput().value).toBe(''));
    expect((screen.getByTestId('visit-v1-age') as HTMLSelectElement).value).toBe('adult');
  });

  it('after a successful conversion the cells show the bound visitor from the cache', async () => {
    // Success path: the settle-reset is harmless — the row re-renders named
    // from the cache (visitorsMap), name AND age.
    const mocks = makeMocks();
    const rendered = renderVisitsTable({ visits: [ANON_VISIT], mocks });

    fireEvent.change(getNameInput(), { target: { value: 'Анна' } });
    fireEvent.blur(getNameInput());
    await waitFor(() =>
      expect(mocks.onConvertAnonymousVisit).toHaveBeenCalledWith('v1', 'Анна', null),
    );

    // Parent re-renders: the visit is now bound to the new visitor (age 7).
    const boundVisit: VisitResponse = { ...ANON_VISIT, visitor_id: 'vis_new' };
    const visitorsMap = new Map([['vis_new', { name: 'Анна', age: 7 }]]);
    rerender(rendered, { visits: [boundVisit], visitorsMap, mocks });

    await waitFor(() => {
      const nameInput = screen
        .getByTestId('visit-row-v1')
        .querySelector('input[type="text"]') as HTMLInputElement;
      expect(nameInput.value).toBe('Анна');
    });
    expect((screen.getByTestId('visit-v1-age') as HTMLSelectElement).value).toBe('7');
  });

  it('named saved row keeps the existing onChangeVisitor path (no conversion)', async () => {
    const namedVisit: VisitResponse = { ...SAVED_VISIT, id: 'v1', visitor_id: 'vis1' };
    const visitorsMap = new Map([['vis1', { name: 'Пётр', age: null }]]);
    const { onConvertAnonymousVisit, onChangeVisitor } = renderVisitsTable({
      visits: [namedVisit],
      visitorsMap,
    });

    fireEvent.change(getNameInput(), { target: { value: 'Пётр И.' } });
    fireEvent.blur(getNameInput());

    expect(onChangeVisitor).toHaveBeenCalledWith('vis1', { name: 'Пётр И.' });
    expect(onConvertAnonymousVisit).not.toHaveBeenCalled();
  });
});

// ─── Tests: saved-row age re-substitution (GH #284 spec §2.5) ────────────────

describe('RecordVisitsTable — saved-row age re-substitution (GH #284)', () => {
  /** A saved NAMED visit (visitor bound): age changes go through
   * onChangeVisitor + onPatchVisit, never the conversion branch. */
  const NAMED_VISIT: VisitResponse = {
    ...SAVED_VISIT,
    id: 'v1',
    visitor_id: 'vis1',
    tariff_id: 't1', // adult 3500 — as if picked manually over a kid age
    price: 3500,
  };

  function renderNamedRow() {
    const visitorsMap = new Map([['vis1', { name: 'Пётр', age: 6 }]]);
    const mocks = makeMocks();
    const utils = renderVisitsTable({ visits: [NAMED_VISIT], visitorsMap, mocks });
    return { ...mocks, ...utils };
  }

  it('age change on a saved named row patches the visitor age AND re-substitutes the tariff (clobbers manual pick)', async () => {
    const { onChangeVisitor, onPatchVisit } = renderNamedRow();

    // 6 → 7 (kid side): the visitor's age is patched…
    fireEvent.change(screen.getByTestId('visit-v1-age'), { target: { value: '7' } });
    expect(onChangeVisitor).toHaveBeenCalledWith('vis1', { age: 7 });

    // …and the resolver's pick (first kid = t2, 2500) is PERSISTED through
    // onPatchVisit — the manual adult pick t1 is clobbered (owner decision).
    await waitFor(() =>
      expect(onPatchVisit).toHaveBeenCalledWith('v1', { tariff_id: 't2', price: 2500 }),
    );
  });

  it('returning the age to «Взрослый» re-substitutes the adult tariff', async () => {
    const { onChangeVisitor, onPatchVisit } = renderNamedRow();

    // 6 → «Взрослый» sentinel: visitor age patched to null…
    fireEvent.change(screen.getByTestId('visit-v1-age'), { target: { value: 'adult' } });
    expect(onChangeVisitor).toHaveBeenCalledWith('vis1', { age: null });

    // …and the adult side of the resolver (t1, 3500) is persisted.
    await waitFor(() =>
      expect(onPatchVisit).toHaveBeenCalledWith('v1', { tariff_id: 't1', price: 3500 }),
    );
  });

  it('the tariff select DISPLAYS the re-substituted tariff after the cache catches up (no stale formState)', async () => {
    // Spec §4 scenario 4: «тариф вернулся к детскому… переподставился
    // взрослый тариф» — IN THE ROW. The patch alone is not enough: the
    // saved row must not revert to its pre-pick formState when the visits
    // prop re-derives (cache catch-up rerender).
    const visitorsMap = new Map([['vis1', { name: 'Пётр', age: 6 }]]);
    const mocks = makeMocks();
    const utils = renderVisitsTable({ visits: [NAMED_VISIT], visitorsMap, mocks });

    // Manual adult pick (t1)…
    fireEvent.change(screen.getByTestId('visit-v1-tariff'), { target: { value: 't1' } });

    // …then age 6→7 re-substitutes the kid tariff (t2, 2500)…
    fireEvent.change(screen.getByTestId('visit-v1-age'), { target: { value: '7' } });
    await waitFor(() =>
      expect(mocks.onPatchVisit).toHaveBeenCalledWith('v1', { tariff_id: 't2', price: 2500 }),
    );

    // …and the cache catch-up rerender (visit patched in the prop) must
    // keep displaying the substituted tariff, not the mount-time formState.
    const patchedVisit: VisitResponse = { ...NAMED_VISIT, tariff_id: 't2', price: 2500 };
    rerender(utils, { visits: [patchedVisit], visitorsMap, mocks });
    expect((screen.getByTestId('visit-v1-tariff') as HTMLSelectElement).value).toBe('t2');
  });

  it('the tariff select DISPLAYS a manual pick after the cache catches up (no visual revert)', async () => {
    // Same contract for the manual pick path (spec §2.5: «смена тарифа
    // переписывает цену строки — как сегодня», and the row keeps showing
    // what the admin picked).
    const visitorsMap = new Map([['vis1', { name: 'Пётр', age: 6 }]]);
    const mocks = makeMocks();
    const utils = renderVisitsTable({ visits: [NAMED_VISIT], visitorsMap, mocks });

    // NAMED_VISIT starts on t1 (adult): manually pick the kid tariff t2.
    fireEvent.change(screen.getByTestId('visit-v1-tariff'), { target: { value: 't2' } });
    await waitFor(() =>
      expect(mocks.onPatchVisit).toHaveBeenCalledWith('v1', { tariff_id: 't2', price: 2500 }),
    );

    const patchedVisit: VisitResponse = { ...NAMED_VISIT, tariff_id: 't2', price: 2500 };
    rerender(utils, { visits: [patchedVisit], visitorsMap, mocks });
    expect((screen.getByTestId('visit-v1-tariff') as HTMLSelectElement).value).toBe('t2');
  });
});

// ─── Tests: draft default when tariffs load late (GH #284 e2e S5 race) ───────

describe('RecordVisitsTable — draft default resolves when tariffs arrive late (GH #284)', () => {
  /** Render + rerender with an explicit tariffs list (bypasses the module mockTariffs). */
  function renderWithTariffs(tariffs: TariffResponse[], visits: VisitResponse[] = []) {
    return render(
      <RecordVisitsTable
        visits={visits}
        visitorsMap={emptyVisitorsMap}
        tariffs={tariffs}
        totalCost={0}
        clientId="c1"
        onAddVisit={vi.fn().mockResolvedValue(SAVED_VISIT)}
        onPatchVisit={vi.fn().mockResolvedValue(SAVED_VISIT)}
        onDeleteVisit={vi.fn().mockResolvedValue(undefined)}
        onChangeVisitor={vi.fn()}
        onConvertAnonymousVisit={vi.fn().mockResolvedValue(undefined)}
      />,
    );
  }

  it('a draft added while tariffs were EMPTY picks up the resolver default once they load', async () => {
    // The e2e S5 race: the admin clicks «+ Добавить» before the service's
    // tariffs query resolves — the draft is created tariff-less and must
    // NOT stay «— тариф —» forever (spec §2.4: the row default IS the
    // resolver result).
    const utils = renderWithTariffs([]);
    fireEvent.click(screen.getByTestId('btn-add-visitor'));
    const select = screen.getByTestId('add-visitor-tariff') as HTMLSelectElement;
    expect(select.value).toBe('');

    // Tariffs arrive (cache catch-up rerender): adult side default (t1).
    const loaded: TariffResponse[] = [
      { id: 't2', service_id: 's1', title: 'Детский', price: 2500, description: null, audience: 'kid', tariff_type: 'group' },
      { id: 't1', service_id: 's1', title: 'Взрослый', price: 3500, description: null, audience: 'adult', tariff_type: 'group' },
    ];
    utils.rerender(
      <RecordVisitsTable
        visits={[]}
        visitorsMap={emptyVisitorsMap}
        tariffs={loaded}
        totalCost={0}
        clientId="c1"
        onAddVisit={vi.fn().mockResolvedValue(SAVED_VISIT)}
        onPatchVisit={vi.fn().mockResolvedValue(SAVED_VISIT)}
        onDeleteVisit={vi.fn().mockResolvedValue(undefined)}
        onChangeVisitor={vi.fn()}
        onConvertAnonymousVisit={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    // Empty age → adult side: Взрослый (t1) — NOT the first-in-list kid.
    await waitFor(() => expect(select.value).toBe('t1'));
    const row = screen.getByTestId('visit-row-new');
    const priceInput = row.querySelector('input[type="number"]') as HTMLInputElement;
    await waitFor(() => expect(priceInput.value).toBe('3500'));
  });

  it('a late-loaded default respects the age already picked on the draft', async () => {
    // The admin picks age 6 BEFORE tariffs load — the late default must
    // resolve the kid side, not the empty-age adult side.
    const utils = renderWithTariffs([]);
    fireEvent.click(screen.getByTestId('btn-add-visitor'));
    fireEvent.change(screen.getByTestId('add-visitor-age'), { target: { value: '6' } });

    const loaded: TariffResponse[] = [
      { id: 't2', service_id: 's1', title: 'Детский', price: 2500, description: null, audience: 'kid', tariff_type: 'group' },
      { id: 't1', service_id: 's1', title: 'Взрослый', price: 3500, description: null, audience: 'adult', tariff_type: 'group' },
    ];
    utils.rerender(
      <RecordVisitsTable
        visits={[]}
        visitorsMap={emptyVisitorsMap}
        tariffs={loaded}
        totalCost={0}
        clientId="c1"
        onAddVisit={vi.fn().mockResolvedValue(SAVED_VISIT)}
        onPatchVisit={vi.fn().mockResolvedValue(SAVED_VISIT)}
        onDeleteVisit={vi.fn().mockResolvedValue(undefined)}
        onChangeVisitor={vi.fn()}
        onConvertAnonymousVisit={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    const select = screen.getByTestId('add-visitor-tariff') as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe('t2'));
  });

  it('never clobbers the admin\'s explicit «— тариф —» pick (empty string ≠ unresolved null)', async () => {
    const loaded: TariffResponse[] = [
      { id: 't1', service_id: 's1', title: 'Взрослый', price: 3500, description: null, audience: 'adult', tariff_type: 'group' },
    ];
    const utils = renderWithTariffs(loaded);
    fireEvent.click(screen.getByTestId('btn-add-visitor'));

    // Explicit empty pick → tariff_id becomes '' (NOT null).
    fireEvent.change(screen.getByTestId('add-visitor-tariff'), { target: { value: '' } });

    // Any rerender (same tariffs, new array identity) keeps the explicit pick.
    utils.rerender(
      <RecordVisitsTable
        visits={[]}
        visitorsMap={emptyVisitorsMap}
        tariffs={[...loaded]}
        totalCost={0}
        clientId="c1"
        onAddVisit={vi.fn().mockResolvedValue(SAVED_VISIT)}
        onPatchVisit={vi.fn().mockResolvedValue(SAVED_VISIT)}
        onDeleteVisit={vi.fn().mockResolvedValue(undefined)}
        onChangeVisitor={vi.fn()}
        onConvertAnonymousVisit={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    const select = screen.getByTestId('add-visitor-tariff') as HTMLSelectElement;
    // Give the (not-yet-existing) effect a chance to misfire, then assert.
    await new Promise((r) => setTimeout(r, 50));
    expect(select.value).toBe('');
  });
});

describe('RecordVisitsTable — tariff base and client price', () => {
  it('manual tariff amount unlinks the tariff and keeps the individual client price', async () => {
    const { onPatchVisit } = renderVisitsTable({ visits: [{ ...SAVED_VISIT, custom_price: 3000 }] });
    const manual = screen.getByTestId(`visit-${SAVED_VISIT.id}-tariff-manual`);
    fireEvent.change(manual, { target: { value: '4500' } });
    fireEvent.blur(manual);
    expect(onPatchVisit).toHaveBeenCalledWith(SAVED_VISIT.id, { tariff_id: null, price: 4500 });
    const row = screen.getByTestId(`visit-row-${SAVED_VISIT.id}`);
    expect(row.querySelector('input[type="number"]')).toHaveValue(3000);
    expect(screen.getByTestId(`visit-${SAVED_VISIT.id}-tariff`)).toHaveValue('');
  });

  it('client price writes only custom_price and permits a free visit', async () => {
    const { onPatchVisit } = renderVisitsTable({ visits: [SAVED_VISIT] });
    const row = screen.getByTestId(`visit-row-${SAVED_VISIT.id}`);
    const cost = row.querySelector('input[type="number"]')!;
    fireEvent.change(cost, { target: { value: '0' } });
    fireEvent.blur(cost);
    expect(onPatchVisit).toHaveBeenCalledWith(SAVED_VISIT.id, { custom_price: 0 });
    fireEvent.change(cost, { target: { value: '3500' } });
    fireEvent.blur(cost);
    expect(onPatchVisit).toHaveBeenLastCalledWith(SAVED_VISIT.id, { custom_price: null });
  });

  it('new row persists both manually entered base and independent client price', async () => {
    const { onAddVisit } = renderVisitsTable();
    fireEvent.click(screen.getByTestId('btn-add-visitor'));
    const manual = screen.getByTestId('add-visitor-tariff-manual');
    fireEvent.change(manual, { target: { value: '4500' } });
    fireEvent.blur(manual, { relatedTarget: screen.getByTestId('add-visitor-name') });
    const row = screen.getByTestId('visit-row-new');
    const cost = row.querySelector('input[type="number"]')!;
    fireEvent.change(cost, { target: { value: '4000' } });
    fireEvent.blur(cost, { relatedTarget: screen.getByTestId('add-visitor-name') });
    fireEvent.keyDown(screen.getByTestId('add-visitor-name'), { key: 'Enter' });
    await waitFor(() => expect(onAddVisit).toHaveBeenCalledWith(expect.objectContaining({
      tariff_id: null, price: 4500, custom_price: 4000,
    })));
  });
});
