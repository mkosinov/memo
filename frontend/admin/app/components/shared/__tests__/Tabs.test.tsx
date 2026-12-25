import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Tabs } from '../Tabs';

type Id = 'a' | 'b' | 'c';
const TABS = [
  { id: 'a' as const, label: 'Раз' },
  { id: 'b' as const, label: 'Два' },
  { id: 'c' as const, label: 'Три' },
];

function setup(active: Id = 'a') {
  const onChange = vi.fn();
  render(
    <Tabs<Id>
      tabs={TABS}
      active={active}
      onChange={onChange}
      ariaLabel="Разделы"
      idPrefix="demo"
    />,
  );
  return { onChange };
}

describe('Tabs (shared, #845)', () => {
  it('renders a tablist with ARIA wiring and the active tab selected', () => {
    setup('b');
    expect(screen.getByRole('tablist', { name: 'Разделы' })).toBeInTheDocument();
    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(3);
    expect(tabs[1]).toHaveAttribute('aria-selected', 'true');
    expect(tabs[1]).toHaveAttribute('tabindex', '0');
    expect(tabs[0]).toHaveAttribute('tabindex', '-1');
    expect(tabs[1]).toHaveAttribute('id', 'demo-tab-b');
    expect(tabs[1]).toHaveAttribute('aria-controls', 'demo-panel-b');
  });

  it('selects a tab on click', () => {
    const { onChange } = setup('a');
    fireEvent.click(screen.getByRole('tab', { name: 'Три' }));
    expect(onChange).toHaveBeenCalledWith('c');
  });

  it('ArrowRight and ArrowLeft wrap around and move focus', () => {
    setup('a');
    const first = screen.getByRole('tab', { name: 'Раз' });
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowLeft' });
    expect(screen.getByRole('tab', { name: 'Три' })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Три' }), { key: 'ArrowRight' });
    expect(first).toHaveFocus();
  });

  it('Home and End jump to the first and last tab', () => {
    setup('a');
    const first = screen.getByRole('tab', { name: 'Раз' });
    fireEvent.keyDown(first, { key: 'End' });
    expect(screen.getByRole('tab', { name: 'Три' })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Три' }), { key: 'Home' });
    expect(first).toHaveFocus();
  });

  it('Enter and Space select the focused tab', () => {
    const { onChange } = setup('a');
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Два' }), { key: 'Enter' });
    expect(onChange).toHaveBeenLastCalledWith('b');
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Два' }), { key: ' ' });
    expect(onChange).toHaveBeenLastCalledWith('b');
  });
});
