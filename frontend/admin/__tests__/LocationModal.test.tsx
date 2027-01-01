import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import React from 'react';
import { LocationModal } from '../app/(main)/locations/components/LocationModal';
import { createMockLocationResponse } from './helpers/mockData';

/**
 * GH #601 Task 4 — «Видно клиентам» boolean field in the locations modal.
 *
 * Spec §2.6: the declarative `locationFields` config gains a `boolean`
 * type rendered as a `role="switch"` button (`data-testid="toggle-is-public"`,
 * donor: ActivityForm `toggle-private`). Direct binding — checked = is_public,
 * NO inversion. Available in BOTH create and edit. The boolean must survive
 * the modal mechanics as a boolean: create initializes it to `true` (not the
 * non-number empty string), and the submit payload carries it as a boolean
 * (a string would 422 the strict PUT schema).
 */

vi.mock('@/hooks/useActiveCashboxes', () => ({
  useActiveCashboxes: () => ({ data: [{ id: 'reception', name: 'Ресепшен' }] }),
}));

const PROPS = {
  onSubmit: vi.fn().mockResolvedValue(undefined),
  onClose: vi.fn(),
};

function renderModal(location: Record<string, unknown> | null, title: string) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <LocationModal location={location} onSubmit={PROPS.onSubmit} onClose={PROPS.onClose} title={title} />
    </QueryClientProvider>,
  );
}

function switchEl(): HTMLElement {
  return screen.getByRole('switch');
}

/** Fill the required fields so validation lets «Сохранить» reach onSubmit.
 *  Placeholder/role-scoped: label text carries the required `*` marker, so
 *  getByLabelText('Название') misses (and substring matching would hit
 *  «Короткое название»). GH #708: the link key rides along — visibility is
 *  ON by default, and an empty short_title now blocks the submit. */
function fillRequired(title: string) {
  fireEvent.change(screen.getByPlaceholderText('Студия на Тверской'), { target: { value: title } });
  fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '6' } });
  fireEvent.change(screen.getByPlaceholderText('Например: grand'), { target: { value: 'grand' } });
}

/** Fill everything EXCEPT the link key (GH #708 tests control it explicitly). */
function fillRequiredWithoutKey(title: string) {
  fireEvent.change(screen.getByPlaceholderText('Студия на Тверской'), { target: { value: title } });
  fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '6' } });
}

afterEach(() => {
  vi.clearAllMocks();
});

describe('LocationModal — «Видно клиентам» switch (GH #601)', () => {
  it('create: renders the switch labelled «Видно клиентам», ON by default', () => {
    renderModal(null, 'Новая локация');
    const toggle = switchEl();
    expect(toggle).toHaveAttribute('data-testid', 'toggle-is-public');
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText('Видно клиентам')).toBeInTheDocument();
  });

  it('create: default submit payload carries is_public=true as a boolean', async () => {
    renderModal(null, 'Новая локация');
    fillRequired('Созданная');
    fireEvent.click(screen.getByText('Сохранить'));
    await waitFor(() => expect(PROPS.onSubmit).toHaveBeenCalled());
    const payload = PROPS.onSubmit.mock.calls[0][0] as Record<string, unknown>;
    expect(payload.is_public).toBe(true);
    expect(typeof payload.is_public).toBe('boolean');
  });

  it('create: toggling off submits is_public=false as a boolean', async () => {
    renderModal(null, 'Новая локация');
    fillRequired('Скрытая при создании');
    fireEvent.click(switchEl());
    expect(switchEl()).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(screen.getByText('Сохранить'));
    await waitFor(() => expect(PROPS.onSubmit).toHaveBeenCalled());
    const payload = PROPS.onSubmit.mock.calls[0][0] as Record<string, unknown>;
    expect(payload.is_public).toBe(false);
    expect(typeof payload.is_public).toBe('boolean');
  });

  it('edit: reflects is_public=false from the location and submits false', async () => {
    renderModal(
      createMockLocationResponse({ title: 'Скрытая', is_public: false }),
      'Редактирование локации',
    );
    expect(switchEl()).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(screen.getByText('Сохранить'));
    await waitFor(() => expect(PROPS.onSubmit).toHaveBeenCalled());
    const payload = PROPS.onSubmit.mock.calls[0][0] as Record<string, unknown>;
    expect(payload.is_public).toBe(false);
    expect(typeof payload.is_public).toBe('boolean');
  });

  it('edit: toggling a visible location off submits is_public=false', async () => {
    renderModal(
      createMockLocationResponse({ title: 'Видимая', is_public: true }),
      'Редактирование локации',
    );
    expect(switchEl()).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(switchEl());
    expect(switchEl()).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(screen.getByText('Сохранить'));
    await waitFor(() => expect(PROPS.onSubmit).toHaveBeenCalled());
    const payload = PROPS.onSubmit.mock.calls[0][0] as Record<string, unknown>;
    expect(payload.is_public).toBe(false);
  });
});

describe('LocationModal — short_title link key (GH #708)', () => {
  it('format: Cyrillic key shows the charset message and blocks submit', () => {
    renderModal(null, 'Новая локация');
    fillRequiredWithoutKey('Гранд Отель');
    fireEvent.change(screen.getByPlaceholderText('Например: grand'), {
      target: { value: 'Гранд' },
    });
    fireEvent.click(screen.getByText('Сохранить'));
    expect(
      screen.getByText('Только латинские буквы, цифры и дефис'),
    ).toBeInTheDocument();
    expect(PROPS.onSubmit).not.toHaveBeenCalled();
  });

  it('format: 51 latin chars show the charset message and block submit', () => {
    renderModal(null, 'Новая локация');
    fillRequiredWithoutKey('Длинный ключ');
    fireEvent.change(screen.getByPlaceholderText('Например: grand'), {
      target: { value: 'a'.repeat(51) },
    });
    fireEvent.click(screen.getByText('Сохранить'));
    expect(
      screen.getByText('Только латинские буквы, цифры и дефис'),
    ).toBeInTheDocument();
    expect(PROPS.onSubmit).not.toHaveBeenCalled();
  });

  it('required: visibility on + empty key shows the link-key message and blocks submit', () => {
    renderModal(null, 'Новая локация');
    fillRequiredWithoutKey('Видимая студия');
    fireEvent.click(screen.getByText('Сохранить'));
    expect(
      screen.getByText(
        'Заполните короткое название — по нему студия находится в ссылках на сайт',
      ),
    ).toBeInTheDocument();
    expect(PROPS.onSubmit).not.toHaveBeenCalled();
  });

  it('visibility off + empty key: submit reaches onSubmit', async () => {
    renderModal(null, 'Новая локация');
    fillRequiredWithoutKey('Скрытая студия');
    fireEvent.click(switchEl());
    expect(switchEl()).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(screen.getByText('Сохранить'));
    await waitFor(() => expect(PROPS.onSubmit).toHaveBeenCalled());
  });

  it('art point type is selectable and rides the create payload', async () => {
    renderModal(null, 'Новая локация');
    fillRequired('Арт-поинт');
    fireEvent.change(screen.getByLabelText('Тип'), { target: { value: 'art_point' } });
    fireEvent.click(screen.getByText('Сохранить'));
    await waitFor(() => expect(PROPS.onSubmit).toHaveBeenCalled());
    expect(PROPS.onSubmit.mock.calls[0][0].kind).toBe('art_point');
  });
});

it('saves the cashboxes selected for quick recording', async () => {
  renderModal(null, 'Новая локация');
  fillRequired('Арт-поинт');
  fireEvent.click(screen.getByRole('checkbox', { name: 'Ресепшен' }));
  fireEvent.click(screen.getByText('Сохранить'));
  await waitFor(() => expect(PROPS.onSubmit).toHaveBeenCalledWith(
    expect.objectContaining({ quick_record_cashbox_ids: ['reception'] }),
  ));
});


it('saves schedule placement through the location submit button', async () => {
  renderModal(createMockLocationResponse({
    print_template_image_id: 'template-image',
    print_template_layout: {
      day_x: 25, time_x: 34, title_x: 43, start_y: 40, right: 92, font_size: 12, line_height: 16,
    },
  }), 'Редактирование локации');

  fillRequired('Альпика');
  const dialog = screen.getByText('Готово').closest('dialog')!;
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  fireEvent.click(screen.getByRole('button', { name: 'Открыть редактор на весь экран' }));
  expect(dialog).toHaveAttribute('open');
  fireEvent.keyDown(within(dialog).getByRole('button', { name: 'Переместить область' }), { key: 'ArrowRight' });
  fireEvent.change(within(dialog).getByRole('slider', { name: /Шрифт, пт/ }), { target: { value: '18' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Готово' }));
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));

  await waitFor(() => expect(PROPS.onSubmit).toHaveBeenCalledWith(expect.objectContaining({
    print_template: expect.objectContaining({
      image_id: 'template-image',
      layout: expect.objectContaining({ day_x: 25.5, font_size: 18, line_height: 18 }),
    }),
  })));
});
