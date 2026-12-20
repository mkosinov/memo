import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import React from 'react';
import { OfflineBanner } from '../OfflineBanner';

/**
 * GH #809 — the OfflineBanner states (plan Task 7): the cache is SERVED
 * only on a network failure — the banner renders offline + fresh data and
 * never online; a >24 h cache renders nothing (the screen's empty state
 * owns the display).
 */

vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>();
  return {
    ...actual,
    onlineManager: {
      ...actual.onlineManager,
      isOnline: vi.fn(() => true),
      subscribe: vi.fn(() => () => {}),
    },
  };
});
import { onlineManager } from '@tanstack/react-query';

const mockIsOnline = vi.mocked(onlineManager.isOnline);

const FRESH_UPDATED_AT = Date.now() - 60 * 60 * 1000; // 1 h ago
const STALE_UPDATED_AT = Date.now() - 25 * 60 * 60 * 1000; // > 24 h

beforeEach(() => {
  mockIsOnline.mockReturnValue(true);
});

describe('OfflineBanner (GH #809)', () => {
  it('renders nothing ONLINE (the cache never poses as live data)', () => {
    mockIsOnline.mockReturnValue(true);
    const { container } = render(<OfflineBanner lastUpdatedAt={FRESH_UPDATED_AT} />);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByTestId('offline-banner')).not.toBeInTheDocument();
  });

  it('renders offline + fresh data: the offline marker and the freshness mark', () => {
    mockIsOnline.mockReturnValue(false);
    render(<OfflineBanner lastUpdatedAt={FRESH_UPDATED_AT} />);
    expect(screen.getByTestId('offline-banner')).toBeInTheDocument();
    expect(screen.getByTestId('offline-banner-state')).toHaveTextContent('Нет сети');
    expect(screen.getByTestId('offline-banner-updated')).toHaveTextContent('Данные от');
    // Дата И время (не только часы) — spec.
    expect(screen.getByTestId('offline-banner-updated').textContent).toMatch(
      new RegExp(String(new Date(FRESH_UPDATED_AT).getFullYear())),
    );
  });

  it('renders nothing offline without data (nothing cached — empty state owns the screen)', () => {
    mockIsOnline.mockReturnValue(false);
    const { container } = render(<OfflineBanner lastUpdatedAt={undefined} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing offline for a cache older than 24 h (несвежий кэш не показывается)', () => {
    mockIsOnline.mockReturnValue(false);
    const { container } = render(<OfflineBanner lastUpdatedAt={STALE_UPDATED_AT} />);
    expect(container).toBeEmptyDOMElement();
  });
});
