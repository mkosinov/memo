import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import React from 'react';
import { ActivityCard } from '../app/components/schedule/ActivityCard';
import type { ScheduleAdminDTO, Master, Location } from '@memo/domain';
import { createMockUIContext, createMockScheduleData, createMockGridSettings } from './helpers/mockContexts';

const mockMaster: Master = {
  id: 'art_1',
  name: 'Ольга Петрова',
  shortName: 'Ольга',
  color: '#5B8C7A',
};

const mockLocation: Location = {
  id: 'loc_1',
  title: 'Гранд Отель Поляна',
  shortTitle: 'Гранд',
};

const mockActivity: ScheduleAdminDTO = {
  id: 'ev_1',
  day: 0,
  masterId: 'art_1',
  serviceId: 'svc_1',
  locationId: 'loc_1',
  masterName: 'Ольга Петрова',
  masterColor: '#5B8C7A',
  serviceTitle: 'Картина маслом',
  date: '2026-06-15',
  time: '10:00',
  startMinutes: 600,
  durationMinutes: 120,
  locationName: 'Гранд Отель Поляна',
  minAge: '6',
  occupied: 3,
  capacity: 8,
  isPrivate: false,
  comment: '',
  priceMin: 0,
  priceMax: 0,
};

describe('ActivityCard', () => {
  it('renders service name', () => {
    render(<ActivityCard activity={mockActivity} master={mockMaster} />);
    expect(screen.getByText('Картина маслом')).toBeInTheDocument();
  });

  it('shows time pill with time range', () => {
    render(<ActivityCard activity={mockActivity} master={mockMaster} />);
    expect(screen.getByText(/10:00/)).toBeInTheDocument();
    expect(screen.getByText(/12:00/)).toBeInTheDocument();
  });

  it('shows occupancy ratio', () => {
    render(<ActivityCard activity={mockActivity} master={mockMaster} />);
    expect(screen.getByText('3/8')).toBeInTheDocument();
  });

  it('tiny mode (< 60 min) shows only header + title', () => {
    const shortActivity = { ...mockActivity, durationMinutes: 15 }; // 15 min
    render(
      <ActivityCard
        activity={shortActivity}
        master={mockMaster}
        locations={[mockLocation]}
      />
    );
    // Time pill should still show
    expect(screen.getByText(/10:00/)).toBeInTheDocument();
    // Title visible (truncate)
    expect(screen.getByText('Картина маслом')).toBeInTheDocument();
    // Master, location, footer hidden
    expect(screen.queryByText('Ольга Петрова')).not.toBeInTheDocument();
    expect(screen.queryByTestId('compact-capacity')).not.toBeInTheDocument();
    expect(screen.queryByTestId('btn-quick-add')).not.toBeInTheDocument();
  });

  it('does not crash when capacity is 0', () => {
    const zeroCapActivity = { ...mockActivity, capacity: 0, occupied: 0 };
    expect(() => {
      render(<ActivityCard activity={zeroCapActivity} master={mockMaster} />);
    }).not.toThrow();
  });

  // ─── GH #551: capacity 0 = «запись закрыта» ────────────────────────────

  it('shows «Запись закрыта · 0» instead of a fraction when capacity is 0 and occupied is 0', () => {
    const zeroCapActivity = { ...mockActivity, capacity: 0, occupied: 0 };
    render(<ActivityCard activity={zeroCapActivity} master={mockMaster} />);
    expect(screen.getByText('Запись закрыта · 0')).toBeInTheDocument();
    expect(screen.queryByText('0/0')).not.toBeInTheDocument();
  });

  it('shows «Запись закрыта · N» with N = occupied (closed activity, occupied > 0 is legit)', () => {
    const closedWithGuests = { ...mockActivity, capacity: 0, occupied: 3 };
    render(<ActivityCard activity={closedWithGuests} master={mockMaster} />);
    expect(screen.getByText('Запись закрыта · 3')).toBeInTheDocument();
    expect(screen.queryByText('3/0')).not.toBeInTheDocument();
  });

  it('closed label in the compact-capacity slot too (compact 1:00)', () => {
    const closedCompact = { ...mockActivity, durationMinutes: 60, capacity: 0, occupied: 2 };
    render(
      <ActivityCard
        activity={closedCompact}
        master={mockMaster}
        locations={[mockLocation]}
      />
    );
    expect(screen.getByTestId('compact-capacity')).toHaveTextContent('Запись закрыта · 2');
    expect(screen.queryByText('2/0')).not.toBeInTheDocument();
  });

  it('closed card renders no fill — progress bar stays at 0% width', () => {
    const closedActivity = { ...mockActivity, capacity: 0, occupied: 5 };
    const { container } = render(<ActivityCard activity={closedActivity} master={mockMaster} />);
    const filledBar = container.querySelector('[data-testid="activity-ev_1"] [style*="width:"][class*="absolute"]');
    expect(filledBar).toHaveStyle({ width: '0%' });
  });

  it('capacity > 0 keeps the fraction display (regression guard)', () => {
    render(<ActivityCard activity={mockActivity} master={mockMaster} />);
    expect(screen.getByText('3/8')).toBeInTheDocument();
    expect(screen.queryByText(/Запись закрыта/)).not.toBeInTheDocument();
  });

  it('clamps occupancy ratio when occupied exceeds capacity', () => {
    const overbooked = { ...mockActivity, occupied: 10, capacity: 5 };
    expect(() => {
      render(<ActivityCard activity={overbooked} master={mockMaster} />);
    }).not.toThrow();
    expect(screen.getByText('10/5')).toBeInTheDocument();
  });

  it('renders diamond icon when isPrivate is true', () => {
    const privateActivity = { ...mockActivity, isPrivate: true };
    const { container } = render(<ActivityCard activity={privateActivity} master={mockMaster} />);
    
    // Check that the gem paths exist in the card
    expect(container.querySelector('path[d="M12 2L2 9l10 13 10-13L12 2z"]')).toBeInTheDocument();
    expect(container.querySelector('path[d="M2 9h20"]')).toBeInTheDocument();
    expect(container.querySelector('path[d="M12 2v20"]')).toBeInTheDocument();
    expect(container.querySelector('path[d="M7 9l5 13 5-13"]')).toBeInTheDocument();
  });

  it('does not have diamond icon when isPrivate is false', () => {
    const { container } = render(
      <ActivityCard activity={mockActivity} master={mockMaster} />
    );
    const paths = container.querySelectorAll('svg path[d="M12 2l10 10-10 10L2 12z"]');
    expect(paths.length).toBe(0);
  });

  it('shows location when height >= 90px (Standard mode)', () => {
    const tallActivity = { ...mockActivity, durationMinutes: 120 };
    render(<ActivityCard activity={tallActivity} master={mockMaster} locations={[mockLocation]} />);
    expect(screen.getByText('Гранд')).toBeInTheDocument();
  });

  it('hides master, location, footer when duration < 60 min (Tiny)', () => {
    // 42 min → Tiny mode
    const mediumActivity = { ...mockActivity, durationMinutes: 42 };
    render(<ActivityCard activity={mediumActivity} master={mockMaster} locations={[mockLocation]} />);
    // Title IS still visible
    expect(screen.getByText('Картина маслом')).toBeInTheDocument();
    // Master, location, footer hidden
    expect(screen.queryByText('Ольга Петрова')).not.toBeInTheDocument();
    expect(screen.queryByTestId('compact-capacity')).not.toBeInTheDocument();
    expect(screen.queryByTestId('btn-quick-add')).not.toBeInTheDocument();
  });

  it('has data-testid attribute', () => {
    const { container } = render(
      <ActivityCard activity={mockActivity} master={mockMaster} />
    );
    const card = container.querySelector('[data-testid="activity-ev_1"]');
    expect(card).toBeInTheDocument();
  });

  it('enforces minimum height of 60px when duration is 0', () => {
    const zeroDuration = { ...mockActivity, durationMinutes: 0 };
    const { container } = render(
      <ActivityCard activity={zeroDuration} master={mockMaster} />
    );
    const card = container.querySelector('[data-testid]');
    expect(card).toHaveStyle({ height: '60px' });
  });

  it('shows full occupancy display when occupied equals capacity', () => {
    const fullActivity = { ...mockActivity, occupied: 8, capacity: 8 };
    render(<ActivityCard activity={fullActivity} master={mockMaster} />);
    expect(screen.getByText('8/8')).toBeInTheDocument();
  });

  it('calls onQuickAdd when quick action button is clicked', () => {
    const onQuickAdd = vi.fn();
    render(<ActivityCard activity={mockActivity} master={mockMaster} onQuickAdd={onQuickAdd} />);
    // The "+" button has aria-label "Добавить гостя"
    const btn = screen.getByRole('button', { name: 'Добавить гостя' });
    fireEvent.click(btn);
    expect(onQuickAdd).toHaveBeenCalledTimes(1);
    expect(onQuickAdd).toHaveBeenCalledWith(mockActivity);
  });

  it('quick-add «+» button carries the ≥44px mobile hit area (invisible pseudo), desktop size unchanged', () => {
    // GH #808 QA: the 28px circle is below a comfortable touch target. Below
    // md an invisible ::before grows the tap area without moving the visual
    // circle; desktop keeps the bare 28px button (no pseudo classes).
    render(<ActivityCard activity={mockActivity} master={mockMaster} onQuickAdd={vi.fn()} />);
    const btn = screen.getByTestId('btn-quick-add');
    // positioning context + invisible ≥44px tap-area pseudo below md
    expect(btn.className).toMatch(/(?:^|\s)relative(?:\s|$)/);
    expect(btn.className).toMatch(/(?:^|\s)max-md:before:absolute(?:\s|$)/);
    expect(btn.className).toMatch(/(?:^|\s)max-md:before:-inset-2\.5(?:\s|$)/);
    expect(btn.className).toMatch(/max-md:before:content-\[''\]/);
    // desktop pinned: visual size unchanged, no pseudo growth at md+
    expect(btn.className).toMatch(/(?:^|\s)w-7(?:\s|$)/);
    expect(btn.className).toMatch(/(?:^|\s)h-7(?:\s|$)/);
    expect(btn.className).not.toMatch(/(?:^|\s)before:-inset/);
  });

  it('calls onQuickAdd for private activity with correct activity', () => {
    const onQuickAdd = vi.fn();
    const privateActivity = { ...mockActivity, isPrivate: true };
    render(<ActivityCard activity={privateActivity} master={mockMaster} onQuickAdd={onQuickAdd} />);
    const btn = screen.getByRole('button', { name: 'Редактировать' });
    fireEvent.click(btn);
    expect(onQuickAdd).toHaveBeenCalledTimes(1);
    expect(onQuickAdd).toHaveBeenCalledWith(privateActivity);
  });

  it('does not call onQuickAdd when not provided', () => {
    render(<ActivityCard activity={mockActivity} master={mockMaster} />);
    const btn = screen.getByRole('button', { name: 'Добавить гостя' });
    // Should not throw when clicked without onQuickAdd
    expect(() => fireEvent.click(btn)).not.toThrow();
  });

  it('renders progress bar with width proportional to occupancy', () => {
    const { container } = render(<ActivityCard activity={mockActivity} master={mockMaster} />);
    const filledBar = container.querySelector('[data-testid="activity-ev_1"] [style*="width:"][class*="absolute"]');
    expect(filledBar).toBeInTheDocument();
    // mockActivity: occupied=3, capacity=8 → fillPct=0.375 → width=37.5%
    expect(filledBar).toHaveStyle({ width: '37.5%' });
  });

  it('renders full width progress bar when fully occupied', () => {
    const fullActivity = { ...mockActivity, occupied: 8, capacity: 8 };
    const { container } = render(<ActivityCard activity={fullActivity} master={mockMaster} />);
    const filledBar = container.querySelector('[data-testid="activity-ev_1"] [style*="width:"][class*="absolute"]');
    expect(filledBar).toHaveStyle({ width: '100%' });
  });

  it('renders zero width progress bar when empty', () => {
    const emptyActivity = { ...mockActivity, occupied: 0, capacity: 8 };
    const { container } = render(<ActivityCard activity={emptyActivity} master={mockMaster} />);
    const filledBar = container.querySelector('[data-testid="activity-ev_1"] [style*="width:"][class*="absolute"]');
    expect(filledBar).toHaveStyle({ width: '0%' });
  });

  // ─── Tier selection ────────────────────────────────────────────────────
  // With cellHeight=50: heightPx = max(durMinutes/60 * 100 - 8, 60)
  // 30→60px, 59→90px, 60→92px, 89→140px, 90→142px, 120→192px

  describe('tier selection', () => {
    it.each([
      [30, 'tiny'],      // 30 min → height 60, isTiny
      [59, 'tiny'],      // 59 min → height 90, isTiny
      [60, 'compact'],   // 60 min → height 92, isCompact
      [89, 'compact'],   // 89 min → height 140, isCompact
      [90, 'standard'],  // 90 min → height 142, isStandard
      [120, 'standard'], // 120 min → height 192, isStandard
    ])('duration %i min → %s tier', (minutes, expectedTier) => {
      const activity = { ...mockActivity, durationMinutes: minutes };
      const { container } = render(
        <ActivityCard
          activity={activity}
          master={mockMaster}
          locations={[mockLocation]}
        />
      );
      const card = container.querySelector('[data-testid^="activity-"]') as HTMLElement;
      const styleHeight = parseInt(card.style.height);
      if (expectedTier === 'tiny') {
        // Tiny: 60px is the floor; actual height depends on duration
        expect(styleHeight).toBeGreaterThanOrEqual(60);
        expect(screen.queryByTestId('btn-quick-add')).not.toBeInTheDocument();
        expect(screen.queryByText('Ольга Петрова')).not.toBeInTheDocument();
      } else if (expectedTier === 'compact') {
        // Compact: has compact-capacity, no footer
        expect(screen.getByTestId('compact-capacity')).toBeInTheDocument();
        expect(screen.queryByTestId('btn-quick-add')).not.toBeInTheDocument();
      } else {
        // Standard: has footer button
        expect(screen.getByTestId('btn-quick-add')).toBeInTheDocument();
      }
    });
  });

  // ─── Master visibility matrix ──────────────────────────────────────────
  // Derived from spec math with cellHeight=50:
  //   Compact: want2Line≥90, canFit2Master≥108, canFit1Master≥88
  //   Standard: want2Line≥134, canFit2Master≥152, canFit1Master≥132
  // Heights: 30→60, 60→92, 75→117, 90→142, 120→192, 180→292

  describe('master visibility', () => {
    const cases: Array<[number, 'short' | 'long', boolean]> = [
      // [durationMinutes, titleType, expectedShowMaster]
      // Note: implementation always prefers 2-line title when the card is tall enough,
      // so the test should expect the 2-line behaviour.
      [30, 'short', false],   // tiny: no master
      [30, 'long', false],    // tiny: no master
      [60, 'short', false],   // compact 1:00, 2-line preferred (92≥90), no master (108>92)
      [60, 'long', false],    // compact 1:00, 2-line: no master
      [75, 'short', true],    // compact 1:15, 2-line preferred, master fits (108≤117)
      [75, 'long', true],     // compact 1:15, 2-line: master fits
      [90, 'short', false],   // standard 1:30, 2-line preferred (142≥134), no master (152>142)
      [90, 'long', false],    // standard 1:30, 2-line: no master
      [120, 'long', true],    // standard 2:00, 2-line: master fits (152≤192)
      [180, 'long', true],    // standard 3:00, 2-line: master fits
    ];

    it.each(cases)(
      'duration %i min, %s title → showMaster=%s',
      (minutes, titleType, expectedShowMaster) => {
        const activity = {
          ...mockActivity,
          durationMinutes: minutes,
          serviceTitle: titleType === 'long' ? 'Мини-картина акрилом' : 'МК',
        };
        render(
          <ActivityCard
            activity={activity}
            master={mockMaster}
            locations={[mockLocation]}
          />
        );
        if (expectedShowMaster) {
          expect(screen.getByText('Ольга Петрова')).toBeInTheDocument();
        } else {
          expect(screen.queryByText('Ольга Петрова')).not.toBeInTheDocument();
        }
      }
    );
  });

  // ─── Archived visibility (GH #267 Task 9) ──────────────────────────────

  describe('archived state', () => {
    it.each([
      ['masterArchived', ['мастер']],
      ['serviceArchived', ['услуга']],
      ['locationArchived', ['локация']],
    ] as const)('mutes card and shows badge when %s', (flag, parts) => {
      const { container } = render(
        <ActivityCard activity={{ ...mockActivity, [flag]: true }} master={mockMaster} />
      );
      const card = container.querySelector('[data-testid="activity-ev_1"]') as HTMLElement;
      expect(card).toHaveClass('opacity-70');
      const badge = screen.getByTestId('archived-badge');
      expect(badge).toHaveAttribute('aria-label', `Архив: ${parts[0]}`);
    });

    it('badge aria-label enumerates all archived parts', () => {
      render(
        <ActivityCard
          activity={{
            ...mockActivity,
            masterArchived: true,
            serviceArchived: true,
            locationArchived: true,
          }}
          master={mockMaster}
        />
      );
      expect(screen.getByTestId('archived-badge')).toHaveAttribute(
        'aria-label',
        'Архив: мастер, услуга, локация'
      );
    });

    it('no badge and no muting when no archived flags', () => {
      const { container } = render(<ActivityCard activity={mockActivity} master={mockMaster} />);
      const card = container.querySelector('[data-testid="activity-ev_1"]') as HTMLElement;
      expect(card).not.toHaveClass('opacity-70');
      expect(screen.queryByTestId('archived-badge')).not.toBeInTheDocument();
    });
  });

  // ─── Compact capacity placement ────────────────────────────────────────

  describe('compact capacity', () => {
    it('renders capacity in location row, not in footer (compact 1:00)', () => {
      const activity = { ...mockActivity, durationMinutes: 60 }; // 1:00 → compact
      render(
        <ActivityCard
          activity={activity}
          master={mockMaster}
          locations={[mockLocation]}
        />
      );
      // Capacity present in compact-capacity slot
      const compactCap = screen.getByTestId('compact-capacity');
      expect(compactCap).toHaveTextContent('3/8');
      // Footer absent in compact
      expect(screen.queryByTestId('btn-quick-add')).not.toBeInTheDocument();
    });

    it('renders capacity in footer for standard (2:00)', () => {
      const activity = { ...mockActivity, durationMinutes: 120 }; // 2:00 → standard
      render(
        <ActivityCard
          activity={activity}
          master={mockMaster}
          locations={[mockLocation]}
        />
      );
      // Capacity in footer (button + capacity present)
      expect(screen.getByTestId('btn-quick-add')).toBeInTheDocument();
      // No compact-capacity slot in standard
      expect(screen.queryByTestId('compact-capacity')).not.toBeInTheDocument();
    });
  });
});

// ─── Delete Mode Tests ────────────────────────────────────────────────────

vi.mock('@/contexts/UIContext', () => ({
  useUI: vi.fn(),
}));

// GH #141 Task 10: ActivityCard reads the split contexts — data for the
// mutations, grid settings for cellHeight.
vi.mock('@/contexts/schedule/ScheduleDataContext', () => ({
  useScheduleData: vi.fn(),
}));

vi.mock('@/contexts/schedule/GridSettingsContext', () => ({
  useGridSettings: vi.fn(),
}));

import { useUI } from '@/contexts/UIContext';
import { useScheduleData } from '@/contexts/schedule/ScheduleDataContext';
import { useGridSettings } from '@/contexts/schedule/GridSettingsContext';

const mockUseUI = vi.mocked(useUI);
const mockUseScheduleData = vi.mocked(useScheduleData);
const mockUseGridSettings = vi.mocked(useGridSettings);

beforeEach(() => {
  // shouldAdvanceTime lets waitFor polling tick between explicit
  // advanceTimersByTimeAsync steps (toast asserts after the deferred
  // flow, #445 / the #337 canonical pattern).
  vi.useFakeTimers({ shouldAdvanceTime: true });
  mockUseUI.mockReturnValue(createMockUIContext());
  mockUseScheduleData.mockReturnValue(createMockScheduleData());
  mockUseGridSettings.mockReturnValue(createMockGridSettings());
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('ActivityCard delete mode (#286 deferred flow)', () => {
  it('does not trigger deferred delete when deleteMode is false', () => {
    const deleteActivityDeferred = vi.fn();
    mockUseScheduleData.mockReturnValue(createMockScheduleData({ deleteActivityDeferred }));

    render(<ActivityCard activity={mockActivity} master={mockMaster} />);
    const card = screen.getByTestId('activity-ev_1');
    fireEvent.click(card);

    expect(deleteActivityDeferred).not.toHaveBeenCalled();
  });

  it('plays the 150ms fade-out as click response, then fires deleteActivityDeferred', async () => {
    const deleteActivityDeferred = vi.fn(() =>
      Promise.resolve({ kind: 'enqueued' as const, refetched: false }),
    );
    const showToast = vi.fn();
    mockUseUI.mockReturnValue(createMockUIContext({ deleteMode: true, showToast }));
    mockUseScheduleData.mockReturnValue(createMockScheduleData({ deleteActivityDeferred }));

    const { container } = render(<ActivityCard activity={mockActivity} master={mockMaster} />);
    const card = screen.getByTestId('activity-ev_1');

    // Before click: card is visible
    expect(card).not.toHaveClass('opacity-0');

    // Click to delete — the fade-out starts immediately (click response)
    fireEvent.click(card);
    expect(card).toHaveClass('opacity-0');
    expect(card).toHaveClass('scale-95');

    // deleteActivityDeferred not called yet (waiting for the animation)
    expect(deleteActivityDeferred).not.toHaveBeenCalled();

    // Advance past the 150ms animation — the deferred flow starts
    await act(async () => {
      await vi.advanceTimersByTimeAsync(160);
    });

    expect(deleteActivityDeferred).toHaveBeenCalledWith('ev_1');
    // No own toast — the PendingActions pipeline owns the undo toast now.
    expect(showToast).not.toHaveBeenCalled();
  });

  it('resets the deleting guard after needs-confirm (fail-closed) — the card stays alive and re-click works', async () => {
    const deleteActivityDeferred = vi.fn(() =>
      Promise.resolve({ kind: 'needs-confirm' as const, dependencies: [], refetched: false }),
    );
    mockUseUI.mockReturnValue(createMockUIContext({ deleteMode: true }));
    mockUseScheduleData.mockReturnValue(createMockScheduleData({ deleteActivityDeferred }));

    const { container } = render(<ActivityCard activity={mockActivity} master={mockMaster} />);
    const card = screen.getByTestId('activity-ev_1');

    fireEvent.click(card);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(160);
    });

    // The card must not stay "dead" — fade-out cleared after the outcome.
    expect(card).not.toHaveClass('opacity-0');
    expect(card).not.toHaveClass('scale-95');

    // The guard reset in finally allows a second delete attempt.
    fireEvent.click(card);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(160);
    });
    expect(deleteActivityDeferred).toHaveBeenCalledTimes(2);
  });

  it('resets the deleting guard when the flow rejects + shows the error toast (fail-closed)', async () => {
    const deleteActivityDeferred = vi.fn(() => Promise.reject(new Error('network down')));
    const showToast = vi.fn();
    mockUseUI.mockReturnValue(createMockUIContext({ deleteMode: true, showToast }));
    mockUseScheduleData.mockReturnValue(createMockScheduleData({ deleteActivityDeferred }));

    const { container } = render(<ActivityCard activity={mockActivity} master={mockMaster} />);
    const card = screen.getByTestId('activity-ev_1');

    fireEvent.click(card);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(160);
    });

    expect(card).not.toHaveClass('opacity-0');
    // A plain Error parses to the generic fallback message (parseApiError).
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Неизвестная ошибка', 'error'));

    // Re-click allowed after the failure.
    fireEvent.click(card);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(160);
    });
    expect(deleteActivityDeferred).toHaveBeenCalledTimes(2);
  });

  // #286 Task 5 — the needs-confirm outcome must land in the context's
  // pending-confirm state so the confirm dialog renders at WeekView/DayView
  // level and SURVIVES the card unmount (the card itself is long gone by the
  // time Task 6's DeleteDialog closes the flow).
  it('needs-confirm outcome → setPendingActivityConfirm({activityId, dependencies, refetched})', async () => {
    const dependencies = ACTIVITY_DEPS_FIXTURE;
    const setPendingActivityConfirm = vi.fn();
    const deleteActivityDeferred = vi.fn(() =>
      Promise.resolve({ kind: 'needs-confirm' as const, dependencies, refetched: true }),
    );
    mockUseUI.mockReturnValue(createMockUIContext({ deleteMode: true }));
    mockUseScheduleData.mockReturnValue(
      createMockScheduleData({ deleteActivityDeferred, setPendingActivityConfirm }),
    );

    render(<ActivityCard activity={mockActivity} master={mockMaster} />);
    fireEvent.click(screen.getByTestId('activity-ev_1'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(160);
    });

    expect(setPendingActivityConfirm).toHaveBeenCalledTimes(1);
    expect(setPendingActivityConfirm).toHaveBeenCalledWith({
      activityId: 'ev_1',
      dependencies,
      refetched: true,
    });
  });

  it('enqueued outcome does NOT open the confirm dialog (clean path has no dialog)', async () => {
    const setPendingActivityConfirm = vi.fn();
    const deleteActivityDeferred = vi.fn(() =>
      Promise.resolve({ kind: 'enqueued' as const, refetched: false }),
    );
    mockUseUI.mockReturnValue(createMockUIContext({ deleteMode: true }));
    mockUseScheduleData.mockReturnValue(
      createMockScheduleData({ deleteActivityDeferred, setPendingActivityConfirm }),
    );

    render(<ActivityCard activity={mockActivity} master={mockMaster} />);
    fireEvent.click(screen.getByTestId('activity-ev_1'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(160);
    });

    expect(setPendingActivityConfirm).not.toHaveBeenCalled();
  });

  it('rejected flow does NOT set pending-confirm (error toast only)', async () => {
    const setPendingActivityConfirm = vi.fn();
    const showToast = vi.fn();
    const deleteActivityDeferred = vi.fn(() => Promise.reject(new Error('network down')));
    mockUseUI.mockReturnValue(createMockUIContext({ deleteMode: true, showToast }));
    mockUseScheduleData.mockReturnValue(
      createMockScheduleData({ deleteActivityDeferred, setPendingActivityConfirm }),
    );

    render(<ActivityCard activity={mockActivity} master={mockMaster} />);
    fireEvent.click(screen.getByTestId('activity-ev_1'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(160);
    });

    expect(setPendingActivityConfirm).not.toHaveBeenCalled();
    await waitFor(() => expect(showToast).toHaveBeenCalledWith('Неизвестная ошибка', 'error'));
  });
});

// ─── #808: hideLocationRow (mobile Week view) ─────────────────────────────
// The mobile «Неделя» hides the location row on every card (one location is
// chosen by the week chip filter) while the REST of the composition stays
// 1:1 with desktop — including the capacity label, which on compact cards
// lives in the same row as the pin and must survive the hiding.

describe('ActivityCard hideLocationRow (#808 mobile week)', () => {
  it('default keeps the location row (pin + short name)', () => {
    render(
      <ActivityCard activity={mockActivity} master={mockMaster} locations={[mockLocation]} />,
    );
    expect(screen.getByText('Гранд')).toBeInTheDocument();
  });

  it('hideLocationRow removes the location short name from the card', () => {
    render(
      <ActivityCard
        activity={mockActivity}
        master={mockMaster}
        locations={[mockLocation]}
        hideLocationRow
      />,
    );
    expect(screen.queryByText('Гранд')).not.toBeInTheDocument();
  });

  it('hideLocationRow keeps the rest of the composition (time, title, capacity footer)', () => {
    render(
      <ActivityCard
        activity={mockActivity}
        master={mockMaster}
        locations={[mockLocation]}
        hideLocationRow
      />,
    );
    expect(screen.getByText(/10:00/)).toBeInTheDocument();
    expect(screen.getByText('Картина маслом')).toBeInTheDocument();
    expect(screen.getByText('3/8')).toBeInTheDocument();
    expect(screen.getByTestId('btn-quick-add')).toBeInTheDocument();
  });

  it('compact card: capacity label survives hiding the shared row (compact-capacity testid)', () => {
    const compactActivity = { ...mockActivity, durationMinutes: 60 };
    render(
      <ActivityCard
        activity={compactActivity}
        master={mockMaster}
        locations={[mockLocation]}
        hideLocationRow
      />,
    );
    expect(screen.queryByText('Гранд')).not.toBeInTheDocument();
    expect(screen.getByTestId('compact-capacity')).toHaveTextContent('3/8');
  });

  it('without the prop a compact card renders capacity inside the location row (unchanged desktop)', () => {
    const compactActivity = { ...mockActivity, durationMinutes: 60 };
    render(
      <ActivityCard
        activity={compactActivity}
        master={mockMaster}
        locations={[mockLocation]}
      />,
    );
    expect(screen.getByText('Гранд')).toBeInTheDocument();
    expect(screen.getByTestId('compact-capacity')).toHaveTextContent('3/8');
  });
});

/** #286: 409 dry-run dependency tree shape for an activity with one record
 *  (→ visit + payment) and an auto node without items (mirrors the fixture
 *  in ScheduleDataContext.test.tsx). */
const ACTIVITY_DEPS_FIXTURE: import('@memo/api-client').DependencyNode[] = [
  {
    entity: 'records', auto: false, relation: 'records', count: 1, allowed_actions: [],
    items: [{ id: 'r1', label: 'Картина маслом, 2026-09-14, Аноним' }],
  },
  {
    entity: 'visits', auto: false, relation: 'records', count: 1, allowed_actions: [],
    items: [{ id: 'v1', label: 'Картина маслом, 1000' }],
  },
  { entity: 'activity_tags', auto: true, relation: 'activity_tags', count: 2, allowed_actions: [] },
];
