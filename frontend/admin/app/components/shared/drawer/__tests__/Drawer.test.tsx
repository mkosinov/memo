import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { useState } from 'react';
import { Drawer } from '@/app/components/shared/drawer/Drawer';

/** Harness: a trigger button + a Drawer toggled by local state. */
function DrawerHarness(props: { onClose?: () => void; children?: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button type="button" data-testid="trigger" onClick={() => setOpen(true)}>
        Меню
      </button>
      <Drawer
        open={open}
        onClose={props.onClose ?? (() => setOpen(false))}
        ariaLabel="Меню"
      >
        {props.children ?? (
          <nav>
            {/* preventDefault: jsdom cannot navigate documents — silence its notice (the Drawer must NOT preventDefault itself). */}
            <a href="/schedule" data-testid="item-schedule" onClick={(e) => e.preventDefault()}>Расписание</a>
            <a href="/records" data-testid="item-records" onClick={(e) => e.preventDefault()}>Записи</a>
          </nav>
        )}
      </Drawer>
    </div>
  );
}

describe('Drawer', () => {
  it('renders nothing when closed', () => {
    render(<Drawer open={false} onClose={() => {}}>x</Drawer>);
    expect(screen.queryByTestId('mobile-drawer')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mobile-drawer-backdrop')).not.toBeInTheDocument();
  });

  it('renders overlay with backdrop and dialog attributes when open', () => {
    render(<Drawer open onClose={() => {}}>x</Drawer>);
    const panel = screen.getByTestId('mobile-drawer');
    expect(panel).toBeInTheDocument();
    expect(panel).toHaveAttribute('role', 'dialog');
    expect(panel).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByTestId('mobile-drawer-backdrop')).toBeInTheDocument();
  });

  it('portals the overlay to document.body with the modal-tier z-index', () => {
    // GH #808 QA: the drawer must overlay every page-level sticky/fixed bar
    // (e.g. the /schedule filter bar). A z-tier only wins from the ROOT
    // stacking context — the overlay is a direct child of body, escaped from
    // any ancestor (the mobile header's --z-topbar context would trap it).
    render(<Drawer open onClose={() => {}}>x</Drawer>);
    const overlay = screen.getByTestId('mobile-drawer-backdrop').parentElement as HTMLElement;
    expect(overlay.parentElement).toBe(document.body);
    // Modal tier from the project z-scale (--z-modal: 150) — the same tier
    // DeleteDialog / ArchiveStaffDialog overlays use.
    expect(overlay.className).toContain('z-[var(--z-modal)]');
  });

  it('exposes the accessible name via aria-label', () => {
    render(<Drawer open onClose={() => {}} ariaLabel="Навигация">x</Drawer>);
    expect(screen.getByTestId('mobile-drawer')).toHaveAttribute('aria-label', 'Навигация');
  });

  it('closes on Escape key', () => {
    const onClose = vi.fn();
    render(<Drawer open onClose={onClose}>x</Drawer>);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes on backdrop click', () => {
    const onClose = vi.fn();
    render(<Drawer open onClose={onClose}>x</Drawer>);
    fireEvent.click(screen.getByTestId('mobile-drawer-backdrop'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes when a nav item inside the panel is clicked', () => {
    const onClose = vi.fn();
    render(
      <Drawer open onClose={onClose}>
        <nav><a href="/schedule" onClick={(e) => e.preventDefault()}>Расписание</a></nav>
      </Drawer>,
    );
    fireEvent.click(screen.getByText('Расписание'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not close on click on non-interactive panel content', () => {
    const onClose = vi.fn();
    render(
      <Drawer open onClose={onClose}>
        <p>Заголовок секции</p>
      </Drawer>,
    );
    fireEvent.click(screen.getByText('Заголовок секции'));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('locks background scroll while open and restores it on close', () => {
    document.body.style.overflow = 'scroll';
    const harness = render(<DrawerHarness />);
    fireEvent.click(screen.getByTestId('trigger'));
    expect(document.body.style.overflow).toBe('hidden');

    fireEvent.keyDown(document, { key: 'Escape' }); // close via handler
    expect(document.body.style.overflow).toBe('scroll');
    harness.unmount();
    document.body.style.overflow = '';
  });

  it('moves focus into the panel on open (first focusable element)', () => {
    render(<DrawerHarness />);
    fireEvent.click(screen.getByTestId('trigger'));
    expect(document.activeElement).toBe(screen.getByTestId('item-schedule'));
  });

  it('traps Tab: from the last element it wraps to the first', () => {
    render(<DrawerHarness />);
    fireEvent.click(screen.getByTestId('trigger'));
    screen.getByTestId('item-records').focus();
    fireEvent.keyDown(screen.getByTestId('mobile-drawer'), { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByTestId('item-schedule'));
  });

  it('traps Shift+Tab: from the first element it wraps to the last', () => {
    render(<DrawerHarness />);
    fireEvent.click(screen.getByTestId('trigger'));
    fireEvent.keyDown(screen.getByTestId('mobile-drawer'), { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(screen.getByTestId('item-records'));
  });

  it('returns focus to the previously focused element on close', () => {
    render(<DrawerHarness />);
    const trigger = screen.getByTestId('trigger');
    trigger.focus();
    fireEvent.click(trigger); // open
    expect(document.activeElement).not.toBe(trigger);

    fireEvent.keyDown(document, { key: 'Escape' }); // close
    expect(document.activeElement).toBe(trigger);
  });
});
