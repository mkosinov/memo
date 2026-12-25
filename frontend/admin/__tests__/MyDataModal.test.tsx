/**
 * MyDataModal — #845 §4 (reshaped from GH #262 T7). Three tabs on the shared
 * Tabs: «Основное», «Личное», «Паспорт». Read-only account data and the card
 * identity follow the rules in the component header; PUT carries only changed
 * editable keys.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const mockGetMyStaffProfile = vi.fn();
const mockUpdateMyStaffProfile = vi.fn();
const mockUploadAvatar = vi.fn();
const mockRefresh = vi.fn().mockResolvedValue(undefined);
const mockShowToast = vi.fn();

vi.mock('@memo/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memo/api-client')>();
  return {
    ...actual,
    getMyStaffProfile: (...args: unknown[]) => mockGetMyStaffProfile(...args),
    updateMyStaffProfile: (...args: unknown[]) => mockUpdateMyStaffProfile(...args),
    uploadAvatar: (...args: unknown[]) => mockUploadAvatar(...args),
  };
});

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ refresh: mockRefresh, branch: 'master' as const }),
}));

vi.mock('@/contexts/UIContext', () => ({
  useUI: () => ({ showToast: mockShowToast }),
}));

import { MyDataModal } from '@/app/components/modal/MyDataModal';
import type { MyStaffProfile } from '@memo/api-client';
import {
  mockMyStaffProfileMaster,
  mockMyStaffProfileNoCard,
  createMockMyStaffProfile,
} from './helpers/mockData';

const PASSPORT_PHOTO_PLACEHOLDER = 'Фото первой страницы паспорта — появится позже';

function renderModal(profile: MyStaffProfile | 'error' = mockMyStaffProfileMaster) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  if (profile === 'error') {
    mockGetMyStaffProfile.mockRejectedValue(new Error('server down'));
  } else {
    mockGetMyStaffProfile.mockResolvedValue(profile);
  }
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={queryClient}>
      <MyDataModal onClose={onClose} />
    </QueryClientProvider>,
  );
  return { onClose };
}

/** Wait until GET /my resolved and the tabs rendered. */
async function waitForForm() {
  await screen.findByTestId('mydata-tabs');
}

function tab(name: 'Основное' | 'Личное' | 'Паспорт') {
  return screen.getByRole('tab', { name });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUpdateMyStaffProfile.mockResolvedValue(mockMyStaffProfileMaster);
  mockUploadAvatar.mockResolvedValue({ avatar_url: '/api/v1/files/avatar/n.png' });
});
afterEach(() => vi.restoreAllMocks());

describe('MyDataModal — tabs', () => {
  it('shows three tabs with «Основное» selected and the other panels hidden', async () => {
    renderModal();
    await waitForForm();
    expect(screen.getAllByRole('tab')).toHaveLength(3);
    expect(tab('Основное')).toHaveAttribute('aria-selected', 'true');
    expect(tab('Основное')).toHaveAttribute('data-testid', 'mydata-tab-main');
    expect(tab('Личное')).toHaveAttribute('data-testid', 'mydata-tab-personal');
    expect(tab('Паспорт')).toHaveAttribute('data-testid', 'mydata-tab-passport');
    expect(document.getElementById('mydata-panel-personal')).toHaveAttribute('hidden');
    expect(document.getElementById('mydata-panel-passport')).toHaveAttribute('hidden');
  });

  it('keeps typed values when switching between tabs', async () => {
    renderModal();
    await waitForForm();
    fireEvent.click(tab('Личное'));
    const patronymic = screen.getByTestId('mydata-patronymic');
    fireEvent.change(patronymic, { target: { value: 'Петровна' } });
    fireEvent.click(tab('Основное'));
    fireEvent.click(tab('Личное'));
    expect(screen.getByTestId('mydata-patronymic')).toHaveValue('Петровна');
  });

  it('renders the passport placeholder row on «Паспорт»', async () => {
    renderModal();
    await waitForForm();
    const row = screen.getByTestId('mydata-passport-photo-placeholder');
    expect(row).toHaveTextContent(PASSPORT_PHOTO_PLACEHOLDER);
    expect(row).toHaveAttribute('aria-disabled', 'true');
  });
});

describe('MyDataModal — read-only account and card data', () => {
  it('shows role, phone, email, positions and the master block read-only', async () => {
    renderModal();
    await waitForForm();
    expect(screen.getByTestId('mydata-role')).toBeDisabled();
    expect(screen.getByTestId('mydata-phone')).toBeDisabled();
    expect(screen.getByTestId('mydata-phone')).toHaveValue('+79990000001');
    expect(screen.getByTestId('mydata-email')).toHaveValue('—');
    expect(screen.getByTestId('mydata-positions')).toHaveValue('Мастер, Администратор');
    expect(screen.getByTestId('mydata-specialties')).toHaveValue('живопись, графика');
    expect(screen.getByTestId('mydata-color')).toHaveValue('#004D56');
  });

  it('renders «—» for an empty positions list and no element when positions is null', async () => {
    renderModal(createMockMyStaffProfile({ positions: [] }));
    await waitForForm();
    expect(screen.getByTestId('mydata-positions')).toHaveValue('—');
  });

  it('renders no positions element when the user has no card (positions null)', async () => {
    renderModal(mockMyStaffProfileNoCard);
    await waitForForm();
    expect(screen.queryByTestId('mydata-positions')).toBeNull();
    expect(screen.queryByTestId('mydata-master-block')).toBeNull();
  });

  it('renders no master block when the master section is null', async () => {
    renderModal(createMockMyStaffProfile({ master_section: null, has_master: false, specialties: null }));
    await waitForForm();
    expect(screen.queryByTestId('mydata-master-block')).toBeNull();
    expect(screen.queryByTestId('mydata-specialties')).toBeNull();
  });
});

describe('MyDataModal — card identity without an active card', () => {
  it('shows the archived card name read-only and no portrait buttons (has_staff=false)', async () => {
    renderModal(createMockMyStaffProfile({ has_staff: false, first_name: 'Ольга', last_name: 'Середа' }));
    await waitForForm();
    expect(screen.getByTestId('mydata-first_name')).toHaveValue('Ольга');
    expect(screen.getByTestId('mydata-first_name')).toBeDisabled();
    expect(screen.getByTestId('mydata-last_name')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Загрузить фото' })).toBeNull();
    expect(screen.queryByTestId('mydata-portrait-delete')).toBeNull();
  });

  it('hides the name fields and the portrait block when the user has no card (S6)', async () => {
    renderModal(mockMyStaffProfileNoCard);
    await waitForForm();
    expect(screen.queryByTestId('mydata-first_name')).toBeNull();
    expect(screen.queryByTestId('mydata-last_name')).toBeNull();
    expect(screen.queryByTestId('mydata-portrait-block')).toBeNull();
    // Role and the private half stay.
    expect(screen.getByTestId('mydata-role')).toBeInTheDocument();
    expect(screen.getByTestId('mydata-patronymic')).toBeInTheDocument();
  });

  it('sends only the private keys on save when the card is not active', async () => {
    renderModal(createMockMyStaffProfile({ has_staff: false, first_name: 'Ольга', last_name: 'Середа' }));
    await waitForForm();
    fireEvent.click(tab('Личное'));
    fireEvent.change(screen.getByTestId('mydata-residence_address'), { target: { value: 'ул. Новая, 1' } });
    fireEvent.click(screen.getByTestId('mydata-submit'));
    await waitFor(() => expect(mockUpdateMyStaffProfile).toHaveBeenCalledTimes(1));
    expect(mockUpdateMyStaffProfile.mock.calls[0][1]).toEqual({ residence_address: 'ул. Новая, 1' });
  });
});

describe('MyDataModal — validation', () => {
  it('opens «Основное», focuses the first invalid name, and clears the error on edit', async () => {
    renderModal();
    await waitForForm();
    fireEvent.click(tab('Личное'));
    fireEvent.click(tab('Основное'));
    fireEvent.change(screen.getByTestId('mydata-first_name'), { target: { value: '   ' } });
    fireEvent.click(screen.getByTestId('mydata-submit'));
    expect(tab('Основное')).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => expect(screen.getByTestId('mydata-first_name')).toHaveFocus());
    expect(screen.getByTestId('mydata-first_name-error')).toHaveTextContent('Обязательное поле');
    expect(mockUpdateMyStaffProfile).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('mydata-first_name'), { target: { value: 'Анна' } });
    expect(screen.queryByTestId('mydata-first_name-error')).toBeNull();
  });

  it('keeps the validation error across a tab switch', async () => {
    renderModal();
    await waitForForm();
    fireEvent.change(screen.getByTestId('mydata-last_name'), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('mydata-submit'));
    fireEvent.click(tab('Паспорт'));
    fireEvent.click(tab('Основное'));
    expect(screen.getByTestId('mydata-last_name-error')).toHaveTextContent('Обязательное поле');
  });
});

describe('MyDataModal — save', () => {
  it('sends only the changed editable keys', async () => {
    renderModal();
    await waitForForm();
    fireEvent.click(tab('Личное'));
    fireEvent.change(screen.getByTestId('mydata-patronymic'), { target: { value: 'Иванова' } });
    fireEvent.click(screen.getByTestId('mydata-submit'));
    await waitFor(() => expect(mockUpdateMyStaffProfile).toHaveBeenCalledTimes(1));
    expect(mockUpdateMyStaffProfile.mock.calls[0][1]).toEqual({ patronymic: 'Иванова' });
    expect(mockRefresh).toHaveBeenCalled();
  });

  it('asks for confirmation on Escape with unsaved changes and stays open when declined', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { onClose } = renderModal();
    await waitForForm();
    fireEvent.click(tab('Личное'));
    fireEvent.change(screen.getByTestId('mydata-patronymic'), { target: { value: 'X' } });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(confirmSpy).toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('MyDataModal — error state', () => {
  it('shows a dismissible error when GET /my fails', async () => {
    const { onClose } = renderModal('error');
    const errorCard = await screen.findByTestId('mydata-error');
    expect(errorCard).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mydata-error-close'));
    expect(onClose).toHaveBeenCalled();
  });
});
