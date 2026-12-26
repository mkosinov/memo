import { describe, it, expect } from 'vitest';
import { buildAdminSchedule } from '@/lib/buildSchedule';
import type { ActivityResponse, MasterViewResponse, ServiceResponse, LocationResponse } from '@memo/api-client';

const MONDAY = new Date('2026-06-01T00:00:00'); // Monday

const mockMaster: MasterViewResponse = {
  id: 'm1',
  first_name: 'Анна',
  last_name: 'Иванова',
  color: '#FF5733',
  avatar_url: null,
  specialty: 'ceramics',
  sort_order: 0,
  archived: false,
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
};

const mockService: ServiceResponse = {
  id: 's1',
  title: 'Гончарный круг',
  description: '',
  image_url: '',
  specialty: 'ceramics',
  specialty_id: 'spec-ceramics',
  min_age: 6,
  max_age: 99,
  duration: 120,
  record_info: '',
  tariffs: [{ id: 't1', service_id: 's1', title: 'Взрослый', description: null, price: 2500, audience: 'adult', tariff_type: 'group' }],
  tags: [{ id: 'tag1', title: 'глина' }],
  materials: [],
  is_public: true,
  archived: false,
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
};

const mockLocation: LocationResponse = {
  id: 'l1',
  title: 'Основной зал',
  address: 'ул. Примерная, 1',
  description: null,
  payment: null,
  capacity: 10,
  yandex_map_url: null,
  review_url: null,
  record_info: null,
  image_url: null,
  location_hint: null,
  is_public: true,
  archived: false,
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
};

const makeActivity = (overrides: Partial<ActivityResponse> = {}): ActivityResponse => ({
  id: 'a1',
  master_id: 'm1',
  service_id: 's1',
  location_id: 'l1',
  start: '2026-06-01T10:00:00',
  duration: 120,
  occupied: 2,
  capacity: 6,
  is_private: false,
  comment: null,
  record_info: null,
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
  ...overrides,
});

describe('buildAdminSchedule', () => {
  it('returns items and index', () => {
    const { items, index } = buildAdminSchedule(
      [makeActivity()],
      [mockMaster],
      [mockService],
      [mockLocation],
      MONDAY,
    );
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe('a1');
    expect(items[0].startMinutes).toBe(600); // 10:00 = 600 minutes from midnight
  });

  it('computes day and startMinutes correctly', () => {
    const { items } = buildAdminSchedule(
      [makeActivity({ start: '2026-06-03T14:30:00' })], // Wednesday
      [mockMaster],
      [mockService],
      [mockLocation],
      MONDAY,
    );
    expect(items[0].day).toBe(2);  // Wednesday = day 2
    expect(items[0].startMinutes).toBe(870); // 14:30 = 14*60+30
  });

  it('flows service tariffs into price fields (2 tariffs → priceMin/priceMax/priceHint)', () => {
    const twoTariffService: ServiceResponse = {
      ...mockService,
      tariffs: [
        { id: 't1', service_id: 's1', title: 'Взрослый', description: null, price: 2500, audience: 'adult', tariff_type: 'group' },
        { id: 't2', service_id: 's1', title: 'Детский', description: null, price: 1500, audience: 'kid', tariff_type: 'group' },
      ],
    };
    expect(twoTariffService.tariffs).toHaveLength(2);
    const { items } = buildAdminSchedule(
      [makeActivity()],
      [mockMaster],
      [twoTariffService],
      [mockLocation],
      MONDAY,
    );
    expect(items[0].priceMin).toBe(1500);
    expect(items[0].priceMax).toBe(2500);
    expect(items[0].priceHint).toBe('Взрослый: 2500₽, Детский: 1500₽');
  });

  it('keeps single-tariff price parity (priceMin = priceMax = tariff price)', () => {
    const { items } = buildAdminSchedule(
      [makeActivity()],
      [mockMaster],
      [mockService],
      [mockLocation],
      MONDAY,
    );
    expect(items[0].priceMin).toBe(2500);
    expect(items[0].priceMax).toBe(2500);
    expect(items[0].priceHint).toBe('Взрослый: 2500₽');
  });

  it('skips activities with missing reference data', () => {
    const { items } = buildAdminSchedule(
      [makeActivity({ master_id: 'nonexistent' })],
      [mockMaster],
      [mockService],
      [mockLocation],
      MONDAY,
    );
    expect(items).toHaveLength(0);
  });

  // GH #267 Task 6 — archived flags instead of dropping rows
  it('keeps archived master card with masterArchived flag (GH #267)', () => {
    const archivedMaster: MasterViewResponse = { ...mockMaster, archived: true };
    const { items } = buildAdminSchedule(
      [makeActivity()],
      [archivedMaster],
      [mockService],
      [mockLocation],
      MONDAY,
    );
    expect(items).toHaveLength(1);
    expect(items[0].masterArchived).toBe(true);
    expect(items[0].serviceArchived).toBe(false);
    expect(items[0].locationArchived).toBe(false);
  });

  it('keeps archived service card with serviceArchived flag (GH #267)', () => {
    const archivedService: ServiceResponse = { ...mockService, archived: true };
    const { items } = buildAdminSchedule(
      [makeActivity()],
      [mockMaster],
      [archivedService],
      [mockLocation],
      MONDAY,
    );
    expect(items).toHaveLength(1);
    expect(items[0].serviceArchived).toBe(true);
    expect(items[0].masterArchived).toBe(false);
    expect(items[0].locationArchived).toBe(false);
  });

  it('keeps archived location card with locationArchived flag (GH #267)', () => {
    const archivedLocation: LocationResponse = { ...mockLocation, archived: true };
    const { items } = buildAdminSchedule(
      [makeActivity()],
      [mockMaster],
      [mockService],
      [archivedLocation],
      MONDAY,
    );
    expect(items).toHaveLength(1);
    expect(items[0].locationArchived).toBe(true);
    expect(items[0].masterArchived).toBe(false);
    expect(items[0].serviceArchived).toBe(false);
  });

  it('builds byDate index via generic buildSchedule', () => {
    const act1 = makeActivity({ id: 'a1', start: '2026-06-01T10:00:00' });
    const act2 = makeActivity({ id: 'a2', start: '2026-06-02T10:00:00' });
    const { index } = buildAdminSchedule(
      [act1, act2],
      [mockMaster],
      [mockService],
      [mockLocation],
      MONDAY,
    );
    const mondayIds = index.byDate.get('2026-06-01');
    expect(mondayIds).toHaveLength(1);
    expect(mondayIds![0]).toBe('a1');
  });

  it('resolves admin-specific fields', () => {
    const { items } = buildAdminSchedule(
      [makeActivity({ is_private: true, comment: 'test comment' })],
      [mockMaster],
      [mockService],
      [mockLocation],
      MONDAY,
    );
    expect(items[0].isPrivate).toBe(true);
    expect(items[0].masterColor).toBe('#FF5733');
    expect(items[0].minAge).toBe('6');
    expect(items[0].comment).toBe('test comment');
  });
});
