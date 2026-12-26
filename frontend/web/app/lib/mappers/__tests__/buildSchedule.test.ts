import { describe, it, expect, vi, afterEach } from 'vitest';
import { buildWebSchedule, type WebScheduleDTO } from '../buildSchedule';
import type { ActivityResponse, ServicePublicResponse, MasterPublicResponse, LocationPublicResponse } from '@memo/api-client';

function makeActivity(overrides?: Partial<ActivityResponse>): ActivityResponse {
  return {
    id: 'act-1',
    master_id: 'master-1',
    service_id: 'service-1',
    location_id: 'loc-1',
    start: '2026-06-01T10:00:00',
    duration: 120,
    capacity: 10,
    is_private: false,
    comment: null,
    record_info: null,
    created_at: '2026-01-01T00:00:00',
    updated_at: '2026-01-01T00:00:00',
    occupied: 3,
    ...overrides,
  };
}

// #606: the services map carries PUBLIC dictionary rows — exactly the 10
// showcase fields (ADR-015); tags are plain strings (the #493 precedent).
// Detail fields (description, ages, specialty) ride the fixture as
// transport but are not read by the builder (spec §3.4).
function makeService(overrides?: Partial<ServicePublicResponse>): ServicePublicResponse {
  return {
    id: 'service-1',
    title: 'Морской пейзаж',
    description: 'Напишем морской пейзаж маслом',
    image_url: 'https://example.com/service.jpg',
    specialty: 'painting',
    min_age: 12,
    max_age: 99,
    materials: [
      { title: 'Акварель', description: 'Акварельные краски', note: null },
      { title: 'Масло', description: 'Масляные краски', note: 'Густые масляные краски' },
    ],
    tariffs: [{ id: 'tariff-1', title: 'Взрослый', price: 3500, tariff_type: 'group' }],
    tags: ['масло', 'пейзаж'],
    ...overrides,
  };
}

// #606: the masters map carries PUBLIC dictionary rows — exactly the 5
// showcase fields (name, specialty, photo); the builder reads only
// first/last name and avatar_url.
function makeMaster(overrides?: Partial<MasterPublicResponse>): MasterPublicResponse {
  return {
    id: 'master-1',
    first_name: 'Ольга',
    last_name: 'Середа',
    specialty: 'painting',
    avatar_url: 'https://example.com/avatar.jpg',
    ...overrides,
  };
}

// #601/#708: the location map carries PUBLIC dictionary rows — exactly the 5
// ADR-015 fields; the builder reads only title/address/location_hint.
function makeLocation(overrides?: Partial<LocationPublicResponse>): LocationPublicResponse {
  return {
    id: 'loc-1',
    title: 'Альпика',
    short_title: 'alpika',
    address: 'ул. Тестовая, 1',
    location_hint: 'Вход со двора',
    ...overrides,
  };
}

describe('buildWebSchedule', () => {
  it('carries service tariffs onto the DTO as view-shaped array', () => {
    const activities = [makeActivity()];
    const services = new Map([
      [
        'service-1',
        makeService({
          tariffs: [
            { id: 'tariff-1', title: 'Взрослый', price: 3500, tariff_type: 'group', description: 'Занятие для взрослых' },
            { id: 'tariff-2', title: 'Детский (5–11 лет)', price: 2450, tariff_type: 'group' },
          ],
        }),
      ],
    ]);
    const masters = new Map([['master-1', makeMaster()]]);
    const locations = new Map([['loc-1', makeLocation()]]);

    const result = buildWebSchedule(activities, services, masters, locations);
    const dto = result.byId.get('act-1') as WebScheduleDTO;

    expect(dto.tariffs).toEqual([
      { id: 'tariff-1', title: 'Взрослый', price: 3500, description: 'Занятие для взрослых' },
      { id: 'tariff-2', title: 'Детский (5–11 лет)', price: 2450 },
    ]);
  });

  it('yields empty tariffs array for a service without tariffs', () => {
    const activities = [makeActivity()];
    const services = new Map([['service-1', makeService({ tariffs: [] })]]);
    const masters = new Map([['master-1', makeMaster()]]);
    const locations = new Map([['loc-1', makeLocation()]]);

    const result = buildWebSchedule(activities, services, masters, locations);
    const dto = result.byId.get('act-1') as WebScheduleDTO;

    expect(dto.tariffs).toEqual([]);
  });

  it('returns ScheduleIndex with byId Map and byLocation record', () => {
    const activities = [makeActivity()];
    const services = new Map([['service-1', makeService()]]);
    const masters = new Map([['master-1', makeMaster()]]);
    const locations = new Map([['loc-1', makeLocation()]]);

    const result = buildWebSchedule(activities, services, masters, locations);

    expect(result).toHaveProperty('byId');
    expect(result).toHaveProperty('byLocation');
    expect(result.byId).toBeInstanceOf(Map);
    expect(typeof result.byLocation).toBe('object');
  });

  it('maps all fields from activity, service, master, location into WebScheduleDTO', () => {
    const activities = [makeActivity()];
    const services = new Map([['service-1', makeService()]]);
    const masters = new Map([['master-1', makeMaster()]]);
    const locations = new Map([['loc-1', makeLocation()]]);

    const result = buildWebSchedule(activities, services, masters, locations);
    const dto = result.byId.get('act-1') as WebScheduleDTO;

    expect(dto.id).toBe('act-1');
    expect(dto.masterId).toBe('master-1');
    expect(dto.serviceId).toBe('service-1');
    expect(dto.locationId).toBe('loc-1');
    expect(dto.masterName).toBe('Ольга Середа');
    expect(dto.serviceTitle).toBe('Морской пейзаж');
    expect(dto.date).toBe('2026-06-01');
    expect(dto.time).toBe('10:00');
    expect(dto.durationMinutes).toBe(120);
    expect(dto.occupied).toBe(3);
    expect(dto.capacity).toBe(10);
    expect(dto.locationName).toBe('Альпика');
    expect(dto.locationAddress).toBe('ул. Тестовая, 1');
    expect(dto.locationHint).toBe('Вход со двора');
    expect(dto.priceMin).toBe(3500);
    expect(dto.priceMax).toBe(3500);
    expect(dto.priceHint).toBe('Взрослый: 3500₽');
    expect(dto.image_url).toBe('https://example.com/service.jpg');
    expect(dto.tags).toEqual(['масло', 'пейзаж']);
    expect(dto.masterAvatar).toBe('https://example.com/avatar.jpg');
    // Web-only fields
    expect(dto.size).toBe('');
  });

  // #606 spec §4 scenario 1 (unit part): the card surface is checked by
  // name on a vitrine-schema service row — every field the card exposes
  // from the service is asserted individually, so a wrong-field mapper
  // fails pointedly. The detail fields (description, ages, specialty)
  // ride the fixture as transport; the builder does not read them (§3.4).
  it('exposes the vitrine service fields on the card by name', () => {
    const service = makeService({
      id: 'svc-vitrine',
      title: 'Горный эскиз',
      description: 'Пишем горы пастелью',
      image_url: 'https://cdn.example.com/mountains.jpg',
      specialty: 'пейзаж',
      min_age: 7,
      max_age: null,
      materials: [{ title: 'Пастель', description: 'Сухая пастель', note: 'Скетчбук A5' }],
      tariffs: [{ id: 'tariff-x', title: 'Стандарт', price: 2600, tariff_type: 'group' }],
      tags: ['пейзаж', 'новинка'],
    });

    const result = buildWebSchedule(
      [makeActivity({ service_id: 'svc-vitrine' })],
      new Map([['svc-vitrine', service]]),
      new Map([['master-1', makeMaster()]]),
      new Map([['loc-1', makeLocation()]]),
    );
    const dto = result.byId.get('act-1') as WebScheduleDTO;

    // card fields sourced from the vitrine service row — by name:
    expect(dto.serviceTitle).toBe('Горный эскиз');
    expect(dto.image_url).toBe('https://cdn.example.com/mountains.jpg');
    expect(dto.tags).toEqual(['пейзаж', 'новинка']);
    expect(dto.material).toBe('Пастель');
    expect(dto.materialDetails).toBe('Скетчбук A5');
    expect(dto.priceMin).toBe(2600);
    expect(dto.priceMax).toBe(2600);
    expect(dto.priceHint).toBe('Стандарт: 2600₽');
    expect(dto.tariffs).toEqual([{ id: 'tariff-x', title: 'Стандарт', price: 2600 }]);
    // scenario-1 card surface from the other vitrine dictionaries — by name:
    expect(dto.masterName).toBe('Ольга Середа');
    expect(dto.masterAvatar).toBe('https://example.com/avatar.jpg');
  });

  describe('materials from links (GH #223 §9)', () => {
    it('derives materialDetails: link note when present, else material description, joined with newline', () => {
      const result = buildWebSchedule(
        [makeActivity()],
        new Map([['service-1', makeService()]]),
        new Map([['master-1', makeMaster()]]),
        new Map([['loc-1', makeLocation()]]),
      );
      const dto = result.byId.get('act-1') as WebScheduleDTO;

      expect(dto.materialDetails).toBe('Акварельные краски\nГустые масляные краски');
    });

    it('uses description for materials without note (note ?? description fallback)', () => {
      const service = makeService({
        materials: [
          { title: 'Масло', description: 'Масляные краски — классика', note: null },
        ],
      });
      const result = buildWebSchedule(
        [makeActivity()],
        new Map([['service-1', service]]),
        new Map([['master-1', makeMaster()]]),
        new Map([['loc-1', makeLocation()]]),
      );
      const dto = result.byId.get('act-1') as WebScheduleDTO;

      expect(dto.materialDetails).toBe('Масляные краски — классика');
    });

    it('derives material as the first linked material title (materials ordered by title from API)', () => {
      const result = buildWebSchedule(
        [makeActivity()],
        new Map([['service-1', makeService()]]),
        new Map([['master-1', makeMaster()]]),
        new Map([['loc-1', makeLocation()]]),
      );
      const dto = result.byId.get('act-1') as WebScheduleDTO;

      expect(dto.material).toBe('Акварель');
    });

    it('no materials: material is empty string and materialDetails is undefined', () => {
      const service = makeService({ materials: [] });
      const result = buildWebSchedule(
        [makeActivity()],
        new Map([['service-1', service]]),
        new Map([['master-1', makeMaster()]]),
        new Map([['loc-1', makeLocation()]]),
      );
      const dto = result.byId.get('act-1') as WebScheduleDTO;

      expect(dto.material).toBe('');
      expect(dto.materialDetails).toBeUndefined();
    });

    it('keeps a whitespace-only note as display text (note ?? description — whitespace is not null)', () => {
      const service = makeService({
        materials: [
          { title: 'Гуашь', description: 'Плотные матовые краски', note: '   ' },
        ],
      });
      const result = buildWebSchedule(
        [makeActivity()],
        new Map([['service-1', service]]),
        new Map([['master-1', makeMaster()]]),
        new Map([['loc-1', makeLocation()]]),
      );
      const dto = result.byId.get('act-1') as WebScheduleDTO;

      expect(dto.material).toBe('Гуашь');
      expect(dto.materialDetails).toBe('   ');
    });
  });

  it('skips activity when service is missing', () => {
    const activities = [makeActivity()];
    const services = new Map<string, ServicePublicResponse>();
    const masters = new Map([['master-1', makeMaster()]]);
    const locations = new Map([['loc-1', makeLocation()]]);

    const result = buildWebSchedule(activities, services, masters, locations);

    expect(result.byId.size).toBe(0);
  });

  it('skips activity when master is missing', () => {
    const activities = [makeActivity()];
    const services = new Map([['service-1', makeService()]]);
    const masters = new Map<string, MasterPublicResponse>();
    const locations = new Map([['loc-1', makeLocation()]]);

    const result = buildWebSchedule(activities, services, masters, locations);

    expect(result.byId.size).toBe(0);
  });

  it('skips activity when location is missing', () => {
    const activities = [makeActivity()];
    const services = new Map([['service-1', makeService()]]);
    const masters = new Map([['master-1', makeMaster()]]);
    const locations = new Map<string, LocationPublicResponse>();

    const result = buildWebSchedule(activities, services, masters, locations);

    expect(result.byId.size).toBe(0);
  });

  it('builds byLocation["all"] with all activities', () => {
    const activities = [
      makeActivity({ id: 'act-1', location_id: 'loc-1', start: '2026-06-01T10:00:00' }),
      makeActivity({ id: 'act-2', location_id: 'loc-2', start: '2026-06-02T14:00:00' }),
    ];
    const services = new Map([
      ['service-1', makeService()],
    ]);
    const masters = new Map([['master-1', makeMaster()]]);
    const locations = new Map([
      ['loc-1', makeLocation()],
      ['loc-2', makeLocation({ id: 'loc-2', title: 'Гранд Отель' })],
    ]);

    const result = buildWebSchedule(activities, services, masters, locations);

    const allIdx = result.byLocation['all'];
    expect(allIdx).toBeDefined();
    expect(allIdx.byDate.get('2026-06-01')).toContain('act-1');
    expect(allIdx.byDate.get('2026-06-02')).toContain('act-2');
  });

  it('builds per-location byDate index', () => {
    const activities = [
      makeActivity({ id: 'act-1', location_id: 'loc-1', start: '2026-06-01T10:00:00' }),
      makeActivity({ id: 'act-2', location_id: 'loc-1', start: '2026-06-02T14:00:00' }),
      makeActivity({ id: 'act-3', location_id: 'loc-2', start: '2026-06-01T11:00:00' }),
    ];
    const services = new Map([['service-1', makeService()]]);
    const masters = new Map([['master-1', makeMaster()]]);
    const locations = new Map([
      ['loc-1', makeLocation()],
      ['loc-2', makeLocation({ id: 'loc-2', title: 'Гранд Отель' })],
    ]);

    const result = buildWebSchedule(activities, services, masters, locations);

    const loc1Idx = result.byLocation['loc-1'];
    expect(loc1Idx.byDate.get('2026-06-01')).toEqual(['act-1']);
    expect(loc1Idx.byDate.get('2026-06-02')).toEqual(['act-2']);

    const loc2Idx = result.byLocation['loc-2'];
    expect(loc2Idx.byDate.get('2026-06-01')).toEqual(['act-3']);
  });

  it('builds per-location byServiceId index using serviceTitle', () => {
    const act1 = makeActivity({ id: 'act-1', start: '2026-06-01T10:00:00' });
    const act2 = makeActivity({ id: 'act-2', start: '2026-06-02T14:00:00' });
    const act3 = makeActivity({
      id: 'act-3',
      service_id: 'service-2',
      start: '2026-06-03T10:00:00',
    });

    const activities = [act1, act2, act3];
    const services = new Map([
      ['service-1', makeService()],
      ['service-2', makeService({ id: 'service-2', title: 'Горный пейзаж' })],
    ]);
    const masters = new Map([['master-1', makeMaster()]]);
    const locations = new Map([['loc-1', makeLocation()]]);

    const result = buildWebSchedule(activities, services, masters, locations);

    const locIdx = result.byLocation['loc-1'];
    expect(locIdx.byServiceId.get('Морской пейзаж')).toEqual(['act-1', 'act-2']);
    expect(locIdx.byServiceId.get('Горный пейзаж')).toEqual(['act-3']);
  });

  it('computes next_times for activities with same service at same location', () => {
    const activities = [
      makeActivity({ id: 'act-1', start: '2099-06-01T10:00:00' }),
      makeActivity({ id: 'act-2', start: '2099-06-01T14:00:00' }),
    ];
    const services = new Map([['service-1', makeService()]]);
    const masters = new Map([['master-1', makeMaster()]]);
    const locations = new Map([['loc-1', makeLocation()]]);

    const result = buildWebSchedule(activities, services, masters, locations);

    const dto1 = result.byId.get('act-1') as WebScheduleDTO;
    expect((dto1 as unknown as Record<string, unknown>).nextTimes).toBeDefined();
    expect((dto1 as unknown as Record<string, unknown>).nextTimes).toHaveLength(1);
    expect((dto1 as unknown as Record<string, unknown>).nextTimes).toEqual([{ id: 'act-2', date: '2099-06-01', time: '14:00' }]);

    const dto2 = result.byId.get('act-2') as WebScheduleDTO;
    expect((dto2 as unknown as Record<string, unknown>).nextTimes).toBeUndefined();
  });

  it('sorts next_times by date then time', () => {
    const activities = [
      makeActivity({ id: 'act-2', start: '2099-06-02T10:00:00' }),
      makeActivity({ id: 'act-3', start: '2099-06-01T14:00:00' }),
      makeActivity({ id: 'act-1', start: '2099-06-01T10:00:00' }),
    ];
    const services = new Map([['service-1', makeService()]]);
    const masters = new Map([['master-1', makeMaster()]]);
    const locations = new Map([['loc-1', makeLocation()]]);

    const result = buildWebSchedule(activities, services, masters, locations);

    const dto1 = result.byId.get('act-1') as WebScheduleDTO;
    expect((dto1 as unknown as Record<string, unknown>).nextTimes).toBeDefined();
    expect(((dto1 as unknown as Record<string, unknown>).nextTimes as Array<{id: string}>).map(n => n.id)).toEqual(['act-3', 'act-2']);
  });

  it('limits next_times to 6 entries', () => {
    const activities = Array.from({ length: 8 }, (_, i) =>
      makeActivity({
        id: `act-${i + 1}`,
        start: `2099-06-${String(i + 1).padStart(2, '0')}T10:00:00`,
      })
    );
    const services = new Map([['service-1', makeService()]]);
    const masters = new Map([['master-1', makeMaster()]]);
    const locations = new Map([['loc-1', makeLocation()]]);

    const result = buildWebSchedule(activities, services, masters, locations);

    const firstDto = result.byId.get('act-1') as WebScheduleDTO;
    expect(((firstDto as unknown as Record<string, unknown>).nextTimes as unknown[])).toHaveLength(6);
  });

  // GH #727: "today" of the next_times floor is the studio's calendar date.
  describe('next_times and the studio date (GH #727)', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("a past lesson's next_times do not reach back before the studio's today", () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-04T22:30:00Z')); // 05.12 01:30 Moscow, 04.12 in UTC

      const activities = [
        makeActivity({ id: 'act-1', start: '2026-12-04T10:00:00' }),
        makeActivity({ id: 'act-2', start: '2026-12-04T18:00:00' }),
      ];
      const services = new Map([['service-1', makeService()]]);
      const masters = new Map([['master-1', makeMaster()]]);
      const locations = new Map([['loc-1', makeLocation()]]);

      const result = buildWebSchedule(activities, services, masters, locations);

      // Both lessons are yesterday by the studio clock: the later one is not
      // a "next time" of the earlier one.
      const dto1 = result.byId.get('act-1') as WebScheduleDTO;
      expect((dto1 as unknown as Record<string, unknown>).nextTimes).toBeUndefined();
    });
  });

  it('handles empty activities array', () => {
    const result = buildWebSchedule(
      [],
      new Map([['service-1', makeService()]]),
      new Map([['master-1', makeMaster()]]),
      new Map([['loc-1', makeLocation()]])
    );

    expect(result.byId.size).toBe(0);
    expect(Object.keys(result.byLocation)).toEqual(['all']);
  });

  it('handles nullish optional fields gracefully', () => {
    const activities = [makeActivity()];
    const services = new Map([['service-1', makeService({
      materials: [],
      tariffs: [],
      tags: [],
    })]]);
    const masters = new Map([['master-1', makeMaster({ avatar_url: null })]]);
    const locations = new Map([['loc-1', makeLocation({ address: null, location_hint: null })]]);

    const result = buildWebSchedule(activities, services, masters, locations);
    const dto = result.byId.get('act-1') as WebScheduleDTO;

    expect(dto.material).toBe('');
    expect(dto.materialDetails).toBeUndefined();
    expect(dto.priceMin).toBe(0);
    expect(dto.priceMax).toBe(0);
    expect(dto.masterAvatar).toBeUndefined();
    expect(dto.locationAddress).toBeUndefined();
    expect(dto.locationHint).toBeUndefined();
    expect(dto.priceHint).toBe('');
    expect(dto.tags).toEqual([]);
  });

  // #676: group contexts (price range + DTO tariffs → booking counters) see
  // GROUP tariffs only; the price hint stays over ALL tariffs.
  describe('tariff_type filter (#676)', () => {
    it('excludes an individual tariff from priceMin/priceMax and dto.tariffs but keeps it in priceHint', () => {
      const service = makeService({
        tariffs: [
          { id: 'tariff-1', title: 'Взрослый', price: 3500, tariff_type: 'group' },
          { id: 'tariff-2', title: 'Детский (5–11 лет)', price: 2450, tariff_type: 'group' },
          { id: 'tariff-3', title: 'Индивидуальный', price: 5000, tariff_type: 'individual' },
        ],
      });
      const result = buildWebSchedule(
        [makeActivity()],
        new Map([['service-1', service]]),
        new Map([['master-1', makeMaster()]]),
        new Map([['loc-1', makeLocation()]]),
      );
      const dto = result.byId.get('act-1') as WebScheduleDTO;

      expect(dto.priceMin).toBe(2450);
      expect(dto.priceMax).toBe(3500);
      expect(dto.tariffs).toEqual([
        { id: 'tariff-1', title: 'Взрослый', price: 3500 },
        { id: 'tariff-2', title: 'Детский (5–11 лет)', price: 2450 },
      ]);
      expect(dto.priceHint).toBe(
        'Взрослый: 3500₽, Детский (5–11 лет): 2450₽, Индивидуальный: 5000₽',
      );
    });

    it('all tariffs individual: range 0/0 and empty dto.tariffs, priceHint keeps them', () => {
      const service = makeService({
        tariffs: [
          { id: 'tariff-1', title: 'Индивидуальный', price: 5000, tariff_type: 'individual' },
        ],
      });
      const result = buildWebSchedule(
        [makeActivity()],
        new Map([['service-1', service]]),
        new Map([['master-1', makeMaster()]]),
        new Map([['loc-1', makeLocation()]]),
      );
      const dto = result.byId.get('act-1') as WebScheduleDTO;

      expect(dto.priceMin).toBe(0);
      expect(dto.priceMax).toBe(0);
      expect(dto.tariffs).toEqual([]);
      expect(dto.priceHint).toBe('Индивидуальный: 5000₽');
    });

    it('indexes an overnight art-point once per overlapping business day and exposes cutoff', () => {
      const result = buildWebSchedule(
        [makeActivity({ start: '2026-06-01T22:00:00', duration: 300 })],
        new Map([['service-1', makeService()]]),
        new Map([['master-1', makeMaster()]]),
        new Map([['loc-1', makeLocation({ kind: 'art_point' })]]),
      );
      const dto = result.byId.get('act-1') as WebScheduleDTO;
      expect(dto.overlapDateKeys).toEqual(['2026-06-01', '2026-06-02']);
      expect(dto.endTime).toBe('03:00');
      expect(dto.cutoffKey).toBe('2026-06-02T01:00:00');
      expect(result.byDate.get('2026-06-01')).toEqual(['act-1']);
      expect(result.byDate.get('2026-06-02')).toEqual(['act-1']);
      expect(result.byId.size).toBe(1);
    });

    it('limits art-point overlap dates to the fetched range', () => {
      const result = buildWebSchedule(
        [makeActivity({ start: '2026-06-01T22:00:00', duration: 300 })],
        new Map([['service-1', makeService()]]),
        new Map([['master-1', makeMaster()]]),
        new Map([['loc-1', makeLocation({ kind: 'art_point' })]]),
        { dateFrom: '2026-06-02', dateTo: '2026-06-02' },
      );
      const dto = result.byId.get('act-1') as WebScheduleDTO;
      expect(dto.overlapDateKeys).toEqual(['2026-06-02']);
      expect(result.byDate.has('2026-06-01')).toBe(false);
    });
  });
});
