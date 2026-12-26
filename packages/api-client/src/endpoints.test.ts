import { describe, it, expect, vi, beforeEach } from 'vitest';
import { z } from 'zod';
import * as endpointsModule from './endpoints';
import { getAllMasters, getStaff, getStaffById, getAllStaff, createStaff, updateStaff, patchStaff, archiveStaff, restoreStaff, resolveDeleteStaff, getPositions, getAllPositions, getPosition, createPosition, updatePosition, patchPosition, deletePosition, getLocations, getPublicLocations, getPublicMasters, getIndividualBookingOptions, getPublicServices, getServices, getActivities, getPublicActivities, getActivity, createActivity, updateActivity, dryRunDeleteActivity, deleteActivityWithExpected, copyWeek, getPhotos, getPublicPhotos, getClientsPaged, getRecords, getRecordsView, getClientById, getPayments, getPaymentTotals, createRecord, updateRecord, dryRunDeleteRecord, patchRecord, createPayment, updatePayment, deletePayment, createVisitor, updateVisitor, patchVisitor, deleteVisitor, dryRunDeleteVisitor, resolveDeleteVisitor, getClientByPhone, updateVisitStatus, deleteVisit, getTags, createService, updateService, createLocation, updateLocation, getClientsWithStats, updateClient, patchClient, reorderLocations, patchLocation, patchMaterial, patchService, patchUserSettings, getUserSettings, updateUserSettings, getMaterials, getTag, getVisitors, archiveLocation, restoreLocation, resolveDeleteLocation, archiveService, restoreService, resolveDeleteService, archiveMaterial, restoreMaterial, resolveDeleteMaterial, archiveClient, restoreClient, resolveDeleteClient, resolveDeleteRecord, dryRunDeleteTag, resolveDeleteTag, dryRunDeletePhoto, resolveDeletePhoto, dryRunDeletePosition, resolveDeletePosition, getSpecialties, getAllSpecialties, createSpecialty, patchSpecialty, deleteSpecialty, dryRunDeleteSpecialty, resolveDeleteSpecialty, deletePhoto, dryRunDeleteStaff, dryRunDeleteClient, dryRunDeleteService, dryRunDeleteLocation, dryRunDeleteMaterial, getAllLocations, getAllServices, getAllMaterials, getAllTags, login, logout, getMyWhoami, getMyStaffProfile, updateMyStaffProfile, uploadAvatar, changePassword, requestOtpCode, verifyOtpCode, getMyClient, updateMyClient, createMyRecord, createMyIndividualBooking, listMyRecords, listMyPhotos, listMyPayments, getAuditLogs, getAuditLogAuthors, patchUser, issuePasswordLink, validatePasswordSetup, passwordSetup, getAuthMethods, initiateCallAuth, callAuthStatus, getCashboxes, getActiveCashboxes, createCashbox, patchCashbox, archiveCashbox, restoreCashbox, getCashboxOperations, createCashboxOperation } from './endpoints';
import { ServiceCreateSchema, LocationCreateSchema, ActivityResponseSchema, ActivityPublicListResponseSchema, PhotoListResponseSchema, PhotoPublicListResponseSchema, LocationPublicListResponseSchema, MasterPublicListResponseSchema, ServicePublicListResponseSchema, IndividualBookingOptionsResponseSchema, MyIndividualBookingResponseSchema, ClientListResponseSchema, ClientResponseSchema, RecordViewListResponseSchema, MyRecordListResponseSchema, MyPhotoListResponseSchema, MyPaymentListResponseSchema, VisitStatusSchema, ArchiveStatusSchema, type ServiceUpdate, type LocationUpdate, type ClientUpdate, type RecordCreate, type RecordUpdate, type VisitStatus, type ArchiveStatus } from './schemas';

// Mock the api function from client
vi.mock('./client', () => ({
  api: vi.fn(),
  ApiError: class ApiError extends Error {
    constructor(
      public status: number,
      message: string,
      public code?: string,
      public dependencies?: unknown[],
    ) {
      super(message);
      this.name = 'ApiError';
    }
  },
}));

import { api, ApiError } from './client';

beforeEach(() => {
  vi.clearAllMocks();
});

// ─── Masters (read-only view, GH #266 D8) ──────────────────────────────────

describe('getPublicMasters (#606: /api/v1/public/masters)', () => {
  it('calls the anonymous dictionary bare — no params, bare-array schema', async () => {
    vi.mocked(api).mockResolvedValueOnce([]);
    await getPublicMasters();
    expect(vi.mocked(api)).toHaveBeenCalledWith(
      '/api/v1/public/masters',
      MasterPublicListResponseSchema,
    );
  });
});

// ─── Staff (GH #266 — full directory CRUD) ─────────────────────────────────

describe('getStaff', () => {
  it('calls /api/v1/staff without params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getStaff();
    expect(api).toHaveBeenCalledWith('/api/v1/staff', expect.anything());
  });

  it('calls /api/v1/staff with pagination + status + q params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 2, per_page: 50 });
    await getStaff({ page: 2, per_page: 50, status: 'archived', q: 'ив' });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/staff?page=2&per_page=50&status=archived&q=%D0%B8%D0%B2',
      expect.anything(),
    );
  });

  it('calls /api/v1/staff with sort params (whitelist: name/specialty/color/avatar/status)', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getStaff({ sort_by: 'specialty', sort_order: 'desc' });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/staff?sort_by=specialty&sort_order=desc',
      expect.anything(),
    );
  });
});

describe('getAllStaff', () => {
  it('calls /api/v1/staff/all with status param', async () => {
    vi.mocked(api).mockResolvedValue([]);
    await getAllStaff({ status: 'all' });
    expect(api).toHaveBeenCalledWith('/api/v1/staff/all?status=all', expect.anything());
  });
});

describe('getStaffById', () => {
  it('calls /api/v1/staff/:id (including archived people)', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'st-1' });
    await getStaffById('st-1');
    expect(api).toHaveBeenCalledWith('/api/v1/staff/st-1', expect.anything());
  });
});

describe('createStaff', () => {
  it('calls POST /api/v1/staff with master block, position_ids and create_user', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'st-1' });
    await createStaff({
      first_name: 'Анна',
      last_name: 'Иванова',
      master: { specialty_ids: ['5f8a1c2d-000a-4000-8000-00000000000a'], color: '#5B8C7A' },
      position_ids: ['master'],
      // #348: passwordless create — the password is set by the owner via
      // the one-time setup link, never entered by the admin.
      create_user: { phone: '+79991234567' },
    });
    expect(api).toHaveBeenCalledWith('/api/v1/staff', expect.anything(), {
      method: 'POST',
      body: JSON.stringify({
        first_name: 'Анна',
        last_name: 'Иванова',
        master: { specialty_ids: ['5f8a1c2d-000a-4000-8000-00000000000a'], color: '#5B8C7A' },
        position_ids: ['master'],
        create_user: { phone: '+79991234567' },
      }),
    });
  });
});

describe('updateStaff', () => {
  it('calls PUT /api/v1/staff/:id with full card body', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'st-1' });
    await updateStaff('st-1', {
      first_name: 'Анна',
      last_name: 'Петрова',
      master: { specialty_ids: ['5f8a1c2d-000b-4000-8000-00000000000b'], color: '#AABBCC' },
      position_ids: [],
    });
    expect(api).toHaveBeenCalledWith('/api/v1/staff/st-1', expect.anything(), {
      method: 'PUT',
      body: JSON.stringify({
        first_name: 'Анна',
        last_name: 'Петрова',
        master: { specialty_ids: ['5f8a1c2d-000b-4000-8000-00000000000b'], color: '#AABBCC' },
        position_ids: [],
      }),
    });
  });
});

describe('patchStaff', () => {
  it('calls PATCH /api/v1/staff/:id with partial body', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'st-1' });
    await patchStaff('st-1', { first_name: 'Пётр' });
    expect(api).toHaveBeenCalledWith('/api/v1/staff/st-1', expect.anything(), {
      method: 'PATCH',
      body: JSON.stringify({ first_name: 'Пётр' }),
    });
  });
});

describe('archiveStaff', () => {
  it('calls POST /api/v1/staff/:id/archive with D6 checkbox body', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'st-1', archived: true });
    const result = await archiveStaff('st-1', { archive_master: false, archive_user: true });
    expect(api).toHaveBeenCalledWith('/api/v1/staff/st-1/archive', expect.anything(), {
      method: 'POST',
      body: JSON.stringify({ archive_master: false, archive_user: true }),
    });
    expect(result.id).toBe('st-1');
  });

  it('NO-BODY call: checkboxes omitted = consent to preselected defaults (D6)', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'st-1', archived: true });
    await archiveStaff('st-1');
    // No checkboxes passed → no body key at all: the request init carries ONLY
    // the method, letting the backend apply both defaults (true/true).
    expect(api).toHaveBeenCalledWith('/api/v1/staff/st-1/archive', expect.anything(), {
      method: 'POST',
    });
  });
});

describe('restoreStaff', () => {
  it('calls POST /api/v1/staff/:id/restore with no body', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'st-1', archived: false });
    await restoreStaff('st-1');
    expect(api).toHaveBeenCalledWith('/api/v1/staff/st-1/restore', expect.anything(), {
      method: 'POST',
    });
  });
});

// ─── Positions (GH #266 D4 — dictionary CRUD) ──────────────────────────────

describe('getPositions', () => {
  it('calls /api/v1/positions without params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getPositions();
    expect(api).toHaveBeenCalledWith('/api/v1/positions', expect.anything());
  });
});

describe('getAllPositions', () => {
  it('calls /api/v1/positions/all (no params — plain dictionary)', async () => {
    vi.mocked(api).mockResolvedValue([]);
    await getAllPositions();
    expect(api).toHaveBeenCalledWith('/api/v1/positions/all', expect.anything());
  });
});

describe('getPosition', () => {
  it('calls /api/v1/positions/:id', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'master' });
    await getPosition('master');
    expect(api).toHaveBeenCalledWith('/api/v1/positions/master', expect.anything());
  });
});

describe('createPosition', () => {
  it('calls POST /api/v1/positions with title', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'p-1' });
    await createPosition({ title: 'СММ' });
    expect(api).toHaveBeenCalledWith('/api/v1/positions', expect.anything(), {
      method: 'POST',
      body: JSON.stringify({ title: 'СММ' }),
    });
  });
});

describe('updatePosition', () => {
  it('calls PUT /api/v1/positions/:id with title', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'master' });
    await updatePosition('master', { title: 'Ведущий мастер' });
    expect(api).toHaveBeenCalledWith('/api/v1/positions/master', expect.anything(), {
      method: 'PUT',
      body: JSON.stringify({ title: 'Ведущий мастер' }),
    });
  });
});

describe('patchPosition', () => {
  it('calls PATCH /api/v1/positions/:id with partial body', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'p-1' });
    await patchPosition('p-1', { title: 'SMM-менеджер' });
    expect(api).toHaveBeenCalledWith('/api/v1/positions/p-1', expect.anything(), {
      method: 'PATCH',
      body: JSON.stringify({ title: 'SMM-менеджер' }),
    });
  });
});

describe('deletePosition', () => {
  it('defaults the body to the leaf-clean snapshot {expected: {}} (T6 pattern)', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await deletePosition('p-1');
    expect(api).toHaveBeenCalledWith('/api/v1/positions/p-1', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({ expected: {} }),
    });
  });

  it('passes an explicit expected payload through', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await deletePosition('p-1', { expected: { staff_positions: ['st-1'] } });
    expect(api).toHaveBeenCalledWith('/api/v1/positions/p-1', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({ expected: { staff_positions: ['st-1'] } }),
    });
  });
});

// ─── Specialties (GH #599 — studio direction dictionary) ────────────────────
// Mirror of the positions surface minus the position-only extras: no GET
// /{id}, no PUT (rename is PATCH), no system rows — and the list has NO
// sort_by (fixed order title ASC, id ASC server-side).

describe('getSpecialties', () => {
  it('calls /api/v1/specialties without params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getSpecialties();
    expect(api).toHaveBeenCalledWith('/api/v1/specialties', expect.anything());
  });

  it('calls /api/v1/specialties with pagination params (no sort_by — fixed order)', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 2, per_page: 100 });
    await getSpecialties({ page: 2, per_page: 100 });
    expect(api).toHaveBeenCalledWith('/api/v1/specialties?page=2&per_page=100', expect.anything());
  });
});

describe('getAllSpecialties', () => {
  it('calls /api/v1/specialties/all (no params — dropdown source, bare array)', async () => {
    vi.mocked(api).mockResolvedValue([]);
    await getAllSpecialties();
    expect(api).toHaveBeenCalledWith('/api/v1/specialties/all', expect.anything());
  });
});

describe('createSpecialty', () => {
  it('calls POST /api/v1/specialties with title', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'sp-1' });
    await createSpecialty({ title: 'Керамика' });
    expect(api).toHaveBeenCalledWith('/api/v1/specialties', expect.anything(), {
      method: 'POST',
      body: JSON.stringify({ title: 'Керамика' }),
    });
  });
});

describe('patchSpecialty', () => {
  it('calls PATCH /api/v1/specialties/:id with the rename body', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'sp-1' });
    await patchSpecialty('sp-1', { title: 'Гончарное дело' });
    expect(api).toHaveBeenCalledWith('/api/v1/specialties/sp-1', expect.anything(), {
      method: 'PATCH',
      body: JSON.stringify({ title: 'Гончарное дело' }),
    });
  });
});

// ─── Locations ──────────────────────────────────────────────────────────────

describe('getLocations', () => {
  it('calls /api/v1/locations without params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getLocations();
    expect(api).toHaveBeenCalledWith('/api/v1/locations', expect.anything());
  });

  it('calls /api/v1/locations with pagination params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 2, per_page: 100 });
    await getLocations({ page: 2, per_page: 100 });
    expect(api).toHaveBeenCalledWith('/api/v1/locations?page=2&per_page=100', expect.anything());
  });
});

describe('getPublicLocations (#601: /api/v1/public/locations)', () => {
  it('calls the anonymous dictionary bare — no params, bare-array schema', async () => {
    vi.mocked(api).mockResolvedValueOnce([]);
    await getPublicLocations();
    expect(vi.mocked(api)).toHaveBeenCalledWith(
      '/api/v1/public/locations',
      LocationPublicListResponseSchema,
    );
  });
});

describe('reorderLocations', () => {
  it('calls PUT /api/v1/locations/reorder with ids', async () => {
    vi.mocked(api).mockResolvedValue([]);
    await reorderLocations(['loc2', 'loc1', 'loc3']);
    expect(api).toHaveBeenCalledWith(
      '/api/v1/locations/reorder',
      expect.anything(),
      {
        method: 'PUT',
        body: JSON.stringify({ ids: ['loc2', 'loc1', 'loc3'] }),
      },
    );
  });
});

// ─── Services ──────────────────────────────────────────────────────────────

describe('getServices', () => {
  it('calls /api/v1/services without params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getServices();
    expect(api).toHaveBeenCalledWith('/api/v1/services', expect.anything());
  });

  it('calls /api/v1/services with pagination params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 100 });
    await getServices({ per_page: 100 });
    expect(api).toHaveBeenCalledWith('/api/v1/services?per_page=100', expect.anything());
  });

  it('threads material_id into the query string (GH #223)', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getServices({ material_id: 'm-1' });
    expect(api).toHaveBeenCalledWith('/api/v1/services?material_id=m-1', expect.anything());
  });

  it('composes material_id with status and pagination (GH #223)', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 2, per_page: 50 });
    await getServices({ status: 'active', material_id: 'm-1', page: 2, per_page: 50 });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/services?page=2&per_page=50&status=active&material_id=m-1',
      expect.anything(),
    );
  });
});

describe('getPublicServices (#606: /api/v1/public/services)', () => {
  it('calls the anonymous dictionary bare — no params, bare-array schema', async () => {
    vi.mocked(api).mockResolvedValueOnce([]);
    await getPublicServices();
    expect(vi.mocked(api)).toHaveBeenCalledWith(
      '/api/v1/public/services',
      ServicePublicListResponseSchema,
    );
  });
});

describe('GH #761 — individual booking endpoints', () => {
  it('getIndividualBookingOptions — the anonymous bare GET', async () => {
    vi.mocked(api).mockResolvedValueOnce({
      services: [],
      schedule: { work_start: '10:30', work_end: '21:00', slot_minutes: 30, lead_minutes: 120 },
    });
    await getIndividualBookingOptions();
    expect(vi.mocked(api)).toHaveBeenCalledWith(
      '/api/v1/public/individual-booking-options',
      IndividualBookingOptionsResponseSchema,
    );
  });

  it('createMyIndividualBooking — POST, path, body, response schema', async () => {
    const body = {
      service_id: 's1', location_id: 'l1', start: '2026-12-11T14:00:00',
      additional_adults: 0, additional_kids: 0, comment: null,
    };
    vi.mocked(api).mockResolvedValueOnce({
      record_id: 'r1', activity_id: 'a1', service_id: 's1', location_id: 'l1',
      start: '2026-12-11T14:00:00', duration_minutes: 120, price: 4500, comment: null,
    });
    await createMyIndividualBooking(body);
    expect(api).toHaveBeenCalledWith(
      '/api/v1/my/client/individual-bookings',
      MyIndividualBookingResponseSchema,
      { method: 'POST', body: JSON.stringify(body) },
    );
  });
});

// ─── Materials ──────────────────────────────────────────────────────────────

describe('getMaterials', () => {
  it('calls /api/v1/materials without params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getMaterials();
    expect(api).toHaveBeenCalledWith('/api/v1/materials', expect.anything());
  });

  it('calls /api/v1/materials with pagination params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 100 });
    await getMaterials({ per_page: 100 });
    expect(api).toHaveBeenCalledWith('/api/v1/materials?per_page=100', expect.anything());
  });
});

// ─── Photos ─────────────────────────────────────────────────────────────────

// GH #211: getPhotos now fetches the paginated server list with filters/sort.
describe('getPhotos', () => {
  it('calls /api/v1/photos without query string when no params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getPhotos();
    expect(api).toHaveBeenCalledWith('/api/v1/photos', expect.anything());
  });

  it('parses the response with PhotoListResponseSchema', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getPhotos();
    expect(api).toHaveBeenCalledWith('/api/v1/photos', PhotoListResponseSchema);
  });

  it('builds URL with pagination, q, filter, repeated tag_id and sort', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 2, per_page: 20 });
    await getPhotos({
      page: 2,
      per_page: 20,
      q: 'керамика',
      client_id: 'c-1',
      tag_id: ['t-1', 't-2'],
      sort_by: 'created_at',
      sort_order: 'desc',
    });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/photos?page=2&per_page=20&q=%D0%BA%D0%B5%D1%80%D0%B0%D0%BC%D0%B8%D0%BA%D0%B0&client_id=c-1&tag_id=t-1&tag_id=t-2&sort_by=created_at&sort_order=desc',
      expect.anything(),
    );
  });

  it('serializes owner filters (location, activity, service)', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getPhotos({ location_id: 'l-1', activity_id: 'a-1', service_id: 's-1' });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/photos?location_id=l-1&activity_id=a-1&service_id=s-1',
      expect.anything(),
    );
  });

  it('omits undefined and null params from the URL', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getPhotos({ page: 1, per_page: 20, client_id: undefined, tag_id: undefined });
    expect(api).toHaveBeenCalledWith('/api/v1/photos?page=1&per_page=20', expect.anything());
  });

  it('omits empty tag_id array (no repeated param emitted)', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getPhotos({ page: 1, tag_id: [] });
    expect(api).toHaveBeenCalledWith('/api/v1/photos?page=1', expect.anything());
  });

  // GH #479: is_public mirrors backend PhotoListParams (bool | None; None = no filter).
  it('serializes is_public=true filter', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getPhotos({ is_public: true, per_page: 12 });
    expect(api).toHaveBeenCalledWith('/api/v1/photos?is_public=true&per_page=12', expect.anything());
  });

  it('serializes is_public=false explicitly (false is not omitted)', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getPhotos({ is_public: false });
    expect(api).toHaveBeenCalledWith('/api/v1/photos?is_public=false', expect.anything());
  });

  it('omits is_public when not provided (backend None = unfiltered)', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getPhotos({ is_public: undefined, per_page: 12 });
    expect(api).toHaveBeenCalledWith('/api/v1/photos?per_page=12', expect.anything());
  });
});

describe('getPublicPhotos (#493: /api/v1/public/photos)', () => {
  it('calls the public route with pagination params', async () => {
    vi.mocked(api).mockResolvedValueOnce({ items: [], total: 0, page: 1, per_page: 12 });
    await getPublicPhotos({ per_page: 12 });
    expect(vi.mocked(api)).toHaveBeenCalledWith(
      '/api/v1/public/photos?per_page=12',
      PhotoPublicListResponseSchema,
    );
  });

  it('sends repeatable id params and omits empties', async () => {
    vi.mocked(api).mockResolvedValueOnce({ items: [], total: 0, page: 2, per_page: 20 });
    await getPublicPhotos({ id: ['a', 'b'], page: 2, per_page: 20 });
    expect(vi.mocked(api)).toHaveBeenCalledWith(
      '/api/v1/public/photos?id=a&id=b&page=2&per_page=20',
      PhotoPublicListResponseSchema,
    );
  });

  it('sends service_id filter param (#576)', async () => {
    vi.mocked(api).mockResolvedValueOnce({ items: [], total: 0, page: 1, per_page: 12 });
    await getPublicPhotos({ service_id: 'svc-7', per_page: 12 });
    expect(vi.mocked(api)).toHaveBeenCalledWith(
      '/api/v1/public/photos?service_id=svc-7&per_page=12',
      PhotoPublicListResponseSchema,
    );
  });

  it('omits service_id when not provided', async () => {
    vi.mocked(api).mockResolvedValueOnce({ items: [], total: 0, page: 1, per_page: 12 });
    await getPublicPhotos({ per_page: 12 });
    expect(vi.mocked(api)).toHaveBeenCalledWith(
      '/api/v1/public/photos?per_page=12',
      PhotoPublicListResponseSchema,
    );
  });
});

// ─── Activities ─────────────────────────────────────────────────────────────

describe('getActivities', () => {
  it('calls /api/v1/activities with date_from and date_to params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getActivities({ date_from: '2024-01-01', date_to: '2024-01-07' });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/activities?date_from=2024-01-01&date_to=2024-01-07',
      expect.anything(),
    );
  });

  it('calls /api/v1/activities with date range and pagination params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 100 });
    await getActivities({ date_from: '2024-01-01', date_to: '2024-01-07', per_page: 100 });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/activities?date_from=2024-01-01&date_to=2024-01-07&per_page=100',
      expect.anything(),
    );
  });

  it('calls /api/v1/activities without dates — dates are optional (GH #212)', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getActivities({});
    expect(api).toHaveBeenCalledWith('/api/v1/activities', expect.anything());
  });

  it('serializes service_id and q params (GH #212)', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getActivities({ service_id: 's-1', q: 'керамика' });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/activities?service_id=s-1&q=%D0%BA%D0%B5%D1%80%D0%B0%D0%BC%D0%B8%D0%BA%D0%B0',
      expect.anything(),
    );
  });

  it('serializes all params — dates, service_id, q, pagination (GH #212)', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 2, per_page: 50 });
    await getActivities({
      date_from: '2024-01-01',
      date_to: '2024-01-07',
      service_id: 's-1',
      q: 'керамика',
      page: 2,
      per_page: 50,
    });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/activities?date_from=2024-01-01&date_to=2024-01-07&service_id=s-1&q=%D0%BA%D0%B5%D1%80%D0%B0%D0%BC%D0%B8%D0%BA%D0%B0&page=2&per_page=50',
      expect.anything(),
    );
  });
});

describe('getPublicActivities (#600: /api/v1/public/activities)', () => {
  it('calls the public route with date range and pagination params', async () => {
    vi.mocked(api).mockResolvedValueOnce({ items: [], total: 0, page: 2, per_page: 50 });
    await getPublicActivities({ date_from: '2026-11-13', date_to: '2026-11-19', page: 2, per_page: 50 });
    expect(vi.mocked(api)).toHaveBeenCalledWith(
      '/api/v1/public/activities?date_from=2026-11-13&date_to=2026-11-19&page=2&per_page=50',
      ActivityPublicListResponseSchema,
    );
  });

  it('calls the public route bare when no params are given', async () => {
    vi.mocked(api).mockResolvedValueOnce({ items: [], total: 0, page: 1, per_page: 20 });
    await getPublicActivities();
    expect(vi.mocked(api)).toHaveBeenCalledWith(
      '/api/v1/public/activities',
      ActivityPublicListResponseSchema,
    );
  });

  it('omits unspecified date params (private rows are excluded server-side)', async () => {
    vi.mocked(api).mockResolvedValueOnce({ items: [], total: 0, page: 1, per_page: 12 });
    await getPublicActivities({ per_page: 12 });
    expect(vi.mocked(api)).toHaveBeenCalledWith(
      '/api/v1/public/activities?per_page=12',
      ActivityPublicListResponseSchema,
    );
  });
});

describe('getActivity', () => {
  it('calls /api/v1/activities/:id', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'a-1' });
    await getActivity('a-1');
    expect(api).toHaveBeenCalledWith('/api/v1/activities/a-1', expect.anything());
  });
});

describe('createActivity', () => {
  it('calls POST /api/v1/activities with snake_case body', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'a-1' });
    const data = {
      master_id: 'm-1',
      service_id: 's-1',
      location_id: 'l-1',
      start: '2024-12-25T14:00:00Z',
      duration: 180,
      capacity: 10,
    };
    await createActivity(data);
    expect(api).toHaveBeenCalledWith(
      '/api/v1/activities',
      expect.anything(),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify(data),
      }),
    );
  });
});

describe('updateActivity', () => {
  it('calls PUT /api/v1/activities/:id (not PATCH)', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'a-1' });
    await updateActivity('a-1', { duration: 120 });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/activities/a-1',
      expect.anything(),
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ duration: 120 }),
      }),
    );
  });
});

// GH #286 (D2, mirror of #285 rev7): dry-run preview of activity deletion —
// DELETE ?dry_run=true, no body. 204 resolves, 409 (recursive tree: records →
// visits/payments, nodes carry items for one-line previews) is thrown by the
// client as ApiError with .dependencies.
describe('dryRunDeleteActivity', () => {
  it('calls DELETE /api/v1/activities/:id?dry_run=true with no body', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await dryRunDeleteActivity('a-1');
    expect(api).toHaveBeenCalledWith(
      '/api/v1/activities/a-1?dry_run=true',
      expect.anything(),
      { method: 'DELETE' },
    );
  });

  it('propagates 409 ApiError with dependency tree (incl. node with items)', async () => {
    const tree = [
      {
        entity: 'records', auto: false, relation: 'Запись', count: 1, allowed_actions: ['cascade'],
        items: [{ id: 'uuid-record-1', label: 'Мастер-класс, 12.09, Иван' }],
      },
    ];
    const err = new ApiError(409, 'has_dependencies', 'has_dependencies', tree);
    vi.mocked(api).mockRejectedValue(err);
    let caught: unknown;
    try {
      await dryRunDeleteActivity('a-1');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBe(err);
    expect((caught as ApiError).dependencies).toEqual(tree);
    expect((caught as ApiError).dependencies?.[0]?.items?.[0]?.id).toBe('uuid-record-1');
  });
});

// Execute path (GH #286 D2): `expected` is MANDATORY (bare DELETE without body
// → 422 expected_state_required server-side); id-sets snapshotted from the
// dry-run tree; backend answers 409 stale_dependencies on mismatch.
describe('deleteActivityWithExpected', () => {
  it('calls DELETE /api/v1/activities/:id with {expected} id-sets body', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await deleteActivityWithExpected('a-1', {
      expected: { records: ['r-1'], visits: ['v-1'], payments: ['p-1'] },
    });
    expect(api).toHaveBeenCalledWith('/api/v1/activities/a-1', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({ expected: { records: ['r-1'], visits: ['v-1'], payments: ['p-1'] } }),
    });
  });

  it('clean path: body is {"expected": {}}', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await deleteActivityWithExpected('a-1', { expected: {} });
    expect(api).toHaveBeenCalledWith('/api/v1/activities/a-1', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({ expected: {} }),
    });
  });

  it('passes through 422 ApiError (expected_state_required / stale_dependencies)', async () => {
    const err = new ApiError(422, 'expected state required', 'expected_state_required');
    vi.mocked(api).mockRejectedValue(err);
    await expect(
      deleteActivityWithExpected('a-1', { expected: { records: ['gone'] } }),
    ).rejects.toBe(err);
  });
});

// ─── copyWeek (#242: atomic last-week copy) ─────────────────────────────────

describe('copyWeek', () => {
  it('calls POST /api/v1/activities/copy-week with {week_start, locations}', async () => {
    const result = { copied: 8, skipped_duplicates: 2, skipped_filtered: 1, skipped_no_master: 0 };
    vi.mocked(api).mockResolvedValue(result);
    const params = { week_start: '2026-09-14', locations: ['alpika', 'gorny'] };
    await expect(copyWeek(params)).resolves.toEqual(result);
    expect(api).toHaveBeenCalledWith(
      '/api/v1/activities/copy-week',
      expect.anything(),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify(params),
      }),
    );
  });

  it('propagates ApiError from 422 COPY_WEEK_* codes', async () => {
    vi.mocked(api).mockRejectedValue(new ApiError(422, 'Not Monday', 'COPY_WEEK_START_NOT_MONDAY'));
    await expect(copyWeek({ week_start: '2026-09-15', locations: ['alpika'] })).rejects.toMatchObject({
      code: 'COPY_WEEK_START_NOT_MONDAY',
    });
  });
});

// ─── Records ────────────────────────────────────────────────────────────────

describe('getRecords', () => {
  it('calls /api/v1/records without params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getRecords();
    expect(api).toHaveBeenCalledWith('/api/v1/records', expect.anything());
  });

  it('calls /api/v1/records with date_from and date_to params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getRecords({ date_from: '2024-01-01', date_to: '2024-01-07' });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/records?date_from=2024-01-01&date_to=2024-01-07',
      expect.anything(),
    );
  });

  it('calls /api/v1/records with only date_from', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getRecords({ date_from: '2024-01-01' });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/records?date_from=2024-01-01',
      expect.anything(),
    );
  });

  it('calls /api/v1/records with filters and pagination params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 2, per_page: 100 });
    await getRecords({ client_id: 'c-1', page: 2, per_page: 100 });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/records?client_id=c-1&page=2&per_page=100',
      expect.anything(),
    );
  });

  it('sends all new filter and sort params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getRecords({
      date_from: '2026-08-03',
      date_to: '2026-08-09',
      location_id: 'l-1',
      service_id: 's-1',
      master_id: 'm-1',
      status: 'waiting',
      activity_id: 'a-1',
      sort_by: 'payment',
      sort_order: 'desc',
      page: 2,
      per_page: 50,
    });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/records?date_from=2026-08-03&date_to=2026-08-09&activity_id=a-1&location_id=l-1&service_id=s-1&master_id=m-1&status=waiting&sort_by=payment&sort_order=desc&page=2&per_page=50',
      expect.anything(),
    );
  });

  it('omits empty/undefined params from the URL', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getRecords({ page: 1, per_page: 10, status: undefined, location_id: undefined });
    expect(api).toHaveBeenCalledWith('/api/v1/records?page=1&per_page=10', expect.anything());
  });

  it('serializes q param into the URL (GH #212)', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getRecords({ q: 'иван' });
    expect(api).toHaveBeenCalledWith('/api/v1/records?q=%D0%B8%D0%B2%D0%B0%D0%BD', expect.anything());
  });
});

// ─── Records view (GH #213: composite read endpoint for the records table) ──

describe('getRecordsView', () => {
  it('calls /api/v1/records/view without params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getRecordsView();
    expect(api).toHaveBeenCalledWith('/api/v1/records/view', expect.anything());
  });

  it('calls /api/v1/records/view with date_from and date_to params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getRecordsView({ date_from: '2024-01-01', date_to: '2024-01-07' });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/records/view?date_from=2024-01-01&date_to=2024-01-07',
      expect.anything(),
    );
  });

  it('sends all filter, sort and pagination params (parity with getRecords)', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getRecordsView({
      date_from: '2026-08-03',
      date_to: '2026-08-09',
      client_id: 'c-1',
      activity_id: 'a-1',
      location_id: 'l-1',
      service_id: 's-1',
      master_id: 'm-1',
      status: 'waiting',
      q: 'иван',
      sort_by: 'payment',
      sort_order: 'desc',
      page: 2,
      per_page: 50,
    });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/records/view?date_from=2026-08-03&date_to=2026-08-09&client_id=c-1&activity_id=a-1&location_id=l-1&service_id=s-1&master_id=m-1&status=waiting&q=%D0%B8%D0%B2%D0%B0%D0%BD&sort_by=payment&sort_order=desc&page=2&per_page=50',
      expect.anything(),
    );
  });

  it('omits empty/undefined params from the URL', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getRecordsView({ page: 1, per_page: 10, status: undefined, location_id: undefined });
    expect(api).toHaveBeenCalledWith('/api/v1/records/view?page=1&per_page=10', expect.anything());
  });

  it('parses the response with the paginated RecordView schema', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getRecordsView();
    expect(api).toHaveBeenCalledWith('/api/v1/records/view', RecordViewListResponseSchema);
  });
});

// ─── Query param enum typing (#480 §3.2 — closed set) ───────────────────────
// Exactly three query spots carry enum types: getRecords/getRecordsView status
// → VisitStatus (backend record.py:189 VisitStatus | None); the dictionary-list
// archive filter → ArchiveStatus. Extension of this set is a spec revision.

describe('query param enums (#480 §3.2)', () => {
  it('getRecords accepts every VisitStatus value as the status filter', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    for (const status of VisitStatusSchema.options) {
      await getRecords({ status });
      expect(api).toHaveBeenCalledWith(`/api/v1/records?status=${status}`, expect.anything());
    }
  });

  it('getRecordsView accepts every VisitStatus value as the status filter', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    for (const status of VisitStatusSchema.options) {
      await getRecordsView({ status });
      expect(api).toHaveBeenCalledWith(`/api/v1/records/view?status=${status}`, expect.anything());
    }
  });

  it('getRecords/getRecordsView status params are typed as VisitStatus, not free strings', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    const status: VisitStatus = 'missed';
    await getRecords({ status });
    await getRecordsView({ status });
    // @ts-expect-error 'confirmed' is a dead Record-status value, not a VisitStatus
    getRecords({ status: 'confirmed' });
    // @ts-expect-error free strings are no longer allowed on the records status filter
    getRecordsView({ status: 'anything' });
  });

  it('ListParams archive filter accepts every ArchiveStatus value and null', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    for (const status of ArchiveStatusSchema.options) {
      await getStaff({ status });
      expect(api).toHaveBeenCalledWith(`/api/v1/staff?status=${status}`, expect.anything());
    }
    // Typed const pins the param type; null = no filter — omitted from the
    // URL (falsy guard in listQuery).
    const archived: ArchiveStatus = 'archived';
    await getStaff({ status: archived });
    expect(api).toHaveBeenCalledWith('/api/v1/staff?status=archived', expect.anything());
    await getStaff({ status: null });
    expect(api).toHaveBeenCalledWith('/api/v1/staff', expect.anything());
  });
});

// ─── Clients With Stats ──────────────────────────────────────────────────────

describe('getClientsWithStats', () => {
  it('calls /api/v1/clients with pagination params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getClientsWithStats({ page: 1, per_page: 20 });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/clients?page=1&per_page=20',
      expect.anything(),
    );
  });

  it('skips undefined and null params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getClientsWithStats({ page: 1, search: undefined, channel: null });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/clients?page=1',
      expect.anything(),
    );
  });

  it('skips empty string params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getClientsWithStats({ page: 1, search: '' });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/clients?page=1',
      expect.anything(),
    );
  });

  // GH #232: ids → repeated `id` query keys (backend ≤100 after dedup)
  it('repeats the id query key for each element of ids', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getClientsWithStats({
      page: 1,
      ids: ['11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222'],
    });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/clients?page=1&id=11111111-1111-1111-1111-111111111111&id=22222222-2222-2222-2222-222222222222',
      expect.anything(),
    );
  });

  it('omits the id key entirely when ids is an empty array', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getClientsWithStats({ page: 1, ids: [] });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/clients?page=1',
      expect.anything(),
    );
  });

  it('omits the id key when ids is undefined', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getClientsWithStats({ page: 1, ids: undefined });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/clients?page=1',
      expect.anything(),
    );
  });
});

// ─── Clients Paged (GH #211: light paginated list for photo typeaheads) ─────

describe('getClientsPaged', () => {
  it('calls /api/v1/clients without query string when no params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getClientsPaged({});
    expect(api).toHaveBeenCalledWith('/api/v1/clients', expect.anything());
  });

  it('serializes q, pagination and status params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 10 });
    await getClientsPaged({ q: 'анна', per_page: 10, page: 1, status: 'active' });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/clients?q=%D0%B0%D0%BD%D0%BD%D0%B0&per_page=10&page=1&status=active',
      expect.anything(),
    );
  });

  it('serializes phone param (GH #221)', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 10 });
    await getClientsPaged({ phone: '999123' });
    expect(api).toHaveBeenCalledWith('/api/v1/clients?phone=999123', expect.anything());
  });

  it('omits undefined and null params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getClientsPaged({ q: undefined, status: undefined, page: undefined });
    expect(api).toHaveBeenCalledWith('/api/v1/clients', expect.anything());
  });

  it('parses the response with ClientListResponseSchema', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getClientsPaged({ status: 'active' });
    expect(api).toHaveBeenCalledWith('/api/v1/clients?status=active', ClientListResponseSchema);
  });
});

// ─── Patch Client ────────────────────────────────────────────────────────────

describe('patchClient', () => {
  it('calls PATCH /api/v1/clients/:id with partial body', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'c-1', name: 'Updated' });
    await patchClient('c-1', { name: 'Updated' });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/clients/c-1',
      expect.anything(),
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ name: 'Updated' }),
      }),
    );
  });

  it('sends only provided fields', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'c-1', phone: '+79991234567' });
    await patchClient('c-1', { phone: '+79991234567' });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/clients/c-1',
      expect.anything(),
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ phone: '+79991234567' }),
      }),
    );
  });
});

// ─── Update Client (GH #201) ────────────────────────────────────────────────

describe('updateClient', () => {
  it('calls PUT /api/v1/clients/:id with full typed body', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'c-1' });
    const payload: ClientUpdate = {
      name: 'Updated', phone: null, email: null,
      channel: 'whatsapp',
    };
    await updateClient('c-1', payload);
    expect(api).toHaveBeenCalledWith(
      '/api/v1/clients/c-1',
      expect.anything(),
      expect.objectContaining({ method: 'PUT', body: JSON.stringify(payload) }),
    );
  });
});

// ─── Payments ───────────────────────────────────────────────────────────────

describe('getPayments', () => {
  it('calls /api/v1/payments without params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getPayments();
    expect(api).toHaveBeenCalledWith('/api/v1/payments', expect.anything());
  });

  it('calls /api/v1/payments with record_id param', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getPayments({ record_id: 'r-1' });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/payments?record_id=r-1',
      expect.anything(),
    );
  });

  it('calls /api/v1/payments with record_id and pagination params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 100 });
    await getPayments({ record_id: 'r-1', per_page: 100 });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/payments?record_id=r-1&per_page=100',
      expect.anything(),
    );
  });
});

describe('getPaymentTotals', () => {
  it('calls /api/v1/payments/totals with repeated record_ids params', async () => {
    vi.mocked(api).mockResolvedValue({ totals: { 'r-1': 4500, 'r-2': 1500 } });
    await getPaymentTotals(['r-1', 'r-2']);
    expect(api).toHaveBeenCalledWith(
      '/api/v1/payments/totals?record_ids=r-1&record_ids=r-2',
      expect.anything(),
    );
  });

  it('calls /api/v1/payments/totals without query string for empty ids', async () => {
    vi.mocked(api).mockResolvedValue({ totals: {} });
    await getPaymentTotals([]);
    expect(api).toHaveBeenCalledWith('/api/v1/payments/totals', expect.anything());
  });

  it('returns the plain record_id -> total map', async () => {
    vi.mocked(api).mockResolvedValue({ totals: { r1: 4500 } });
    const result = await getPaymentTotals(['r1']);
    expect(result).toEqual({ r1: 4500 });
  });
});

// ─── Records CRUD ─────────────────────────────────────────────────────────

describe('createRecord', () => {
  it('calls POST /api/v1/records with the contract body (name-based visit included)', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'r-1' });
    // GH #479 mirror: no record-level status/seats; visits carry
    // name/age/tariff_id (name-based mode) alongside visitor_id-based ones.
    // No `status` key on purpose (#480 §3.2): the backend rejects it with 422
    // (extra="forbid") — record status is derived from visits.
    const data: RecordCreate = {
      activity_id: 'a-1',
      client_id: 'c-1',
      visits: [
        { visitor_id: 'v-1', tariff_id: 't-1', price: 3500 },
        { name: 'Мария', age: 8, tariff_id: 't-kid', price: 2500 },
      ],
    };
    await createRecord(data);
    expect(api).toHaveBeenCalledWith(
      '/api/v1/records',
      expect.anything(),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify(data),
      }),
    );
  });
});

describe('updateRecord', () => {
  it('calls PUT /api/v1/records/:id with the full-replacement body', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'r-1' });
    // GH #479 mirror: own PUT contract — activity_id required, visits
    // replaced wholesale; no status/seats/phone.
    const data: RecordUpdate = {
      activity_id: 'a-1',
      client_id: 'c-1',
      visits: [{ visitor_id: 'v-1', tariff_id: 't-1', price: 3500 }],
    };
    await updateRecord('r-1', data);
    expect(api).toHaveBeenCalledWith(
      '/api/v1/records/r-1',
      expect.anything(),
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify(data),
      }),
    );
  });
});

// dry-run preview (GH #285 rev7): DELETE ?dry_run=true, no body. 204 resolves,
// 409 (dependency tree) is thrown by the client as ApiError with .dependencies.
describe('dryRunDeleteRecord', () => {
  it('calls DELETE /api/v1/records/:id?dry_run=true with no body', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await dryRunDeleteRecord('r-1');
    expect(api).toHaveBeenCalledWith(
      '/api/v1/records/r-1?dry_run=true',
      expect.anything(),
      { method: 'DELETE' },
    );
  });

  it('propagates 409 ApiError with dependency tree (incl. node with items)', async () => {
    const tree = [
      {
        entity: 'visits', auto: false, relation: 'Визит', count: 2, allowed_actions: ['cascade'],
        items: [{ id: 'uuid-visit-1', label: 'Иван — 12.09 10:00' }],
      },
    ];
    const err = new ApiError(409, 'has_dependencies', 'has_dependencies', tree);
    vi.mocked(api).mockRejectedValue(err);
    let caught: unknown;
    try {
      await dryRunDeleteRecord('r-1');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBe(err);
    expect((caught as ApiError).dependencies).toEqual(tree);
    expect((caught as ApiError).dependencies?.[0]?.items?.[0]?.id).toBe('uuid-visit-1');
  });
});

describe('patchRecord', () => {
  it('calls PATCH /api/v1/records/:id with partial body', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'r-1', status: 'waiting' });
    await patchRecord('r-1', { status: 'waiting' });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/records/r-1',
      expect.anything(),
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ status: 'waiting' }),
      }),
    );
  });

  it('sends only provided fields', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'r-1', custom_price: 5000 });
    await patchRecord('r-1', { custom_price: 5000 });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/records/r-1',
      expect.anything(),
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ custom_price: 5000 }),
      }),
    );
  });
});

// ─── Payments CRUD ────────────────────────────────────────────────────────

describe('createPayment', () => {
  it('calls POST /api/v1/payments with body', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'p-1' });
    const data = { record_id: 'r-1', amount: 5000, method: 'card' as const };
    await createPayment(data);
    expect(api).toHaveBeenCalledWith(
      '/api/v1/payments',
      expect.anything(),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify(data),
      }),
    );
  });
});

describe('updatePayment', () => {
  it('calls PUT /api/v1/payments/:id with partial body', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'p-1' });
    await updatePayment('p-1', { amount: 3000 });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/payments/p-1',
      expect.anything(),
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ amount: 3000 }),
      }),
    );
  });
});

// GH #324 (family contract, leaves): the DELETE commit carries the mandatory
// {expected} body — bare DELETE → 422 expected_state_required server-side.
// Default is the leaf-clean snapshot {expected: {}} so existing in-repo
// call sites keep their one-arg signature.
describe('deletePayment', () => {
  it('calls DELETE /api/v1/payments/:id with default body {"expected":{}}', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await deletePayment('p-1');
    expect(api).toHaveBeenCalledWith(
      '/api/v1/payments/p-1',
      expect.anything(),
      expect.objectContaining({
        method: 'DELETE',
        body: JSON.stringify({ expected: {} }),
      }),
    );
  });

  it('passes the explicit expected payload through as the body', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await deletePayment('p-1', { expected: {} });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/payments/p-1',
      expect.anything(),
      expect.objectContaining({
        method: 'DELETE',
        body: JSON.stringify({ expected: {} }),
      }),
    );
  });
});

// ─── Visitors CRUD ────────────────────────────────────────────────────────

describe('createVisitor', () => {
  it('calls POST /api/v1/visitors with body', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'v-1' });
    const data = { client_id: 'c-1', name: 'Маша' };
    await createVisitor(data);
    expect(api).toHaveBeenCalledWith(
      '/api/v1/visitors',
      expect.anything(),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify(data),
      }),
    );
  });
});

describe('updateVisitor', () => {
  it('calls PUT /api/v1/visitors/:id with partial body', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'v-1' });
    await updateVisitor('v-1', { name: 'Мария' });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/visitors/v-1',
      expect.anything(),
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ name: 'Мария' }),
      }),
    );
  });
});

describe('patchVisitor', () => {
  it('calls PATCH /api/v1/visitors/:id with partial body', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'v-1' });
    await patchVisitor('v-1', { name: 'Мария' });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/visitors/v-1',
      expect.anything(),
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ name: 'Мария' }),
      }),
    );
  });
});

// ─── Visitors delete: optional body + dry-run/resolve (GH #324 Task 8,
// mirror of photos/positions) — the bare instant DELETE is GONE (server
// answers 422 expected_state_required); every in-repo commit carries {expected}.

describe('deleteVisitor', () => {
  it('one-arg call sends the leaf-clean body {"expected":{}}', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await deleteVisitor('v-1');
    expect(api).toHaveBeenCalledWith('/api/v1/visitors/v-1', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({ expected: {} }),
    });
  });

  it('payload overload: expected id-sets travel verbatim (visits + visitor_tags)', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await deleteVisitor('v-1', {
      expected: { visits: ['visit-1'], visitor_tags: ['tag-1'] },
    });
    expect(api).toHaveBeenCalledWith('/api/v1/visitors/v-1', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({ expected: { visits: ['visit-1'], visitor_tags: ['tag-1'] } }),
    });
  });
});

describe('dryRunDeleteVisitor', () => {
  it('calls DELETE /api/v1/visitors/:id?dry_run=true with no body', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await dryRunDeleteVisitor('v-1');
    expect(api).toHaveBeenCalledWith(
      '/api/v1/visitors/v-1?dry_run=true',
      expect.anything(),
      { method: 'DELETE' },
    );
  });

  it('propagates 409 ApiError with the visits/visitor_tags dependency tree', async () => {
    const tree = [
      {
        entity: 'visits', auto: false, relation: 'Посещение', count: 2,
        allowed_actions: ['cascade'],
        items: [
          { id: 'uuid-visit-1', label: 'Гуашь, 3500 ₽' },
          { id: 'uuid-visit-2', label: 'Акварель, 2500 ₽' },
        ],
      },
      {
        entity: 'visitor_tags', auto: true, relation: 'Тег', count: 1,
        allowed_actions: ['cascade'],
      },
    ];
    const err = new ApiError(409, 'has_dependencies', 'has_dependencies', tree);
    vi.mocked(api).mockRejectedValue(err);
    let caught: unknown;
    try {
      await dryRunDeleteVisitor('v-1');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBe(err);
    expect((caught as ApiError).dependencies).toEqual(tree);
  });
});

describe('resolveDeleteVisitor', () => {
  it('pure path: body is {"expected":{}} without resolutions key', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await resolveDeleteVisitor('v-1', { expected: {} });
    expect(api).toHaveBeenCalledWith('/api/v1/visitors/v-1', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({ expected: {} }),
    });
  });

  it('with-visits path: sends both expected groups (visits + visitor_tags) and resolutions', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await resolveDeleteVisitor('v-1', {
      resolutions: { visits: 'cascade' },
      expected: { visits: ['uuid-visit-1', 'uuid-visit-2'], visitor_tags: ['uuid-tag-1'] },
    });
    expect(api).toHaveBeenCalledWith('/api/v1/visitors/v-1', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({
        expected: { visits: ['uuid-visit-1', 'uuid-visit-2'], visitor_tags: ['uuid-tag-1'] },
        resolutions: { visits: 'cascade' },
      }),
    });
  });
});

// ─── Client Phone Lookup (GH #212: /clients/search → /clients/get) ──────────

describe('getClientByPhone', () => {
  it('calls GET /api/v1/clients/get with encoded phone', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'c-1', phone: '+79991234567' });
    await getClientByPhone('+79991234567');
    expect(api).toHaveBeenCalledWith(
      '/api/v1/clients/get?phone=%2B79991234567',
      expect.anything(),
    );
  });

  it('propagates 404 as ApiError (CLIENT_NOT_FOUND, not swallowed)', async () => {
    // Mirror of the client.test.ts:23-35 extraction pattern: the booking
    // forms branch on the rejection falling into the create flow.
    vi.mocked(api).mockRejectedValue(
      new ApiError(404, 'Client not found', 'CLIENT_NOT_FOUND'),
    );
    let caught: unknown;
    try {
      await getClientByPhone('+00000000000');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ApiError);
    const err = caught as ApiError;
    expect(err.status).toBe(404);
    expect(err.code).toBe('CLIENT_NOT_FOUND');
    expect(err.message).toBe('Client not found');
  });
});

// ─── Client By ID (GH #213: per-id fetch for ClientQuickCard/modals) ────────

describe('getClientById', () => {
  it('calls GET /api/v1/clients/:id with the canonical client schema', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'c-1', name: 'Иван Петров' });
    const result = await getClientById('c-1');
    expect(api).toHaveBeenCalledWith('/api/v1/clients/c-1', ClientResponseSchema);
    expect(result).toEqual({ id: 'c-1', name: 'Иван Петров' });
  });

  it('propagates 404 as ApiError (CLIENT_NOT_FOUND)', async () => {
    vi.mocked(api).mockRejectedValue(
      new ApiError(404, 'Client not found', 'CLIENT_NOT_FOUND'),
    );
    let caught: unknown;
    try {
      await getClientById('missing-id');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).status).toBe(404);
  });
});

// ─── Visit Status ─────────────────────────────────────────────────────────

describe('updateVisitStatus', () => {
  it('calls PUT /api/v1/visits/:id/status with body', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'vis-1', status: 'visited' });
    await updateVisitStatus('vis-1', 'visited');
    expect(api).toHaveBeenCalledWith(
      '/api/v1/visits/vis-1/status',
      expect.anything(),
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ status: 'visited' }),
      }),
    );
  });
});

// GH #324 (family contract, leaves): the DELETE commit carries the mandatory
// {expected} body — bare DELETE → 422 expected_state_required server-side.
// Default is the leaf-clean snapshot {expected: {}} so existing in-repo
// call sites keep their one-arg signature.
describe('deleteVisit', () => {
  it('calls DELETE /api/v1/visits/:id with default body {"expected":{}}', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await deleteVisit('v-1');
    expect(api).toHaveBeenCalledWith(
      '/api/v1/visits/v-1',
      expect.anything(),
      expect.objectContaining({
        method: 'DELETE',
        body: JSON.stringify({ expected: {} }),
      }),
    );
  });

  it('passes the explicit expected payload through as the body', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await deleteVisit('v-1', { expected: {} });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/visits/v-1',
      expect.anything(),
      expect.objectContaining({
        method: 'DELETE',
        body: JSON.stringify({ expected: {} }),
      }),
    );
  });
});

// ─── Tags ──────────────────────────────────────────────────────────────────

describe('getTags', () => {
  it('calls /api/v1/tags without params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getTags();
    expect(api).toHaveBeenCalledWith('/api/v1/tags', expect.anything());
  });

  it('calls /api/v1/tags with pagination params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 100 });
    await getTags({ per_page: 100 });
    expect(api).toHaveBeenCalledWith('/api/v1/tags?per_page=100', expect.anything());
  });
});

// ─── Services CRUD ─────────────────────────────────────────────────────────

describe('createService', () => {
  it('calls POST /api/v1/services with body', async () => {
    vi.mocked(api).mockResolvedValue({ id: 's-1' });
    const data: z.input<typeof ServiceCreateSchema> = {
      title: 'Рисование',
      duration: 90,
      specialty_id: '5f8a1c2d-000a-4000-8000-00000000000a', // GH #599: required reference
    };
    await createService(data);
    expect(api).toHaveBeenCalledWith(
      '/api/v1/services',
      expect.anything(),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify(data),
      }),
    );
  });
});

describe('updateService', () => {
  it('calls PUT /api/v1/services/:id with full body', async () => {
    vi.mocked(api).mockResolvedValue({ id: 's-1' });
    const payload: ServiceUpdate = {
      title: 'Обновлённое',
      description: '',
      image_url: '',
      specialty_id: '5f8a1c2d-000a-4000-8000-00000000000a',
      min_age: 0,
      max_age: 18,
      duration: 60,
      record_info: '',
      is_public: true,
      tariffs: [],
      tag_ids: [],
      materials: [],
    };
    await updateService('s-1', payload);
    expect(api).toHaveBeenCalledWith(
      '/api/v1/services/s-1',
      expect.anything(),
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify(payload),
      }),
    );
  });
});

// ─── Locations CRUD ────────────────────────────────────────────────────────

describe('createLocation', () => {
  it('calls POST /api/v1/locations with body', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'l-1' });
    const data: z.input<typeof LocationCreateSchema> = { title: 'Новая студия', capacity: 20 };
    await createLocation(data);
    expect(api).toHaveBeenCalledWith(
      '/api/v1/locations',
      expect.anything(),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify(data),
      }),
    );
  });
});

describe('updateLocation', () => {
  it('calls PUT /api/v1/locations/:id with full body', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'l-1' });
    const payload: LocationUpdate = {
      title: 'Обновлённая',
      short_title: '',
      address: '',
      description: '',
      payment: '',
      capacity: 10,
      yandex_map_url: '',
      review_url: '',
      record_info: '',
      image_url: '',
      location_hint: '',
      // GH #601: the canonical PUT always carries the current flag value.
      is_public: true,
      tag_ids: [],
    };
    await updateLocation('l-1', payload);
    expect(api).toHaveBeenCalledWith(
      '/api/v1/locations/l-1',
      expect.anything(),
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify(payload),
      }),
    );
  });
});

describe('patchLocation', () => {
  it('calls PATCH /api/v1/locations/:id with partial body', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'l-1' });
    await patchLocation('l-1', { title: 'Обновлённая' });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/locations/l-1',
      expect.anything(),
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ title: 'Обновлённая' }),
      }),
    );
  });
});

describe('patchMaterial', () => {
  it('calls PATCH /api/v1/materials/:id with partial body', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'mat-1' });
    await patchMaterial('mat-1', { title: 'Новая глина' });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/materials/mat-1',
      expect.anything(),
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ title: 'Новая глина' }),
      }),
    );
  });
});

describe('patchService', () => {
  it('calls PATCH /api/v1/services/:id with partial body', async () => {
    vi.mocked(api).mockResolvedValue({ id: 's-1' });
    await patchService('s-1', { title: 'Новое название' });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/services/s-1',
      expect.anything(),
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ title: 'Новое название' }),
      }),
    );
  });
});

describe('patchUserSettings', () => {
  it('calls PATCH /api/v1/my/:branch/settings without user_id (session-derived, GH #247 §3.8)', async () => {
    vi.mocked(api).mockResolvedValue({ user_id: 'u-1' });
    await patchUserSettings('admin', { language: 'en' });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/my/admin/settings',
      expect.anything(),
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ language: 'en' }),
      }),
    );
  });

  it('rides the master branch equally (same account, same rows — #584 §4.4)', async () => {
    vi.mocked(api).mockResolvedValue({ user_id: 'u-1' });
    await patchUserSettings('master', { language: 'en' });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/my/master/settings',
      expect.anything(),
      expect.objectContaining({ method: 'PATCH' }),
    );
  });
});

describe('getUserSettings', () => {
  it('calls GET /api/v1/my/:branch/settings without user_id (session-derived, GH #247 §3.8)', async () => {
    vi.mocked(api).mockResolvedValue({ user_id: 'u-1' });
    await getUserSettings('master');
    expect(api).toHaveBeenCalledWith('/api/v1/my/master/settings', expect.anything());
  });
});

describe('updateUserSettings', () => {
  it('calls PUT /api/v1/my/:branch/settings without user_id (session-derived, GH #247 §3.8)', async () => {
    vi.mocked(api).mockResolvedValue({ user_id: 'u-1' });
    await updateUserSettings('admin', { theme: 'dark' });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/my/admin/settings',
      expect.anything(),
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ theme: 'dark' }),
      }),
    );
  });
});

// GH #319 §5.6: the POST-create fallback is gone from the frontend and
// deleteUserSettings never had consumers — both client methods are removed.
// Server endpoints stay full CRUD.
describe('user-settings removed client methods (GH #319)', () => {
  it('no longer exports createUserSettings', () => {
    expect('createUserSettings' in endpointsModule).toBe(false);
  });

  it('no longer exports deleteUserSettings', () => {
    expect('deleteUserSettings' in endpointsModule).toBe(false);
  });
});

// GH #345: the bare deleteX methods for staff/client/service/location/material
// are gone — the server answers 422 expected_state_required to a bare DELETE,
// so every consumer goes through the dryRunDeleteX/resolveDeleteX conveyor.
// Server endpoints keep the full contract.
describe('removed bare deleteX client methods (GH #345)', () => {
  it.each(['deleteStaff', 'deleteClient', 'deleteService', 'deleteLocation', 'deleteMaterial'])(
    'no longer exports %s',
    (name) => {
      expect(name in endpointsModule).toBe(false);
    },
  );
});

// #584 §4.5/§5: /auth/me is deleted and the flat /my profile surface moved
// to the staff branches — getMe/getMyProfile/updateMyProfile/uploadPortrait
// are replaced by getMyWhoami → getMyStaffProfile/updateMyStaffProfile/
// uploadAvatar (branch forms). No client methods for /my/client/settings:
// they arrive together with a consumer (spec §4.4).
describe('removed methods (#584: /my-namespace)', () => {
  it.each(['getMe', 'getMyProfile', 'updateMyProfile', 'uploadPortrait'])(
    'no longer exports %s',
    (name) => {
      expect(name in endpointsModule).toBe(false);
    },
  );
});

// ─── Auth (GH #247 spec §3.6/§4.1) ───────────────────────────────────────────

describe('login', () => {
  it('calls POST /api/v1/auth/login with phone and password', async () => {
    vi.mocked(api).mockResolvedValue({
      user: { id: 'u-1', phone: '+79990000001', role: 'admin', master_id: null, email: null },
      permissions: ['*'],
    });
    await login('+79990000001', 'secret123');
    expect(api).toHaveBeenCalledWith(
      '/api/v1/auth/login',
      expect.anything(),
      {
        method: 'POST',
        body: JSON.stringify({ phone: '+79990000001', password: 'secret123' }),
      },
    );
  });
});

describe('logout', () => {
  it('calls POST /api/v1/auth/logout', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await logout();
    expect(api).toHaveBeenCalledWith(
      '/api/v1/auth/logout',
      expect.anything(),
      { method: 'POST' },
    );
  });
});

describe('getMyWhoami (#584 §4.1)', () => {
  it('calls GET /api/v1/my and returns the parsed whoami', async () => {
    const whoami = { id: 'u-1', phone: '+79990000001', email: null, roles: ['admin'] };
    vi.mocked(api).mockResolvedValue(whoami);
    await expect(getMyWhoami()).resolves.toEqual(whoami);
    expect(api).toHaveBeenCalledWith('/api/v1/my', expect.anything());
  });

  it('resolves a 401 to null (guest bootstrap contract, as getMe did)', async () => {
    vi.mocked(api).mockRejectedValue(new ApiError(401, 'No session', 'AUTH_UNAUTHORIZED'));
    await expect(getMyWhoami()).resolves.toBeNull();
  });

  it('rethrows non-401 ApiErrors', async () => {
    vi.mocked(api).mockRejectedValue(new ApiError(500, 'Server error'));
    await expect(getMyWhoami()).rejects.toThrow(ApiError);
  });
});

// ─── Staff branches (#584 spec §4.3 — static /my/{master|admin} prefixes) ──

describe('getMyStaffProfile', () => {
  it('calls GET /api/v1/my/:branch', async () => {
    vi.mocked(api).mockResolvedValue({ role: 'admin', has_staff: false, has_master: false });
    await getMyStaffProfile('master');
    expect(api).toHaveBeenCalledWith('/api/v1/my/master', expect.anything());
  });

  it('rides the admin branch equally (same handlers, two static prefixes)', async () => {
    vi.mocked(api).mockResolvedValue({ role: 'admin', has_staff: false, has_master: false });
    await getMyStaffProfile('admin');
    expect(api).toHaveBeenCalledWith('/api/v1/my/admin', expect.anything());
  });
});

describe('updateMyStaffProfile', () => {
  it('calls PUT /api/v1/my/:branch with the JSON body', async () => {
    vi.mocked(api).mockResolvedValue({ role: 'admin', has_staff: false, has_master: false });
    await updateMyStaffProfile('master', { patronymic: 'Сергеевна' });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/my/master',
      expect.anything(),
      {
        method: 'PUT',
        body: JSON.stringify({ patronymic: 'Сергеевна' }),
      },
    );
  });
});

describe('uploadAvatar', () => {
  it('calls POST /api/v1/my/:branch/avatar with multipart FormData (field "file")', async () => {
    vi.mocked(api).mockResolvedValue({ avatar_url: '/api/v1/files/avatar/x.png' });
    const file = new File([new Uint8Array([1, 2, 3])], 'portrait.png', { type: 'image/png' });
    await uploadAvatar('master', file);
    expect(api).toHaveBeenCalledWith(
      '/api/v1/my/master/avatar',
      expect.anything(),
      expect.objectContaining({
        method: 'POST',
        body: expect.any(FormData),
      }),
    );
    const [, , init] = vi.mocked(api).mock.calls[0] as unknown as [string, unknown, RequestInit];
    const body = init.body as FormData;
    expect(body.get('file')).toBe(file);
  });
});

describe('changePassword', () => {
  it('calls POST /api/v1/auth/change-password with the pair', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await changePassword({ current_password: 'old123', new_password: 'new456' });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/auth/change-password',
      expect.anything(),
      {
        method: 'POST',
        body: JSON.stringify({ current_password: 'old123', new_password: 'new456' }),
      },
    );
  });
});

// ─── Web-client auth & booking (GH #499 spec §4.2/§4.3/§5) ─────────────────

describe('requestOtpCode', () => {
  it('calls POST /api/v1/auth/otp/request with {phone}', async () => {
    vi.mocked(api).mockResolvedValue({});
    await requestOtpCode('+79991234567');
    expect(api).toHaveBeenCalledWith(
      '/api/v1/auth/otp/request',
      expect.anything(),
      {
        method: 'POST',
        body: JSON.stringify({ phone: '+79991234567' }),
      },
    );
  });
});

describe('verifyOtpCode', () => {
  it('calls POST /api/v1/auth/otp/verify with {phone, code}', async () => {
    vi.mocked(api).mockResolvedValue({ phone: '+79991234567', name: null });
    await verifyOtpCode('+79991234567', '123456');
    expect(api).toHaveBeenCalledWith(
      '/api/v1/auth/otp/verify',
      expect.anything(),
      {
        method: 'POST',
        body: JSON.stringify({ phone: '+79991234567', code: '123456' }),
      },
    );
  });
});

// ─── Client auth method registry & callcheck (GH #593 spec §Эндпоинты) ─────

describe('getAuthMethods', () => {
  it('calls GET /api/v1/auth/methods', async () => {
    vi.mocked(api).mockResolvedValue([
      { id: 'sms_otp', available: true },
      { id: 'call', available: false },
    ]);
    const methods = await getAuthMethods();
    expect(api).toHaveBeenCalledWith('/api/v1/auth/methods', expect.anything());
    expect(methods).toEqual([
      { id: 'sms_otp', available: true },
      { id: 'call', available: false },
    ]);
  });
});

describe('initiateCallAuth', () => {
  it('calls POST /api/v1/auth/call/initiate with {phone}', async () => {
    vi.mocked(api).mockResolvedValue({
      handle: 'raw-handle',
      call: {
        phone: '+79995552255',
        pretty: '+7 999 555-22-55',
        expires_at: '2026-11-11T12:05:00Z',
      },
    });
    await initiateCallAuth('+79991234567');
    expect(api).toHaveBeenCalledWith(
      '/api/v1/auth/call/initiate',
      expect.anything(),
      {
        method: 'POST',
        body: JSON.stringify({ phone: '+79991234567' }),
      },
    );
  });

  it('resolves the empty 202 (silent staff skip) as-is', async () => {
    vi.mocked(api).mockResolvedValue({});
    const res = await initiateCallAuth('+79991234567');
    expect(res).toEqual({});
  });
});

describe('callAuthStatus', () => {
  it('calls POST /api/v1/auth/call/status with {handle}', async () => {
    vi.mocked(api).mockResolvedValue({ status: 'waiting' });
    const res = await callAuthStatus('raw-handle');
    expect(api).toHaveBeenCalledWith(
      '/api/v1/auth/call/status',
      expect.anything(),
      {
        method: 'POST',
        body: JSON.stringify({ handle: 'raw-handle' }),
      },
    );
    expect(res).toEqual({ status: 'waiting' });
  });
});

describe('getMyClient', () => {
  it('calls GET /api/v1/my/client', async () => {
    vi.mocked(api).mockResolvedValue({ phone: '+79991234567', name: 'Иван Петров' });
    await getMyClient();
    expect(api).toHaveBeenCalledWith('/api/v1/my/client', expect.anything());
  });
});

describe('updateMyClient (GH #759 — PUT /api/v1/my/client)', () => {
  it('calls PUT /api/v1/my/client with {name} and parses MyClientSchema', async () => {
    vi.mocked(api).mockResolvedValue({ phone: '+79991234567', name: 'Максим' });
    const res = await updateMyClient({ name: 'Максим' });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/my/client',
      expect.anything(),
      {
        method: 'PUT',
        body: JSON.stringify({ name: 'Максим' }),
      },
    );
    expect(res).toEqual({ phone: '+79991234567', name: 'Максим' });
  });

  it('passes the stub-read null answer through', async () => {
    vi.mocked(api).mockResolvedValue({ phone: '+79991234567', name: null });
    const res = await updateMyClient({ name: 'Гость' });
    expect(res.name).toBeNull();
  });
});

describe('createMyRecord', () => {
  it('calls POST /api/v1/my/client/records with the booking body (#584 §4.2)', async () => {
    vi.mocked(api).mockResolvedValue({
      id: 'r-1',
      activity_id: 'a-1',
      start: '2026-10-25T12:00:00',
      comment: null,
      visits: [{ name: null, age: null, tariff_id: null, price: 0 }],
    });
    await createMyRecord({
      activity_id: 'a-1',
      phone: '+79991234567',
      visits: [{ name: 'Мария', age: 30, tariff_id: 't-1' }],
    });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/my/client/records',
      expect.anything(),
      {
        method: 'POST',
        body: JSON.stringify({
          activity_id: 'a-1',
          phone: '+79991234567',
          visits: [{ name: 'Мария', age: 30, tariff_id: 't-1' }],
        }),
      },
    );
  });
});

// ─── Client cabinet read (GH #513 — the three «my» lists) ──────────────────

describe('listMyRecords', () => {
  it('calls GET /api/v1/my/client/records without params (#584 §4.2)', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await listMyRecords();
    expect(api).toHaveBeenCalledWith('/api/v1/my/client/records', MyRecordListResponseSchema);
  });

  it('serializes pagination params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 3, per_page: 50 });
    await listMyRecords({ page: 3, per_page: 50 });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/my/client/records?page=3&per_page=50',
      MyRecordListResponseSchema,
    );
  });

  it('serializes the machine ?id= narrowing as repeated query keys (#232)', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 2, page: 1, per_page: 20 });
    await listMyRecords({ id: ['r-1', 'r-2'] });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/my/client/records?id=r-1&id=r-2',
      MyRecordListResponseSchema,
    );
  });
});

describe('listMyPhotos', () => {
  it('calls GET /api/v1/my/client/photos without params (#584 §4.2)', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await listMyPhotos();
    expect(api).toHaveBeenCalledWith('/api/v1/my/client/photos', MyPhotoListResponseSchema);
  });

  it('serializes pagination params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 2, per_page: 100 });
    await listMyPhotos({ page: 2, per_page: 100 });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/my/client/photos?page=2&per_page=100',
      MyPhotoListResponseSchema,
    );
  });

  it('serializes the machine ?id= narrowing as repeated query keys (#232)', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 1, page: 1, per_page: 20 });
    await listMyPhotos({ id: ['p-1'] });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/my/client/photos?id=p-1',
      MyPhotoListResponseSchema,
    );
  });
});

describe('listMyPayments', () => {
  it('calls GET /api/v1/my/client/payments without params (#584 §4.2)', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await listMyPayments();
    expect(api).toHaveBeenCalledWith('/api/v1/my/client/payments', MyPaymentListResponseSchema);
  });

  it('serializes pagination params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 2, per_page: 50 });
    await listMyPayments({ page: 2, per_page: 50 });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/my/client/payments?page=2&per_page=50',
      MyPaymentListResponseSchema,
    );
  });

  it('serializes the machine ?id= narrowing as repeated query keys (#232)', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 2, page: 1, per_page: 20 });
    await listMyPayments({ id: ['pay-1', 'pay-2'] });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/my/client/payments?id=pay-1&id=pay-2',
      MyPaymentListResponseSchema,
    );
  });
});

// ─── Users vertical (#348 spec §5 — admin-side account ops) ────────────────

describe('patchUser', () => {
  it('calls PATCH /api/v1/users/:id with a strict {phone} body', async () => {
    vi.mocked(api).mockResolvedValue({
      id: 'u-1',
      phone: '+79995556678',
      role: 'master',
      staff_id: 'st-1',
      password_is_set: false,
      is_active: true,
    });
    await patchUser('u-1', { phone: '+79995556678' });
    expect(api).toHaveBeenCalledWith('/api/v1/users/u-1', expect.anything(), {
      method: 'PATCH',
      body: JSON.stringify({ phone: '+79995556678' }),
    });
  });
});

describe('issuePasswordLink', () => {
  it('calls POST /api/v1/users/:id/password-link with no body', async () => {
    vi.mocked(api).mockResolvedValue({
      token: 'raw-token-shown-once',
      expires_at: '2026-09-28T10:00:00Z',
    });
    const result = await issuePasswordLink('u-1');
    expect(api).toHaveBeenCalledWith(
      '/api/v1/users/u-1/password-link',
      expect.anything(),
      { method: 'POST' },
    );
    expect(result.token).toBe('raw-token-shown-once');
    expect(result.expires_at).toBe('2026-09-28T10:00:00Z');
  });
});

describe('validatePasswordSetup', () => {
  it('calls POST /api/v1/auth/password-setup/validate with {token}', async () => {
    vi.mocked(api).mockResolvedValue({ ok: true });
    const result = await validatePasswordSetup('raw-token-abc');
    expect(api).toHaveBeenCalledWith(
      '/api/v1/auth/password-setup/validate',
      expect.anything(),
      {
        method: 'POST',
        body: JSON.stringify({ token: 'raw-token-abc' }),
      },
    );
    expect(result.ok).toBe(true);
  });

  it('propagates the 422 PASSWORD_LINK_INVALID ApiError (screen chooser)', async () => {
    vi.mocked(api).mockRejectedValue(
      new ApiError(422, 'Ссылка недействительна или истекла', 'PASSWORD_LINK_INVALID'),
    );
    await expect(validatePasswordSetup('stale-token')).rejects.toMatchObject({
      status: 422,
      code: 'PASSWORD_LINK_INVALID',
    });
  });
});

describe('passwordSetup', () => {
  it('calls POST /api/v1/auth/password-setup with {token, password}', async () => {
    vi.mocked(api).mockResolvedValue(undefined); // 204 No Content
    await passwordSetup('raw-token-abc', 'new-strong-pass');
    expect(api).toHaveBeenCalledWith(
      '/api/v1/auth/password-setup',
      expect.anything(),
      {
        method: 'POST',
        body: JSON.stringify({ token: 'raw-token-abc', password: 'new-strong-pass' }),
      },
    );
  });

  it('propagates the 422 PASSWORD_POLICY ApiError (inline error source)', async () => {
    vi.mocked(api).mockRejectedValue(
      new ApiError(422, 'Пароль: от 8 до 64 символов, пробелы по краям обрезаются', 'PASSWORD_POLICY'),
    );
    await expect(passwordSetup('raw-token-abc', 'short')).rejects.toMatchObject({
      status: 422,
      code: 'PASSWORD_POLICY',
    });
  });
});

describe('getTag', () => {
  it('calls /api/v1/tags/:id with tag schema', async () => {
    vi.mocked(api).mockResolvedValue({ id: 't-1', title: 'VIP' });
    await getTag('t-1');
    expect(api).toHaveBeenCalledWith('/api/v1/tags/t-1', expect.anything());
  });
});

describe('getVisitors', () => {
  it('calls /api/v1/visitors without params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getVisitors();
    expect(api).toHaveBeenCalledWith('/api/v1/visitors', expect.anything());
  });

  it('calls /api/v1/visitors with pagination params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 100 });
    await getVisitors({ per_page: 100 });
    expect(api).toHaveBeenCalledWith('/api/v1/visitors?per_page=100', expect.anything());
  });
});

// ─── Archive / restore / resolveDelete (GH #207) ────────────────────────────

describe('resolveDeleteStaff', () => {
  it('calls DELETE /api/v1/staff/:id with resolutions body (execute path)', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await resolveDeleteStaff('st-1', {});
    expect(api).toHaveBeenCalledWith('/api/v1/staff/st-1', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({ resolutions: {} }),
    });
  });

  // GH #345: staff commit is {expected: {}} (activities are blocked, §4.4) —
  // pure path sends only expected, no resolutions key.
  it('GH #345 pure path: body is {"expected": …} without resolutions key', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await resolveDeleteStaff('st-1', { expected: { activities: [] } });
    expect(api).toHaveBeenCalledWith('/api/v1/staff/st-1', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({ expected: { activities: [] } }),
    });
  });
});

describe('archiveLocation', () => {
  it('calls POST /api/v1/locations/:id/archive and returns the parsed entity', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'l-1', archived: true });
    const result = await archiveLocation('l-1');
    expect(api).toHaveBeenCalledWith('/api/v1/locations/l-1/archive', expect.anything(), {
      method: 'POST',
    });
    expect(result).toEqual({ id: 'l-1', archived: true });
  });
});

describe('restoreLocation', () => {
  it('calls POST /api/v1/locations/:id/restore and returns the parsed entity', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'l-1', archived: false });
    const result = await restoreLocation('l-1');
    expect(api).toHaveBeenCalledWith('/api/v1/locations/l-1/restore', expect.anything(), {
      method: 'POST',
    });
    expect(result).toEqual({ id: 'l-1', archived: false });
  });
});

describe('resolveDeleteLocation', () => {
  it('calls DELETE /api/v1/locations/:id with resolutions body (execute path)', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await resolveDeleteLocation('l-1', {});
    expect(api).toHaveBeenCalledWith('/api/v1/locations/l-1', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({ resolutions: {} }),
    });
  });

  // GH #345: location commit is {expected: {}} — same all-auto shape as staff.
  it('GH #345 pure path: body is {"expected": …} without resolutions key', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await resolveDeleteLocation('l-1', { expected: {} });
    expect(api).toHaveBeenCalledWith('/api/v1/locations/l-1', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({ expected: {} }),
    });
  });
});

describe('archiveService', () => {
  it('calls POST /api/v1/services/:id/archive and returns the parsed entity', async () => {
    vi.mocked(api).mockResolvedValue({ id: 's-1', archived: true });
    const result = await archiveService('s-1');
    expect(api).toHaveBeenCalledWith('/api/v1/services/s-1/archive', expect.anything(), {
      method: 'POST',
    });
    expect(result).toEqual({ id: 's-1', archived: true });
  });
});

describe('restoreService', () => {
  it('calls POST /api/v1/services/:id/restore and returns the parsed entity', async () => {
    vi.mocked(api).mockResolvedValue({ id: 's-1', archived: false });
    const result = await restoreService('s-1');
    expect(api).toHaveBeenCalledWith('/api/v1/services/s-1/restore', expect.anything(), {
      method: 'POST',
    });
    expect(result).toEqual({ id: 's-1', archived: false });
  });
});

describe('resolveDeleteService', () => {
  it('calls DELETE /api/v1/services/:id with resolutions body (execute path)', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await resolveDeleteService('s-1', {});
    expect(api).toHaveBeenCalledWith('/api/v1/services/s-1', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({ resolutions: {} }),
    });
  });

  // GH #345: service commit is {expected: {}} — same all-auto shape as staff.
  it('GH #345 pure path: body is {"expected": …} without resolutions key', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await resolveDeleteService('s-1', { expected: {} });
    expect(api).toHaveBeenCalledWith('/api/v1/services/s-1', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({ expected: {} }),
    });
  });
});

describe('archiveMaterial', () => {
  it('calls POST /api/v1/materials/:id/archive and returns the parsed entity', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'mat-1', archived: true });
    const result = await archiveMaterial('mat-1');
    expect(api).toHaveBeenCalledWith('/api/v1/materials/mat-1/archive', expect.anything(), {
      method: 'POST',
    });
    expect(result).toEqual({ id: 'mat-1', archived: true });
  });
});

describe('restoreMaterial', () => {
  it('calls POST /api/v1/materials/:id/restore and returns the parsed entity', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'mat-1', archived: false });
    const result = await restoreMaterial('mat-1');
    expect(api).toHaveBeenCalledWith('/api/v1/materials/mat-1/restore', expect.anything(), {
      method: 'POST',
    });
    expect(result).toEqual({ id: 'mat-1', archived: false });
  });
});

describe('resolveDeleteMaterial', () => {
  it('calls DELETE /api/v1/materials/:id with resolutions body (execute path)', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await resolveDeleteMaterial('mat-1', {});
    expect(api).toHaveBeenCalledWith('/api/v1/materials/mat-1', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({ resolutions: {} }),
    });
  });

  // GH #345: material commit is {expected: {}} — no non-auto deps at all.
  it('GH #345 pure path: body is {"expected": …} without resolutions key', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await resolveDeleteMaterial('mat-1', { expected: {} });
    expect(api).toHaveBeenCalledWith('/api/v1/materials/mat-1', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({ expected: {} }),
    });
  });
});

describe('archiveClient', () => {
  it('calls POST /api/v1/clients/:id/archive and returns the parsed entity', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'c-1', archived: true });
    const result = await archiveClient('c-1');
    expect(api).toHaveBeenCalledWith('/api/v1/clients/c-1/archive', expect.anything(), {
      method: 'POST',
    });
    expect(result).toEqual({ id: 'c-1', archived: true });
  });
});

describe('restoreClient', () => {
  it('calls POST /api/v1/clients/:id/restore and returns the parsed entity', async () => {
    vi.mocked(api).mockResolvedValue({ id: 'c-1', archived: false });
    const result = await restoreClient('c-1');
    expect(api).toHaveBeenCalledWith('/api/v1/clients/c-1/restore', expect.anything(), {
      method: 'POST',
    });
    expect(result).toEqual({ id: 'c-1', archived: false });
  });
});

describe('resolveDeleteClient', () => {
  it('calls DELETE /api/v1/clients/:id with resolutions body (execute path, NOT POST)', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await resolveDeleteClient('c-1', { records: 'nullify', visitors: 'cascade' });
    expect(api).toHaveBeenCalledWith('/api/v1/clients/c-1', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({ resolutions: { records: 'nullify', visitors: 'cascade' } }),
    });
  });

  // GH #345: client is the only entity with a resolvable commit — both
  // expected and resolutions together, mirroring resolveDeleteTag.
  it('GH #345 sends both expected and resolutions when provided', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await resolveDeleteClient('c-1', {
      resolutions: { records: 'nullify', visitors: 'cascade' },
      expected: { records: ['uuid-r1', 'uuid-r2'], visitors: ['uuid-v1'] },
    });
    expect(api).toHaveBeenCalledWith('/api/v1/clients/c-1', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({
        expected: { records: ['uuid-r1', 'uuid-r2'], visitors: ['uuid-v1'] },
        resolutions: { records: 'nullify', visitors: 'cascade' },
      }),
    });
  });

  it('GH #345 pure path: body is {"expected": …} without resolutions key', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await resolveDeleteClient('c-1', { expected: {} });
    expect(api).toHaveBeenCalledWith('/api/v1/clients/c-1', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({ expected: {} }),
    });
  });
});

// ─── Dry-run previews for the 5 dictionary/client entities (GH #345,
// mirror of dryRunDeleteRecord GH #285 rev7 / dryRunDeleteTag GH #318) ──────

// DELETE ?dry_run=true, no body. 204 resolves, 409 dependency tree is thrown
// by the client as ApiError with .dependencies.
describe('dryRunDeleteStaff', () => {
  it('calls DELETE /api/v1/staff/:id?dry_run=true with no body', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await dryRunDeleteStaff('st-1');
    expect(api).toHaveBeenCalledWith(
      '/api/v1/staff/st-1?dry_run=true',
      expect.anything(),
      { method: 'DELETE' },
    );
  });

  it('propagates 409 ApiError with dependency tree', async () => {
    const tree = [
      { entity: 'activities', auto: false, relation: 'Занятия', count: 3, allowed_actions: [] },
    ];
    const err = new ApiError(409, 'has_dependencies', 'has_dependencies', tree);
    vi.mocked(api).mockRejectedValue(err);
    let caught: unknown;
    try {
      await dryRunDeleteStaff('st-1');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBe(err);
    expect((caught as ApiError).dependencies).toEqual(tree);
  });
});

describe('dryRunDeleteClient', () => {
  it('calls DELETE /api/v1/clients/:id?dry_run=true with no body', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await dryRunDeleteClient('c-1');
    expect(api).toHaveBeenCalledWith(
      '/api/v1/clients/c-1?dry_run=true',
      expect.anything(),
      { method: 'DELETE' },
    );
  });

  it('propagates 409 ApiError with dependency tree (incl. node with items)', async () => {
    const tree = [
      {
        entity: 'visitors', auto: false, relation: 'Посетитель', count: 1, allowed_actions: ['cascade'],
        items: [{ id: 'uuid-visitor-1', label: 'Иван' }],
      },
    ];
    const err = new ApiError(409, 'has_dependencies', 'has_dependencies', tree);
    vi.mocked(api).mockRejectedValue(err);
    let caught: unknown;
    try {
      await dryRunDeleteClient('c-1');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBe(err);
    expect((caught as ApiError).dependencies?.[0]?.items?.[0]?.id).toBe('uuid-visitor-1');
  });
});

describe('dryRunDeleteService', () => {
  it('calls DELETE /api/v1/services/:id?dry_run=true with no body', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await dryRunDeleteService('s-1');
    expect(api).toHaveBeenCalledWith(
      '/api/v1/services/s-1?dry_run=true',
      expect.anything(),
      { method: 'DELETE' },
    );
  });
});

describe('dryRunDeleteLocation', () => {
  it('calls DELETE /api/v1/locations/:id?dry_run=true with no body', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await dryRunDeleteLocation('l-1');
    expect(api).toHaveBeenCalledWith(
      '/api/v1/locations/l-1?dry_run=true',
      expect.anything(),
      { method: 'DELETE' },
    );
  });
});

describe('dryRunDeleteMaterial', () => {
  it('calls DELETE /api/v1/materials/:id?dry_run=true with no body', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await dryRunDeleteMaterial('mat-1');
    expect(api).toHaveBeenCalledWith(
      '/api/v1/materials/mat-1?dry_run=true',
      expect.anything(),
      { method: 'DELETE' },
    );
  });
});

// GH #285 rev7: `expected` (id-множества, uuid strings) обязателен — контракт
// «каждое удаление несёт состояние». resolutions остаётся опциональным.
describe('resolveDeleteRecord', () => {
  it('pure path: body is {"expected": {}} without resolutions key', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await resolveDeleteRecord('r-1', { expected: {} });
    expect(api).toHaveBeenCalledWith('/api/v1/records/r-1', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({ expected: {} }),
    });
  });

  it('sends both expected and resolutions when provided', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await resolveDeleteRecord('r-1', {
      resolutions: { visits: 'cascade' },
      expected: { visits: ['uuid-1', 'uuid-2'] },
    });
    expect(api).toHaveBeenCalledWith('/api/v1/records/r-1', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({
        expected: { visits: ['uuid-1', 'uuid-2'] },
        resolutions: { visits: 'cascade' },
      }),
    });
  });
});

// ─── Tags delete: dry-run + resolve (GH #318, mirror of records GH #285 rev7) ─

// dry-run preview: DELETE ?dry_run=true, no body. 204 resolves, 409 dependency
// tree is thrown by the client as ApiError with .dependencies.
describe('dryRunDeleteTag', () => {
  it('calls DELETE /api/v1/tags/:id?dry_run=true with no body', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await dryRunDeleteTag('t-1');
    expect(api).toHaveBeenCalledWith(
      '/api/v1/tags/t-1?dry_run=true',
      expect.anything(),
      { method: 'DELETE' },
    );
  });

  it('propagates 409 ApiError with dependency tree (incl. node with items)', async () => {
    const tree = [
      {
        entity: 'records', auto: false, relation: 'Запись', count: 1, allowed_actions: ['nullify'],
        items: [{ id: 'uuid-record-1', label: 'Иван — 12.09 10:00' }],
      },
    ];
    const err = new ApiError(409, 'has_dependencies', 'has_dependencies', tree);
    vi.mocked(api).mockRejectedValue(err);
    let caught: unknown;
    try {
      await dryRunDeleteTag('t-1');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBe(err);
    expect((caught as ApiError).dependencies).toEqual(tree);
    expect((caught as ApiError).dependencies?.[0]?.items?.[0]?.id).toBe('uuid-record-1');
  });
});

// GH #318: body contract mirrors records — {expected, resolutions?}.
// `expected` (uuid id-sets snapshotted from the dry-run tree) is mandatory;
// resolutions (nullify/cascade) optional — pure path sends only expected.
describe('resolveDeleteTag', () => {
  it('pure path: body is {"expected": {}} without resolutions key', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await resolveDeleteTag('t-1', { expected: {} });
    expect(api).toHaveBeenCalledWith('/api/v1/tags/t-1', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({ expected: {} }),
    });
  });

  it('sends both expected and resolutions when provided', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await resolveDeleteTag('t-1', {
      resolutions: { records: 'nullify' },
      expected: { records: ['uuid-1', 'uuid-2'] },
    });
    expect(api).toHaveBeenCalledWith('/api/v1/tags/t-1', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({
        expected: { records: ['uuid-1', 'uuid-2'] },
        resolutions: { records: 'nullify' },
      }),
    });
  });
});

// ─── Photos delete: dry-run + resolve (GH #324, mirror of tags GH #318) ─────
// Photo = dependent subject: photo_tags join → 409 tree (node «Тег», items
// with tag ids/titles); clean photo → 204 → commit {expected: {}}.

describe('deletePhoto', () => {
  it('defaults the body to the leaf-clean snapshot {expected: {}} (T6 pattern)', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await deletePhoto('p-1');
    expect(api).toHaveBeenCalledWith('/api/v1/photos/p-1', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({ expected: {} }),
    });
  });

  it('passes an explicit expected payload through', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await deletePhoto('p-1', { expected: { photo_tags: ['t-1'] } });
    expect(api).toHaveBeenCalledWith('/api/v1/photos/p-1', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({ expected: { photo_tags: ['t-1'] } }),
    });
  });
});

describe('dryRunDeletePhoto', () => {
  it('calls DELETE /api/v1/photos/:id?dry_run=true with no body', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await dryRunDeletePhoto('p-1');
    expect(api).toHaveBeenCalledWith(
      '/api/v1/photos/p-1?dry_run=true',
      expect.anything(),
      { method: 'DELETE' },
    );
  });

  it('propagates 409 ApiError with the photo_tags dependency tree', async () => {
    const tree = [
      {
        entity: 'photo_tags', auto: false, relation: 'Тег', count: 2,
        allowed_actions: ['cascade'],
        items: [
          { id: 'uuid-tag-1', label: 'Гуашь' },
          { id: 'uuid-tag-2', label: 'Акварель' },
        ],
      },
    ];
    const err = new ApiError(409, 'has_dependencies', 'has_dependencies', tree);
    vi.mocked(api).mockRejectedValue(err);
    let caught: unknown;
    try {
      await dryRunDeletePhoto('p-1');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBe(err);
    expect((caught as ApiError).dependencies).toEqual(tree);
  });
});

describe('resolveDeletePhoto', () => {
  it('pure path: body is {"expected": {}} without resolutions key', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await resolveDeletePhoto('p-1', { expected: {} });
    expect(api).toHaveBeenCalledWith('/api/v1/photos/p-1', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({ expected: {} }),
    });
  });

  it('tagged path: sends both expected (photo_tags id-set) and resolutions', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await resolveDeletePhoto('p-1', {
      resolutions: { photo_tags: 'cascade' },
      expected: { photo_tags: ['uuid-tag-1', 'uuid-tag-2'] },
    });
    expect(api).toHaveBeenCalledWith('/api/v1/photos/p-1', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({
        expected: { photo_tags: ['uuid-tag-1', 'uuid-tag-2'] },
        resolutions: { photo_tags: 'cascade' },
      }),
    });
  });
});

// ─── Positions delete: dry-run + resolve (GH #324, mirror of tags GH #318) ──
// Position = dependent subject: staff_positions join → 409 tree (node
// «Сотрудник», items with staff ids/names); system position → 422
// POSITION_IS_SYSTEM before the fork (server-side guard, client passes through).

describe('dryRunDeletePosition', () => {
  it('calls DELETE /api/v1/positions/:id?dry_run=true with no body', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await dryRunDeletePosition('smm');
    expect(api).toHaveBeenCalledWith(
      '/api/v1/positions/smm?dry_run=true',
      expect.anything(),
      { method: 'DELETE' },
    );
  });

  it('propagates 409 ApiError with the staff_positions dependency tree', async () => {
    const tree = [
      {
        entity: 'staff_positions', auto: false, relation: 'Сотрудник', count: 2,
        allowed_actions: ['cascade'],
        items: [
          { id: 'uuid-staff-1', label: 'Анна Иванова' },
          { id: 'uuid-staff-2', label: 'Мария Петрова' },
        ],
      },
    ];
    const err = new ApiError(409, 'has_dependencies', 'has_dependencies', tree);
    vi.mocked(api).mockRejectedValue(err);
    let caught: unknown;
    try {
      await dryRunDeletePosition('smm');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBe(err);
    expect((caught as ApiError).dependencies).toEqual(tree);
  });
});

describe('resolveDeletePosition', () => {
  it('pure path: body is {"expected": {}} without resolutions key', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await resolveDeletePosition('smm', { expected: {} });
    expect(api).toHaveBeenCalledWith('/api/v1/positions/smm', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({ expected: {} }),
    });
  });

  it('busy path: sends both expected (staff_positions id-set) and resolutions', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await resolveDeletePosition('smm', {
      resolutions: { staff_positions: 'cascade' },
      expected: { staff_positions: ['uuid-staff-1', 'uuid-staff-2'] },
    });
    expect(api).toHaveBeenCalledWith('/api/v1/positions/smm', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({
        expected: { staff_positions: ['uuid-staff-1', 'uuid-staff-2'] },
        resolutions: { staff_positions: 'cascade' },
      }),
    });
  });
});

// ─── Specialties delete (GH #599, mirror of positions GH #324 transport) ────
// Dependency semantics differ from positions: ``services`` is the VISIBLE
// BLOCKING node (allowed_actions: [] — occupied by any service incl. archived
// → 409, never resolvable); ``staff_specialties`` is AUTO-cascade (the
// materials pattern) — a staff-held direction commits with {"resolutions": {}}
// and the staff cards survive. A free row is a leaf (commit {expected: {}}).

describe('deleteSpecialty', () => {
  it('defaults the body to the leaf-clean snapshot {expected: {}} (T6 pattern)', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await deleteSpecialty('sp-1');
    expect(api).toHaveBeenCalledWith('/api/v1/specialties/sp-1', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({ expected: {} }),
    });
  });

  it('passes an explicit expected payload through', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await deleteSpecialty('sp-1', { expected: { services: ['svc-1'] } });
    expect(api).toHaveBeenCalledWith('/api/v1/specialties/sp-1', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({ expected: { services: ['svc-1'] } }),
    });
  });
});

describe('dryRunDeleteSpecialty', () => {
  it('calls DELETE /api/v1/specialties/:id?dry_run=true with no body', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await dryRunDeleteSpecialty('sp-1');
    expect(api).toHaveBeenCalledWith(
      '/api/v1/specialties/sp-1?dry_run=true',
      expect.anything(),
      { method: 'DELETE' },
    );
  });

  it('propagates 409 ApiError with the services dependency tree (blocking node)', async () => {
    const tree = [
      {
        entity: 'services', auto: false, relation: 'Услуга', count: 2,
        allowed_actions: [], // blocking — no resolution ever offered
        items: [
          { id: 'uuid-svc-1', label: 'Мастер-класс по живописи' },
          { id: 'uuid-svc-2', label: 'Мастер-класс по глине' },
        ],
      },
    ];
    const err = new ApiError(409, 'has_dependencies', 'has_dependencies', tree);
    vi.mocked(api).mockRejectedValue(err);
    let caught: unknown;
    try {
      await dryRunDeleteSpecialty('sp-1');
    } catch (e) {
      caught = e;
    }
    expect(caught).toBe(err);
    expect((caught as ApiError).dependencies).toEqual(tree);
  });
});

describe('resolveDeleteSpecialty', () => {
  it('pure path: body is {"expected": {}} without resolutions key', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await resolveDeleteSpecialty('sp-1', { expected: {} });
    expect(api).toHaveBeenCalledWith('/api/v1/specialties/sp-1', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({ expected: {} }),
    });
  });

  it('staff-held path: auto-cascade commit sends both expected {} and resolutions {}', async () => {
    vi.mocked(api).mockResolvedValue(undefined);
    await resolveDeleteSpecialty('sp-1', {
      resolutions: {}, // staff_specialties is AUTO — the empty map is the whole choice
      expected: {},
    });
    expect(api).toHaveBeenCalledWith('/api/v1/specialties/sp-1', expect.anything(), {
      method: 'DELETE',
      body: JSON.stringify({
        expected: {},
        resolutions: {},
      }),
    });
  });
});

// ─── listQuery status param (GH #195) ───────────────────────────────────────

describe('listQuery status param', () => {
  it('serializes status=archived into the URL', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getLocations({ status: 'archived' });
    expect(api).toHaveBeenCalledWith('/api/v1/locations?status=archived', expect.anything());
  });

  it('serializes status=all into the URL', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getLocations({ status: 'all' });
    expect(api).toHaveBeenCalledWith('/api/v1/locations?status=all', expect.anything());
  });

  it('serializes status=active into the URL', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getLocations({ status: 'active' });
    expect(api).toHaveBeenCalledWith('/api/v1/locations?status=active', expect.anything());
  });

  it('omits status when null', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getLocations({ status: null });
    expect(api).toHaveBeenCalledWith('/api/v1/locations', expect.anything());
  });

  it('omits status when not provided', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getLocations({});
    expect(api).toHaveBeenCalledWith('/api/v1/locations', expect.anything());
  });
});

// ─── listQuery sort params (GH #205) ────────────────────────────────────────

describe('listQuery sort params', () => {
  it('serializes sort_by and sort_order into the URL', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 2, per_page: 50 });
    await getLocations({ page: 2, per_page: 50, sort_by: 'name', sort_order: 'desc' });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/locations?page=2&per_page=50&sort_by=name&sort_order=desc',
      expect.anything(),
    );
  });

  it('omits sort params when not provided', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getLocations({});
    expect(api).toHaveBeenCalledWith('/api/v1/locations', expect.anything());
  });
});

// ─── Dictionary bare /all endpoints (GH #205) ───────────────────────────────

describe('getAllMasters', () => {
  it('calls GET /api/v1/masters/all and returns the parsed bare array', async () => {
    const master = { id: 'm-1', first_name: 'Анна', last_name: 'Иванова' };
    vi.mocked(api).mockResolvedValue([master]);
    const result = await getAllMasters();
    expect(api).toHaveBeenCalledWith('/api/v1/masters/all', expect.anything());
    expect(result).toEqual([master]);
  });

  it('serializes status=all into the URL', async () => {
    vi.mocked(api).mockResolvedValue([]);
    await getAllMasters({ status: 'all' });
    expect(api).toHaveBeenCalledWith('/api/v1/masters/all?status=all', expect.anything());
  });
});

describe('getAllLocations', () => {
  it('calls GET /api/v1/locations/all', async () => {
    vi.mocked(api).mockResolvedValue([]);
    await getAllLocations();
    expect(api).toHaveBeenCalledWith('/api/v1/locations/all', expect.anything());
  });
});

describe('getAllServices', () => {
  it('calls GET /api/v1/services/all', async () => {
    vi.mocked(api).mockResolvedValue([]);
    await getAllServices();
    expect(api).toHaveBeenCalledWith('/api/v1/services/all', expect.anything());
  });
});

describe('getAllMaterials', () => {
  it('calls GET /api/v1/materials/all', async () => {
    vi.mocked(api).mockResolvedValue([]);
    await getAllMaterials();
    expect(api).toHaveBeenCalledWith('/api/v1/materials/all', expect.anything());
  });
});

describe('getAllTags', () => {
  it('calls GET /api/v1/tags/all with no params', async () => {
    const tag = { id: 't-1', title: 'VIP' };
    vi.mocked(api).mockResolvedValue([tag]);
    const result = await getAllTags();
    expect(api).toHaveBeenCalledWith('/api/v1/tags/all', expect.anything());
    expect(result).toEqual([tag]);
  });
});

// ─── listQuery q param — server-side search (GH #212) ──────────────────────

describe('listQuery q param (GH #212)', () => {
  it('serializes q into the URL', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getLocations({ q: 'анна' });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/locations?q=%D0%B0%D0%BD%D0%BD%D0%B0',
      expect.anything(),
    );
  });

  it('serializes q together with pagination params', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 2, per_page: 50 });
    await getTags({ page: 2, per_page: 50, q: 'vip' });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/tags?page=2&per_page=50&q=vip',
      expect.anything(),
    );
  });

  it('omits q when empty string (server requires min 2 chars)', async () => {
    vi.mocked(api).mockResolvedValue({ items: [], total: 0, page: 1, per_page: 20 });
    await getLocations({ q: '' });
    expect(api).toHaveBeenCalledWith('/api/v1/locations', expect.anything());
  });
});

// ─── ActivityResponseSchema service_title (GH #212) ────────────────────────

const baseActivity = {
  id: 'a-1',
  master_id: 'm-1',
  service_id: 's-1',
  location_id: 'l-1',
  start: '2024-01-01T10:00:00Z',
  duration: 120,
  capacity: 10,
  is_private: false,
  comment: null,
  record_info: null,
  created_at: '2024-01-01T00:00:00Z',
  updated_at: '2024-01-01T00:00:00Z',
  occupied: 3,
};

describe('ActivityResponseSchema service_title (GH #212)', () => {
  it('parses service_title present as string', () => {
    const result = ActivityResponseSchema.parse({ ...baseActivity, service_title: 'Керамика' });
    expect(result.service_title).toBe('Керамика');
  });

  it('parses service_title present as null', () => {
    const result = ActivityResponseSchema.parse({ ...baseActivity, service_title: null });
    expect(result.service_title).toBeNull();
  });

  it('parses when service_title is absent (backward-compatible)', () => {
    const result = ActivityResponseSchema.parse(baseActivity);
    expect(result.service_title).toBeUndefined();
  });
});

// ─── Public dictionary schemas (#606, ADR-015 — spec §3.1/§3.2 mirrors) ─────

describe('MasterPublicListResponseSchema (#606)', () => {
  it('parses a bare array of 5-field master rows, avatar_url nullable', () => {
    const result = MasterPublicListResponseSchema.parse([
      { id: 'm-1', first_name: 'Анна', last_name: 'Иванова', specialty: 'Керамика', avatar_url: 'https://cdn.example/avatar.jpg' },
      { id: 'm-2', first_name: 'Иван', last_name: 'Петров', specialty: 'Живопись', avatar_url: null },
    ]);
    expect(result).toHaveLength(2);
    expect(result[0].avatar_url).toBe('https://cdn.example/avatar.jpg');
    expect(result[1].avatar_url).toBeNull();
  });
});

describe('ServicePublicListResponseSchema (#606)', () => {
  it('parses nested tariffs/materials and plain string tags, max_age nullable', () => {
    const result = ServicePublicListResponseSchema.parse([
      {
        id: 's-1',
        title: 'Гончарный круг',
        description: 'Мастер-класс на гончарном круге',
        image_url: 'https://cdn.example/s1.jpg',
        specialty: 'Керамика',
        min_age: 6,
        max_age: null,
        tariffs: [{ id: 't-1', title: 'Базовый', price: 1500, tariff_type: 'group' }],
        materials: [{ title: 'Глина', description: 'Входит в стоимость', note: null }],
        tags: ['детям', 'керамика'],
      },
    ]);
    expect(result[0].max_age).toBeNull();
    expect(result[0].tariffs[0]).toEqual({ id: 't-1', title: 'Базовый', price: 1500, tariff_type: 'group' });
    expect(result[0].materials[0].note).toBeNull();
    expect(result[0].tags).toEqual(['детям', 'керамика']);
  });
});

// ─── Audit log reading API (GH #344, spec §6 — admin-only reads) ───────────

describe('getAuditLogs', () => {
  const emptyPage = { items: [], total: 0, page: 1, per_page: 20 };

  it('calls /api/v1/audit-logs without params', async () => {
    vi.mocked(api).mockResolvedValue(emptyPage);
    await getAuditLogs();
    expect(api).toHaveBeenCalledWith('/api/v1/audit-logs', expect.anything());
  });

  it('sends pagination + all conjunctive filters', async () => {
    vi.mocked(api).mockResolvedValue(emptyPage);
    await getAuditLogs({
      page: 2,
      per_page: 50,
      user_id: 'u-1',
      action: 'update',
      entity: 'clients',
      date_from: '2026-09-01',
      date_to: '2026-09-20',
    });
    expect(api).toHaveBeenCalledWith(
      '/api/v1/audit-logs?page=2&per_page=50&user_id=u-1&action=update&entity=clients&date_from=2026-09-01&date_to=2026-09-20',
      expect.anything(),
    );
  });

  it('omits unset filters entirely', async () => {
    vi.mocked(api).mockResolvedValue(emptyPage);
    await getAuditLogs({ page: 1 });
    expect(api).toHaveBeenCalledWith('/api/v1/audit-logs?page=1', expect.anything());
  });
});

describe('getAuditLogAuthors', () => {
  it('calls /api/v1/audit-logs/authors', async () => {
    vi.mocked(api).mockResolvedValue([]);
    await getAuditLogAuthors();
    expect(api).toHaveBeenCalledWith('/api/v1/audit-logs/authors', expect.anything());
  });
});

// ─── Cashboxes directory & operation ledger (#850) ─────────────────────────

const cashboxId = '11111111-1111-4111-8111-111111111111';
const secondCashboxId = '11111111-1111-4111-8111-111111111112';
const operationId = '22222222-2222-4222-8222-222222222222';
const emptyPage = { items: [], total: 0, page: 1, per_page: 20 };
const cashboxRow = {
  id: cashboxId,
  name: 'Студийная касса',
  commission_kind: 'percent',
  commission_basis_points: 250,
  commission_fixed_kopecks: null,
  is_active: true,
  balance_kopecks: 1245000,
  operations_count: 3,
  created_at: '2024-01-15T10:00:00',
  updated_at: '2024-06-01T12:00:00',
};

describe('getCashboxes (#850)', () => {
  it('applies the backend defaults when called without params (active by default)', async () => {
    vi.mocked(api).mockResolvedValue(emptyPage);
    await getCashboxes();
    expect(api).toHaveBeenCalledWith(
      '/api/v1/cashboxes?page=1&per_page=20&status=active',
      expect.anything(),
    );
  });

  it('builds the query from validated params incl. the ?id= set filter', async () => {
    vi.mocked(api).mockResolvedValue(emptyPage);
    await getCashboxes({ page: 2, per_page: 50, status: 'all', id: [cashboxId, secondCashboxId] });
    expect(api).toHaveBeenCalledWith(
      `/api/v1/cashboxes?page=2&per_page=50&id=${cashboxId}&id=${secondCashboxId}&status=all`,
      expect.anything(),
    );
  });

  it('rejects per_page > 100 client-side (the 422 analog of the shared ceiling)', async () => {
    await expect(getCashboxes({ per_page: 101 })).rejects.toBeInstanceOf(z.ZodError);
    expect(vi.mocked(api)).not.toHaveBeenCalled();
  });

  it('rejects page 0, an unknown status, non-UUID ids and stray keys', async () => {
    await expect(getCashboxes({ page: 0 })).rejects.toBeInstanceOf(z.ZodError);
    await expect(getCashboxes({ status: 'deleted' } as unknown as Parameters<typeof getCashboxes>[0]))
      .rejects.toBeInstanceOf(z.ZodError);
    await expect(getCashboxes({ id: ['not-a-uuid'] })).rejects.toBeInstanceOf(z.ZodError);
    // NO sort_by in the contract — the order is fixed server-side (name ASC).
    await expect(getCashboxes({ sort_by: 'name' } as Parameters<typeof getCashboxes>[0]))
      .rejects.toBeInstanceOf(z.ZodError);
    expect(vi.mocked(api)).not.toHaveBeenCalled();
  });
});

describe('getActiveCashboxes (#850)', () => {
  it('calls the bare /active path — no query, no envelope', async () => {
    vi.mocked(api).mockResolvedValue([]);
    await getActiveCashboxes();
    expect(api).toHaveBeenCalledWith('/api/v1/cashboxes/active', expect.anything());
  });
});

describe('createCashbox (#850)', () => {
  it('sends a percent body (the inactive rate field stays absent)', async () => {
    vi.mocked(api).mockResolvedValue(cashboxRow);
    await createCashbox({ name: 'Студийная касса', commission_kind: 'percent' });
    expect(api).toHaveBeenCalledWith('/api/v1/cashboxes', expect.anything(), {
      method: 'POST',
      body: JSON.stringify({ name: 'Студийная касса', commission_kind: 'percent' }),
    });
  });

  it('sends a fixed body (the amount is required)', async () => {
    vi.mocked(api).mockResolvedValue(cashboxRow);
    await createCashbox({
      name: 'Инкассаторская', commission_kind: 'fixed', commission_fixed_kopecks: 500000,
    });
    expect(api).toHaveBeenCalledWith('/api/v1/cashboxes', expect.anything(), {
      method: 'POST',
      body: JSON.stringify({
        name: 'Инкассаторская', commission_kind: 'fixed', commission_fixed_kopecks: 500000,
      }),
    });
  });

  it('rejects the schema-level contract violations client-side', async () => {
    // A fixed cashbox without the amount — an incomplete rule, not a zero one.
    await expect(createCashbox({ name: 'Касса', commission_kind: 'fixed' }))
      .rejects.toBeInstanceOf(z.ZodError);
    // Both rate fields in one request.
    await expect(createCashbox({
      name: 'Касса', commission_kind: 'fixed',
      commission_fixed_kopecks: 500000, commission_basis_points: 250,
    })).rejects.toBeInstanceOf(z.ZodError);
    // The inactive rate field on a percent rule.
    await expect(createCashbox({
      name: 'Касса', commission_kind: 'percent', commission_fixed_kopecks: 500000,
    })).rejects.toBeInstanceOf(z.ZodError);
    // The commission ceiling and fractional money.
    await expect(createCashbox({
      name: 'Касса', commission_kind: 'percent', commission_basis_points: 10001,
    })).rejects.toBeInstanceOf(z.ZodError);
    await expect(createCashbox({
      name: 'Касса', commission_kind: 'percent', commission_basis_points: 2.5,
    })).rejects.toBeInstanceOf(z.ZodError);
    // extra="forbid" parity.
    await expect(createCashbox({
      name: 'Касса', commission_kind: 'percent', is_active: true,
    } as Parameters<typeof createCashbox>[0])).rejects.toBeInstanceOf(z.ZodError);
    expect(vi.mocked(api)).not.toHaveBeenCalled();
  });
});

describe('patchCashbox (#850)', () => {
  it('sends single-field patches to the encoded path', async () => {
    vi.mocked(api).mockResolvedValue(cashboxRow);
    await patchCashbox(cashboxId, { name: 'Новое имя' });
    expect(api).toHaveBeenCalledWith(`/api/v1/cashboxes/${cashboxId}`, expect.anything(), {
      method: 'PATCH',
      body: JSON.stringify({ name: 'Новое имя' }),
    });
    // A rate field may travel ALONE (the kind stays unchanged).
    await patchCashbox(cashboxId, { commission_basis_points: 500 });
    expect(api).toHaveBeenLastCalledWith(`/api/v1/cashboxes/${cashboxId}`, expect.anything(), {
      method: 'PATCH',
      body: JSON.stringify({ commission_basis_points: 500 }),
    });
  });

  it('rejects both rate fields, a kind-mismatched field, a null rate and stray keys', async () => {
    await expect(patchCashbox(cashboxId, {
      commission_basis_points: 250, commission_fixed_kopecks: 500000,
    })).rejects.toBeInstanceOf(z.ZodError);
    await expect(patchCashbox(cashboxId, {
      commission_kind: 'fixed', commission_basis_points: 250,
    })).rejects.toBeInstanceOf(z.ZodError);
    await expect(patchCashbox(cashboxId, {
      commission_kind: 'percent', commission_fixed_kopecks: 500000,
    })).rejects.toBeInstanceOf(z.ZodError);
    // A rate is 0-or-greater, never absent — explicit null is a validation error.
    await expect(patchCashbox(cashboxId, {
      commission_basis_points: null,
    } as unknown as Parameters<typeof patchCashbox>[1])).rejects.toBeInstanceOf(z.ZodError);
    // Status and balance have NO fields here — they move through their own routes.
    await expect(patchCashbox(cashboxId, { is_active: false } as Parameters<typeof patchCashbox>[1]))
      .rejects.toBeInstanceOf(z.ZodError);
    expect(vi.mocked(api)).not.toHaveBeenCalled();
  });

  it('rejects a non-UUID path id before any request', async () => {
    await expect(patchCashbox('not-a-uuid', { name: 'Имя' })).rejects.toBeInstanceOf(z.ZodError);
    expect(vi.mocked(api)).not.toHaveBeenCalled();
  });
});

describe('archiveCashbox / restoreCashbox (#850)', () => {
  it('POSTs to the /archive and /restore paths', async () => {
    vi.mocked(api).mockResolvedValue({ ...cashboxRow, is_active: false });
    await archiveCashbox(cashboxId);
    expect(api).toHaveBeenCalledWith(`/api/v1/cashboxes/${cashboxId}/archive`, expect.anything(), {
      method: 'POST',
    });
    vi.mocked(api).mockResolvedValue(cashboxRow);
    await restoreCashbox(cashboxId);
    expect(api).toHaveBeenCalledWith(`/api/v1/cashboxes/${cashboxId}/restore`, expect.anything(), {
      method: 'POST',
    });
  });

  it('rejects a non-UUID path id before any request', async () => {
    await expect(archiveCashbox('not-a-uuid')).rejects.toBeInstanceOf(z.ZodError);
    await expect(restoreCashbox('not-a-uuid')).rejects.toBeInstanceOf(z.ZodError);
    expect(vi.mocked(api)).not.toHaveBeenCalled();
  });
});

describe('getCashboxOperations (#850)', () => {
  it('calls the ledger path without a query when no params are given', async () => {
    vi.mocked(api).mockResolvedValue(emptyPage);
    await getCashboxOperations(cashboxId);
    expect(api).toHaveBeenCalledWith(
      `/api/v1/cashboxes/${cashboxId}/operations`,
      expect.anything(),
    );
  });

  it('rides the PaginationParams brick (page/per_page only, no extra filters)', async () => {
    vi.mocked(api).mockResolvedValue(emptyPage);
    await getCashboxOperations(cashboxId, { page: 2, per_page: 50 });
    expect(api).toHaveBeenCalledWith(
      `/api/v1/cashboxes/${cashboxId}/operations?page=2&per_page=50`,
      expect.anything(),
    );
  });

  it('rejects per_page > 100 client-side and a non-UUID path id', async () => {
    await expect(getCashboxOperations(cashboxId, { per_page: 101 }))
      .rejects.toBeInstanceOf(z.ZodError);
    await expect(getCashboxOperations(cashboxId, { page: 0 }))
      .rejects.toBeInstanceOf(z.ZodError);
    await expect(getCashboxOperations('not-a-uuid')).rejects.toBeInstanceOf(z.ZodError);
    expect(vi.mocked(api)).not.toHaveBeenCalled();
  });
});

describe('createCashboxOperation (#850)', () => {
  const withdrawalBody = {
    kind: 'withdrawal' as const,
    operation_id: operationId,
    reason: 'Инкассация',
    amount_kopecks: 250000,
  };

  it('sends the withdrawal shape (the server writes the NEGATIVE row)', async () => {
    vi.mocked(api).mockResolvedValue({
      id: operationId, posted_at: '2024-06-01T18:00:00', operation_type: 'withdrawal',
      amount_kopecks: -250000, balance_after_kopecks: 995000, service_id: null,
      service_name: null, cashbox_name: 'Студийная касса', reason: 'Инкассация',
      actor_id: null, payment: null,
    });
    await createCashboxOperation(cashboxId, withdrawalBody);
    expect(api).toHaveBeenCalledWith(
      `/api/v1/cashboxes/${cashboxId}/operations`,
      expect.anything(),
      {
        method: 'POST',
        // Key order = the schema's declaration order (the manual base first).
        body: JSON.stringify({
          operation_id: operationId, reason: 'Инкассация',
          kind: 'withdrawal', amount_kopecks: 250000,
        }),
      },
    );
  });

  it('sends the adjustment shape (reconcile to a target)', async () => {
    vi.mocked(api).mockResolvedValue({ payment: null });
    const adjustmentBody = {
      kind: 'adjustment' as const,
      operation_id: operationId,
      reason: 'Сверка после инвентаризации',
      expected_balance_kopecks: 1000000,
      target_balance_kopecks: 900000,
    };
    await createCashboxOperation(cashboxId, adjustmentBody);
    expect(api).toHaveBeenCalledWith(
      `/api/v1/cashboxes/${cashboxId}/operations`,
      expect.anything(),
      {
        method: 'POST',
        body: JSON.stringify({
          operation_id: operationId, reason: 'Сверка после инвентаризации',
          kind: 'adjustment', expected_balance_kopecks: 1000000,
          target_balance_kopecks: 900000,
        }),
      },
    );
  });

  it('rejects a zero withdrawal, a negative target, cross-kind fields, a blank reason and a non-UUID operation_id', async () => {
    // A zero withdrawal is not a movement.
    await expect(createCashboxOperation(cashboxId, { ...withdrawalBody, amount_kopecks: 0 }))
      .rejects.toBeInstanceOf(z.ZodError);
    // A manual operation never lands below zero.
    await expect(createCashboxOperation(cashboxId, {
      kind: 'adjustment', operation_id: operationId, reason: 'Сверка',
      expected_balance_kopecks: 1000000, target_balance_kopecks: -1,
    })).rejects.toBeInstanceOf(z.ZodError);
    // A withdrawal carrying an adjustment field is a validation error.
    await expect(createCashboxOperation(cashboxId, {
      ...withdrawalBody, expected_balance_kopecks: 1000000,
    } as unknown as typeof withdrawalBody)).rejects.toBeInstanceOf(z.ZodError);
    // A missing/unknown kind fails discrimination.
    await expect(createCashboxOperation(cashboxId, {
      operation_id: operationId, reason: 'Причина',
    } as unknown as typeof withdrawalBody)).rejects.toBeInstanceOf(z.ZodError);
    await expect(createCashboxOperation(cashboxId, {
      kind: 'transfer' as never, operation_id: operationId, reason: 'Причина',
      amount_kopecks: 100000,
    } as unknown as typeof withdrawalBody)).rejects.toBeInstanceOf(z.ZodError);
    // A blank reason is a validation error before any DB round-trip.
    await expect(createCashboxOperation(cashboxId, { ...withdrawalBody, reason: '   ' }))
      .rejects.toBeInstanceOf(z.ZodError);
    // operation_id IS the idempotency key — a non-UUID is a client-side 422.
    await expect(createCashboxOperation(cashboxId, { ...withdrawalBody, operation_id: 'nope' }))
      .rejects.toBeInstanceOf(z.ZodError);
    expect(vi.mocked(api)).not.toHaveBeenCalled();
  });

  it('rejects a non-UUID path id before any request', async () => {
    await expect(createCashboxOperation('not-a-uuid', withdrawalBody))
      .rejects.toBeInstanceOf(z.ZodError);
    expect(vi.mocked(api)).not.toHaveBeenCalled();
  });
});
