import { describe, it, expect } from 'vitest';
import { z, ZodError } from 'zod';
import { ApiError } from './client';
import {
  AuditLogResponseSchema,
  AuditLogListResponseSchema,
  AuditLogAuthorResponseSchema,
  StaffResponseSchema,
  StaffAccountSchema,
  UserResponseSchema,
  UserPhonePatchSchema,
  PasswordLinkResponseSchema,
  type StaffResponse,
  StaffCreateSchema,
  StaffUpdateSchema,
  StaffPatchSchema,
  PositionResponseSchema,
  PositionCreateSchema,
  PositionUpdateSchema,
  PositionPatchSchema,
  SpecialtyResponseSchema,
  SpecialtyCreateSchema,
  SpecialtyPatchSchema,
  MasterViewResponseSchema,
  type MasterViewResponse,
  CashboxSchema,
  CashboxActiveItemSchema,
  CashboxOperationSchema,
  LocationResponseSchema,
  type LocationResponse,
  ServiceResponseSchema,
  type ServiceResponse,
  ActivityCreateSchema,
  type ActivityCreate,
  ActivityPatchSchema,
  type ActivityPatch,
  ActivityResponseSchema,
  type ActivityResponse,
  PhotoResponseSchema,
  PhotoPublicResponseSchema,
  LocationPublicResponseSchema,
  LocationPublicListResponseSchema,
  PhotoListResponseSchema,
  PhotoCreateSchema,
  PhotoUpdateSchema,
  type PhotoCreate,
  type PhotoResponse,
  VisitResponseSchema,
  type VisitResponse,
  RecordResponseSchema,
  RecordCreateSchema,
  type RecordResponse,
  RecordUpdateSchema,
  type RecordCreate,
  type RecordUpdate,
  ClientResponseSchema,
  type ClientResponse,
  ClientUpdateSchema,
  PaymentResponseSchema,
  PaymentTotalsResponseSchema,
  type PaymentResponse,
  TariffCreateSchema,
  ServicePublicTariffSchema,
  StaffArchiveRequestSchema,
  MaterialResponseSchema,
  MaterialUpdateSchema,
  ServiceCreateSchema,
  ServiceUpdateSchema,
  type ServiceUpdate,
  ServiceMaterialItemSchema,
  ServiceMaterialLinkSchema,
  LocationCreateSchema,
  LocationUpdateSchema,
  type LocationUpdate,
  ClientWithStatsSchema,
  RecordViewResponseSchema,
  type RecordView,
  AuthMeSchema,
  MyProfileSchema,
  MyProfileUpdateSchema,
  MyWhoamiSchema,
  MyStaffProfileSchema,
  type MyWhoami,
  type MyStaffProfile,
  ChangePasswordSchema,
  OtpRequestSchema,
  OtpRequestResponseSchema,
  OtpVerifySchema,
  MyClientSchema,
  MyClientNameUpdateSchema,
  MyRecordCreateSchema,
  MyRecordResponseSchema,
  MyVisitItemSchema,
  MyRecordItemSchema,
  MyRecordListResponseSchema,
  MyPhotoItemSchema,
  MyPhotoListResponseSchema,
  MyPaymentRecordContextSchema,
  MyPaymentItemSchema,
  MyPaymentListResponseSchema,
  MyMasterActivitySchema,
  MyMasterActivityListSchema,
  MyMasterRecordSummarySchema,
  MyMasterRecordDetailSchema,
  MyMasterRecordListSchema,
  IndividualBookingOptionsResponseSchema,
  MyIndividualBookingCreateSchema,
  MyIndividualBookingResponseSchema,
  UserSettingsCreateSchema,
  UserSettingsResponseSchema,
  UserSettingsUpdateSchema,
  type UserSettingsResponse,
  VisitStatusSchema,
  PaymentMethodSchema,
  ChannelSchema,
  UserRoleSchema,
  MyRoleSchema,
  TariffAudienceSchema,
  ArchiveStatusSchema,
  type VisitStatus,
  type PaymentMethod,
  type Channel,
  type UserRole,
  type MyRole,
  type TariffAudience,
  type ArchiveStatus,
  VisitCreateSchema,
  VisitPatchSchema,
  PaymentCreateSchema,
  PaymentUpdateSchema,
} from './schemas';
import backendFixtures from './__fixtures__/backend-responses.json';

// Module-scope mirror of the §3.3 expectZodError helper (GH #761 blocks use it
// outside that describe): parse must throw exactly a ZodError — the fail-closed
// escape type, never an ApiError.
function expectZodError(schema: z.ZodTypeAny, data: unknown): void {
  let thrown: unknown = undefined;
  try {
    schema.parse(data);
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(ZodError);
  expect(thrown).not.toBeInstanceOf(ApiError);
}

// ─── Contract enums (#480 — named enum dictionaries, spec §3.1) ─────────────
// The six contract enums as named schemas: `.options` is the runtime value
// list UIs derive from (zod ^3.23 tuple in DECLARATION order — the client-side
// order, not the enums.py order). Backend parity is by value SET, not order.

describe('Contract enum schemas (#480 §3.1)', () => {
  it('VisitStatusSchema.options — composition and declaration order', () => {
    expect(VisitStatusSchema.options).toEqual(['waiting', 'visited', 'missed', 'cancelled']);
  });

  it('PaymentMethodSchema.options — composition and declaration order', () => {
    expect(PaymentMethodSchema.options).toEqual(['cash', 'card', 'transfer']);
  });

  it('ChannelSchema.options — client order (telegram, whatsapp, max — NOT enums.py order)', () => {
    expect(ChannelSchema.options).toEqual(['telegram', 'whatsapp', 'max']);
  });

  it('UserRoleSchema.options — staff roles only (#611: the client member is deleted)', () => {
    expect(UserRoleSchema.options).toEqual(['admin', 'master']);
  });

  it('MyRoleSchema.options — the /my.roles audience literals (#584, frozen contract)', () => {
    expect(MyRoleSchema.options).toEqual(['admin', 'master', 'client']);
  });

  it('TariffAudienceSchema.options — composition and declaration order', () => {
    expect(TariffAudienceSchema.options).toEqual(['kid', 'adult', 'all']);
  });

  it('ArchiveStatusSchema.options — composition and declaration order', () => {
    expect(ArchiveStatusSchema.options).toEqual(['active', 'archived', 'all']);
  });

  it('rejects values outside the dictionary', () => {
    expect(() => VisitStatusSchema.parse('confirmed')).toThrow(); // dead Wave-5 RecordStatus value
    expect(() => PaymentMethodSchema.parse('crypto')).toThrow();
    expect(() => ChannelSchema.parse('instagram')).toThrow();
    expect(() => UserRoleSchema.parse('superuser')).toThrow();
    expect(() => UserRoleSchema.parse('client')).toThrow(); // #611: an audience marker, never a User.role
    expect(() => MyRoleSchema.parse('superuser')).toThrow();
    expect(() => TariffAudienceSchema.parse('senior')).toThrow();
    expect(() => ArchiveStatusSchema.parse('deleted')).toThrow();
  });

  it('derived TS unions are valid types', () => {
    const vs: VisitStatus = 'waiting';
    const pm: PaymentMethod = 'cash';
    const ch: Channel = 'max';
    const ur: UserRole = 'master';
    const mr: MyRole = 'client'; // audience marker — lives only in MyRole
    const ta: TariffAudience = 'all';
    const ar: ArchiveStatus = 'archived';
    expect([vs, pm, ch, ur, mr, ta, ar]).toEqual([
      'waiting',
      'cash',
      'max',
      'master',
      'client',
      'all',
      'archived',
    ]);
  });
});

// ─── Request enum fields rewired to named schemas (#480 §3.2) ───────────────
// Rewiring swaps inline z.enum literals for the named dictionaries above —
// parsing behavior of the request schemas must NOT change.

describe('Request enum fields rewired to named schemas (#480 §3.2)', () => {
  it('VisitCreateSchema.status accepts every VisitStatus, rejects unknown values', () => {
    for (const status of VisitStatusSchema.options) {
      expect(VisitCreateSchema.parse({ record_id: 'r-1', price: 100, status }).status).toBe(status);
    }
    expect(() =>
      VisitCreateSchema.parse({ record_id: 'r-1', price: 100, status: 'confirmed' }),
    ).toThrow();
  });

  it('VisitCreateSchema.status stays optional (backend defaults to waiting)', () => {
    expect(VisitCreateSchema.parse({ record_id: 'r-1', price: 100 }).status).toBeUndefined();
  });

  it('VisitPatchSchema.status accepts every VisitStatus, rejects unknown values', () => {
    for (const status of VisitStatusSchema.options) {
      expect(VisitPatchSchema.parse({ status }).status).toBe(status);
    }
    expect(() => VisitPatchSchema.parse({ status: 'no_show' })).toThrow();
  });

  it('PaymentCreateSchema.method accepts every PaymentMethod, rejects unknown (#850: the legacy bridge, never a default)', () => {
    for (const method of PaymentMethodSchema.options) {
      expect(PaymentCreateSchema.parse({ record_id: 'r-1', amount: 100, method }).method).toBe(method);
    }
    // #850 exactly-one semantics: a legacy-shaped body (no cashbox at all)
    // is not valid for POST — the server answers 422 CASHBOX_REQUIRED, the
    // mirror refuses the send.
    expect(() => PaymentCreateSchema.parse({ record_id: 'r-1', amount: 100 })).toThrow();
    expect(() =>
      PaymentCreateSchema.parse({ record_id: 'r-1', amount: 100, method: 'crypto' }),
    ).toThrow();
  });

  it('RecordCreateSchema nested visits carry optional VisitStatus', () => {
    const parsed = RecordCreateSchema.parse({
      activity_id: 'a-1',
      visits: [{ price: 2500, status: 'visited' }],
    });
    expect(parsed.visits?.[0]?.status).toBe('visited');
    expect(() =>
      RecordCreateSchema.parse({ activity_id: 'a-1', visits: [{ price: 2500, status: 'pending' }] }),
    ).toThrow();
  });

  it('RecordCreateSchema no longer accepts the dead top-level status (backend 422s on it)', () => {
    // The Wave-5 mirror is gone (#480 §3.2): record status is DERIVED from
    // visits server-side; RecordCreate/RecordUpdate payloads reject the field
    // with extra="forbid". GH #479 made the mirror .strict() — a stray key
    // throws here exactly as the server 422s.
    expect(() =>
      RecordCreateSchema.parse({ activity_id: 'a-1', visits: [], status: 'confirmed' }),
    ).toThrow();
    // @ts-expect-error status is not part of RecordCreate anymore
    const typed: RecordCreate = { activity_id: 'a-1', visits: [], status: 'waiting' };
    expect(typed.activity_id).toBe('a-1');
  });

  it('RecordUpdateSchema (own PUT contract since #479) rejects the dead status', () => {
    // Own strict PUT contract, deliberately NOT Create.partial() (GH #479):
    // the dead status throws instead of stripping (#480 §3.2 + backend
    // extra="forbid" parity).
    expect(() =>
      RecordUpdateSchema.parse({
        activity_id: 'a-1',
        visits: [{ visitor_id: 'v-1', price: 1000 }],
        status: 'confirmed',
      }),
    ).toThrow();
  });
});

// ─── Strict response fields (#480 §3.3 — концепция A) ─────────────────────
// Seven response fields parse by enum dictionaries now. An unknown value is
// reachable only via a backend bug or manual SQL; it must fail the WHOLE
// response (client.ts parses the entire body) and escape as a ZodError —
// NOT an ApiError — so handlers matching only ApiError never swallow it.
// Deliberate exceptions keep z.string(): ClientResponse.channel (documented
// legacy junk, backend #60), AuditLogResponse.user_role (journal snapshot
// of historical values), PaymentTotalsResponse.totals (backend dict[str,int]).

describe('Strict response fields (#480 §3.3)', () => {
  const visitRow = {
    id: 'visit-1',
    record_id: 'record-1',
    visitor_id: null,
    tariff_id: null,
    price: 2500,
    custom_price: null,
    status: 'waiting',
    created_at: '2026-01-01T10:00:00Z',
    updated_at: '2026-01-01T10:00:00Z',
  };

  const recordRow = {
    id: 'record-1',
    activity_id: 'activity-1',
    client_id: null,
    status: 'waiting',
    seats: 2,
    comment: null,
    custom_price: null,
    source: 'staff',
    created_at: '2026-01-01T10:00:00Z',
    updated_at: '2026-01-01T10:00:00Z',
    visits: [visitRow],
  };

  const recordViewRow = {
    ...recordRow,
    client_name: 'Иван Петров',
    activity_start: '2026-01-02T12:00:00Z',
    service_title: 'Живопись',
    master_name: 'Анна Иванова',
    location_name: 'Студия 1',
    master_color: '#5B8C7A',
    is_private: false,
    paid: 0,
  };

  const paymentRow = {
    id: 'payment-1',
    record_id: 'record-1',
    amount: 5000,
    method: 'card',
    cashbox_id: null,
    cashbox_name: null,
    created_at: '2026-01-01T10:00:00Z',
    updated_at: '2026-01-01T10:00:00Z',
  };

  const accountRow = {
    id: 'u-1',
    phone: '+79990000001',
    role: 'master',
    password_is_set: true,
    is_active: true,
    link_expires_at: null,
  };

  const authMeBody = {
    user: { id: 'u-1', phone: '+79990000001', role: 'admin', master_id: null, email: null },
    permissions: ['*'],
  };

  const userRow = {
    id: 'u-1',
    phone: '+79990000001',
    role: 'admin',
    staff_id: null,
    password_is_set: true,
    is_active: true,
  };

  const profileRow = {
    role: 'master',
    has_staff: true,
    has_master: true,
    first_name: 'Анна',
    last_name: 'Иванова',
    avatar_url: null,
    specialties: ['живопись'],
    patronymic: null,
    birth_date: null,
    residence_address: null,
    birth_place: null,
    passport_series_number: null,
    passport_issued_date: null,
    passport_issued_by: null,
    registration_address: null,
  };

  const auditRow = {
    id: 'al-1',
    created_at: '2026-01-01T10:00:00Z',
    user: { id: 'u-1', label: 'Иванов Иван' },
    user_role: 'admin',
    action: 'update',
    entity: 'clients',
    entity_id: 'c-1',
    entity_label: 'Иванов Иван',
    changes: null,
  };

  const clientRow = {
    id: 'client-1',
    name: 'Иван Петров',
    phone: '+79990000002',
    email: null,
    channel: 'telegram',
    created_at: '2026-01-01T10:00:00Z',
    updated_at: '2026-01-01T10:00:00Z',
    archived: false,
    notification_enabled: true,
  };

  /** Run a parse expecting it to throw a ZodError (the fail-closed escape
   *  type — never an ApiError, which response-validation errors predate). */
  function expectZodError(schema: z.ZodTypeAny, data: unknown): void {
    let thrown: unknown = undefined;
    try {
      schema.parse(data);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ZodError);
    expect(thrown).not.toBeInstanceOf(ApiError);
  }

  // ── negatives: an unknown value fails the whole response ─────────────────

  it('VisitResponseSchema: unknown status → ZodError for the whole response', () => {
    expectZodError(VisitResponseSchema, { ...visitRow, status: 'confirmed' }); // dead Wave-5 RecordStatus value
    expectZodError(VisitResponseSchema, { ...visitRow, status: 'no_show' });
  });

  it('RecordResponseSchema: unknown status → ZodError (record status carries VisitStatus)', () => {
    expectZodError(RecordResponseSchema, { ...recordRow, status: 'confirmed' });
  });

  it('RecordViewResponseSchema inherits the tightened status (extend)', () => {
    expect(RecordViewResponseSchema.parse(recordViewRow).status).toBe('waiting');
    expectZodError(RecordViewResponseSchema, { ...recordViewRow, status: 'bogus' });
  });

  it('PaymentResponseSchema: unknown method → ZodError; null still parses (backend enum | None)', () => {
    expectZodError(PaymentResponseSchema, { ...paymentRow, method: 'crypto' });
    expect(PaymentResponseSchema.parse({ ...paymentRow, method: null }).method).toBeNull();
  });

  it.each([
    ['StaffAccountSchema.role', StaffAccountSchema, () => ({ ...accountRow, role: 'superuser' })],
    ['AuthUserSchema.role (login body)', AuthMeSchema, () => ({
      ...authMeBody,
      user: { ...authMeBody.user, role: 'superuser' },
    })],
    ['UserResponseSchema.role', UserResponseSchema, () => ({ ...userRow, role: 'owner' })],
    ['MyProfileSchema.role', MyProfileSchema, () => ({ ...profileRow, role: 'superuser' })],
  ])('%s: unknown role → ZodError', (_name, schema, makeData) => {
    expectZodError(schema, makeData());
  });

  // ── positives: dictionary values parse (the tightening must not over-fire)

  it('VisitStatus / PaymentMethod / UserRole values all still parse', () => {
    for (const status of VisitStatusSchema.options) {
      expect(VisitResponseSchema.parse({ ...visitRow, status }).status).toBe(status);
    }
    for (const method of PaymentMethodSchema.options) {
      expect(PaymentResponseSchema.parse({ ...paymentRow, method }).method).toBe(method);
    }
    for (const role of UserRoleSchema.options) {
      expect(AuthMeSchema.parse({ ...authMeBody, user: { ...authMeBody.user, role } }).user.role).toBe(role);
    }
  });

  // #611: a card-linked client-only user carries role NULL — the admin-facing
  // account projections mirror users.role AS-IS (backend src/schemas/staff.py,
  // src/schemas/user.py); one null must not fail the whole staff list.
  it('#611: StaffAccountSchema accepts account.role: null (client-only user linked to a card)', () => {
    expect(StaffAccountSchema.parse({ ...accountRow, role: null }).role).toBeNull();
  });

  it('#611: UserResponseSchema accepts role: null (PATCH /users/:id on a client-only account)', () => {
    expect(UserResponseSchema.parse({ ...userRow, role: null }).role).toBeNull();
  });

  // ── counter-cases: the deliberate §3.3 exceptions stay strings ───────────

  it('ClientResponseSchema.channel: arbitrary legacy strings still parse (backend #60 junk)', () => {
    expect(ClientResponseSchema.parse({ ...clientRow, channel: 'instagram' }).channel).toBe('instagram');
    expect(ClientResponseSchema.parse({ ...clientRow, channel: null }).channel).toBeNull();
  });

  it('AuditLogResponseSchema.user_role: arbitrary historical strings still parse (journal snapshot)', () => {
    expect(AuditLogResponseSchema.parse({ ...auditRow, user_role: 'superuser' }).user_role).toBe('superuser');
  });

  it('PaymentTotalsResponseSchema.totals: free-form string keys stay (backend dict[str, int])', () => {
    const parsed = PaymentTotalsResponseSchema.parse({ totals: { cash: 1, weird_unknown: 2 } });
    expect(parsed.totals).toEqual({ cash: 1, weird_unknown: 2 });
  });
});

// ─── StaffResponse (GH #266 — composite staff card) ─────────────────────────

const validStaffMasterSection = {
  specialty: 'живопись, керамика', // GH #599: display string — titles joined «, » alphabetically
  specialty_ids: [ // GH #599: the id set rides along in the SAME title order
    '5f8a1c2d-000a-4000-8000-00000000000a',
    '5f8a1c2d-000b-4000-8000-00000000000b',
  ],
  color: '#5B8C7A',
  archived: false,
  created_at: '2024-01-15T10:00:00Z',
  updated_at: '2024-06-01T12:00:00Z',
};

const validStaff = {
  id: '5f8a1c2d-0001-4000-8000-000000000001',
  first_name: 'Анна',
  last_name: 'Иванова',
  avatar_url: 'https://example.com/avatar.jpg',
  sort_order: 0,
  master: validStaffMasterSection,
  position_ids: ['master', '5f8a1c2d-0007-4000-8000-000000000007'],
  has_user: false, // T8 Gap B: no linked account row (backend always emits it)
  account: null, // #348: no linked account → the block is null
  archived: false,
  created_at: '2024-01-15T10:00:00Z',
  updated_at: '2024-06-01T12:00:00Z',
};

const validStaffAccount = {
  id: 'u-staff-1', // users.id — the address for patchUser/issuePasswordLink (#348)
  phone: '+79991234567',
  role: 'master',
  password_is_set: false,
  is_active: true,
  link_expires_at: '2026-09-28T10:00:00Z', // live setup link expiry (#348)
};

describe('StaffResponseSchema', () => {
  it('parses a valid staff card with master section and positions', () => {
    const result = StaffResponseSchema.parse(validStaff);
    expect(result.id).toBe(validStaff.id);
    expect(result.first_name).toBe('Анна');
    expect(result.master?.specialty).toBe('живопись, керамика');
    expect(result.master?.specialty_ids).toEqual([
      '5f8a1c2d-000a-4000-8000-00000000000a',
      '5f8a1c2d-000b-4000-8000-00000000000b',
    ]);
    expect(result.master?.color).toBe('#5B8C7A');
    expect(result.master?.archived).toBe(false);
    expect(result.position_ids).toEqual(['master', '5f8a1c2d-0007-4000-8000-000000000007']);
    expect(result.archived).toBe(false);
  });

  it('parses a card WITHOUT master section (master: null — SMM person, S1)', () => {
    const result = StaffResponseSchema.parse({ ...validStaff, master: null });
    expect(result.master).toBeNull();
    expect(result.position_ids).toEqual(['master', '5f8a1c2d-0007-4000-8000-000000000007']);
    expect(result.archived).toBe(false);
  });

  it('parses nullable avatar_url', () => {
    const result = StaffResponseSchema.parse({ ...validStaff, avatar_url: null });
    expect(result.avatar_url).toBeNull();
  });

  it('person archive and master archive are independent (D3)', () => {
    // Person archived, master still acting — the штатное «уволен, досиживает» case.
    const result = StaffResponseSchema.parse({
      ...validStaff,
      archived: true,
      master: { ...validStaffMasterSection, archived: false },
    });
    expect(result.archived).toBe(true);
    expect(result.master?.archived).toBe(false);
  });

  it('rejects missing required field', () => {
    const { first_name: _first_name, ...without } = validStaff;
    expect(() => StaffResponseSchema.parse(without)).toThrow();
  });

  it('requires sort_order (backend always serializes it)', () => {
    const { sort_order: _sort, ...without } = validStaff;
    expect(() => StaffResponseSchema.parse(without)).toThrow();
  });

  it('serializes archived, never is_active (backend excludes the column, #207)', () => {
    // Response schemas are non-strict by convention (stray keys are dropped);
    // the CONTRACT is that the backend never emits is_active — pinned by the
    // fixtures parity test below.
    const result = StaffResponseSchema.parse({ ...validStaff, is_active: true });
    expect(result).not.toHaveProperty('is_active');
    expect(result.archived).toBe(false);
  });

  it('requires has_user (T8 Gap B: «Архивировать учётку» checkbox visibility)', () => {
    const result = StaffResponseSchema.parse({ ...validStaff, has_user: true });
    expect(result.has_user).toBe(true);
  });

  it('has_user false for a card without account', () => {
    const result = StaffResponseSchema.parse({ ...validStaff, has_user: false });
    expect(result.has_user).toBe(false);
  });

  it('has_user is required — missing field throws (backend always emits it)', () => {
    const { has_user: _h, ...without } = { ...validStaff, has_user: true };
    expect(() => StaffResponseSchema.parse(without)).toThrow();
  });

  it('parses the account block with a live link expiry (#348)', () => {
    const result = StaffResponseSchema.parse({
      ...validStaff,
      has_user: true,
      account: validStaffAccount,
    });
    expect(result.account?.id).toBe('u-staff-1');
    expect(result.account?.phone).toBe('+79991234567');
    expect(result.account?.role).toBe('master');
    expect(result.account?.password_is_set).toBe(false);
    expect(result.account?.is_active).toBe(true);
    expect(result.account?.link_expires_at).toBe('2026-09-28T10:00:00Z');
    // The block never carries the raw token — only its expiry (spec §5).
    expect(result.account).not.toHaveProperty('token');
  });

  it('account carries the users.id — the addressable key of the users vertical (#348 §5)', () => {
    // patchUser(id) / issuePasswordLink(id) call /api/v1/users/{id}; the
    // card block is the only frontend source of that id (staff.id ≠ users.id).
    const result = StaffResponseSchema.parse({
      ...validStaff,
      has_user: true,
      account: validStaffAccount,
    });
    expect(result.account?.id).toBe('u-staff-1');
    // id is REQUIRED — a backend emitting the block without it breaks the
    // «Учётка» block actions; loud zod failure beats a silent undefined.
    const { id: _id, ...withoutId } = validStaffAccount;
    expect(() =>
      StaffResponseSchema.parse({ ...validStaff, has_user: true, account: withoutId }),
    ).toThrow();
  });

  it('parses account: null (no linked account — the block is hidden in UI)', () => {
    const result = StaffResponseSchema.parse({ ...validStaff, account: null });
    expect(result.account).toBeNull();
  });

  it('parses an archived account with no live link (block stays, read-only)', () => {
    const result = StaffResponseSchema.parse({
      ...validStaff,
      has_user: true,
      account: {
        ...validStaffAccount,
        password_is_set: true,
        is_active: false, // archived account — «Учётка архивирована»
        link_expires_at: null, // no live link
      },
    });
    expect(result.account?.is_active).toBe(false);
    expect(result.account?.link_expires_at).toBeNull();
  });

  it('account is required — missing field throws (backend always emits it)', () => {
    const { account: _a, ...without } = {
      ...validStaff,
      account: validStaffAccount,
    };
    expect(() => StaffResponseSchema.parse(without)).toThrow();
  });

  it('account.id is required — the block is addressable for users-vertical calls (#348)', () => {
    const { id: _id, ...withoutId } = validStaffAccount;
    expect(() =>
      StaffResponseSchema.parse({
        ...validStaff,
        has_user: true,
        account: withoutId,
      }),
    ).toThrow();
  });
});

// ─── Staff account / users vertical (#348 spec §5) ─────────────────────────

const validUserAccount = {
  id: 'u-1',
  phone: '+79995556677',
  role: 'master',
  staff_id: 'st-1',
  password_is_set: false,
  is_active: true,
};

describe('UserResponseSchema', () => {
  it('parses the PATCH /users/:id account shape (#348 §5)', () => {
    const result = UserResponseSchema.parse(validUserAccount);
    expect(result.id).toBe('u-1');
    expect(result.phone).toBe('+79995556677');
    expect(result.role).toBe('master');
    expect(result.staff_id).toBe('st-1');
    expect(result.password_is_set).toBe(false);
    expect(result.is_active).toBe(true);
    // The account shape never carries the hash itself.
    expect(result).not.toHaveProperty('password_hash');
  });

  it('staff_id is nullable (a pure admin has no card)', () => {
    const result = UserResponseSchema.parse({ ...validUserAccount, staff_id: null });
    expect(result.staff_id).toBeNull();
  });

  it('rejects a stray password_hash (never on the wire)', () => {
    const result = UserResponseSchema.parse({
      ...validUserAccount,
      password_hash: 'argon2:secret',
    });
    expect(result).not.toHaveProperty('password_hash');
  });
});

describe('UserPhonePatchSchema', () => {
  it('parses a strict {phone} body', () => {
    const result = UserPhonePatchSchema.parse({ phone: '+79995556677' });
    expect(result.phone).toBe('+79995556677');
  });

  it('rejects extra keys (backend extra="forbid" → 422 parity)', () => {
    expect(() =>
      UserPhonePatchSchema.parse({ phone: '+79995556677', is_active: false }),
    ).toThrow();
  });
});

describe('PasswordLinkResponseSchema', () => {
  it('parses {token, expires_at} — the raw token surfaces exactly once', () => {
    const result = PasswordLinkResponseSchema.parse({
      token: 'raw-token-43-chars-urlsafe',
      expires_at: '2026-09-28T10:00:00Z',
    });
    expect(result.token).toBe('raw-token-43-chars-urlsafe');
    expect(result.expires_at).toBe('2026-09-28T10:00:00Z');
    expect(Object.keys(result).sort()).toEqual(['expires_at', 'token']);
  });
});

// ─── StaffCreate (GH #266 D5/D6 — master block, positions, account flag) ────

describe('StaffCreateSchema', () => {
  it('parses a full canonical create payload (master section + positions + account)', () => {
    const result = StaffCreateSchema.parse({
      first_name: 'Анна',
      last_name: 'Иванова',
      avatar_url: null,
      sort_order: 0,
      master: { specialty_ids: ['5f8a1c2d-000a-4000-8000-00000000000a'], color: '#5B8C7A' },
      position_ids: ['master'],
      create_user: { phone: '+79991234567' },
    });
    expect(result.master?.specialty_ids).toEqual(['5f8a1c2d-000a-4000-8000-00000000000a']);
    expect(result.create_user).toEqual({ phone: '+79991234567' });
  });

  it('defaults: no master, no positions, no account (plain SMM person)', () => {
    const result = StaffCreateSchema.parse({ first_name: 'Иван', last_name: 'Петров' });
    expect(result.master).toBeNull();
    expect(result.position_ids).toEqual([]);
    expect(result.create_user).toBe(false);
    expect(result.avatar_url).toBeNull();
    expect(result.sort_order).toBe(0);
  });

  it('accepts create_user: false explicitly', () => {
    const result = StaffCreateSchema.parse({ first_name: 'И', last_name: 'П', create_user: false });
    expect(result.create_user).toBe(false);
  });

  it('rejects create_user: true (backend expects a section object or false, never bare true)', () => {
    expect(() =>
      StaffCreateSchema.parse({ first_name: 'И', last_name: 'П', create_user: true }),
    ).toThrow();
  });

  it('master section deliberately accepts an empty id list (service-level SPECIALTY_REQUIRED)', () => {
    const result = StaffCreateSchema.parse({
      first_name: 'И',
      last_name: 'П',
      master: { specialty_ids: [], color: '' },
    });
    expect(result.master?.specialty_ids).toEqual([]);
  });

  it('rejects a stray is_active (backend extra="forbid")', () => {
    expect(() =>
      StaffCreateSchema.parse({ first_name: 'И', last_name: 'П', is_active: true }),
    ).toThrow();
  });

  it('rejects unknown fields in master section (extra="forbid")', () => {
    expect(() =>
      StaffCreateSchema.parse({
        first_name: 'И',
        last_name: 'П',
        master: { specialty_ids: ['5f8a1c2d-000a-4000-8000-00000000000a'], color: '#5B8C7A', no_such: true },
      }),
    ).toThrow();
  });

  it('master section accepts optional archived (T8 Gap A: archive via upsert)', () => {
    const result = StaffCreateSchema.parse({
      first_name: 'И',
      last_name: 'П',
      master: { specialty_ids: ['5f8a1c2d-000a-4000-8000-00000000000a'], color: '#5B8C7A', archived: true },
    });
    expect(result.master?.archived).toBe(true);
  });

  it('master section archived defaults to undefined (None = don\'t touch the flag)', () => {
    const result = StaffCreateSchema.parse({
      first_name: 'И',
      last_name: 'П',
      master: { specialty_ids: ['5f8a1c2d-000a-4000-8000-00000000000a'], color: '#5B8C7A' },
    });
    expect(result.master?.archived).toBeUndefined();
  });

  // GH #263 D10: manual role override in the account section — absent →
  // the position template decides; a sent value always wins (ручная правка).
  it('create_user accepts an optional role (GH #263 D10)', () => {
    const result = StaffCreateSchema.parse({
      first_name: 'И',
      last_name: 'П',
      create_user: { phone: '+79991234567', role: 'master' },
    });
    expect(result.create_user).toMatchObject({ phone: '+79991234567', role: 'master' });
  });

  it('create_user role defaults to undefined (None = template decides)', () => {
    const result = StaffCreateSchema.parse({ first_name: 'И', last_name: 'П' });
    expect(result.create_user).toBe(false);
    const withUser = StaffCreateSchema.parse({
      first_name: 'И',
      last_name: 'П',
      create_user: { phone: '+79991234567' },
    });
    expect(withUser.create_user).not.toHaveProperty('role');
  });

  it('rejects a role outside the UserRole enum (admin|master)', () => {
    expect(() =>
      StaffCreateSchema.parse({
        first_name: 'И',
        last_name: 'П',
        create_user: { phone: '+79991234567', role: 'superuser' },
      }),
    ).toThrow();
  });

  // #348 spec §5: create_user is PASSWORDLESS — the owner sets the password
  // via the one-time setup link; a password key must be rejected
  // (backend CreateUserSection extra="forbid" parity).
  it('rejects a password in create_user (#348 — passwordless contract)', () => {
    expect(() =>
      StaffCreateSchema.parse({
        first_name: 'И',
        last_name: 'П',
        create_user: { phone: '+79991234567', password: 'secret123' },
      }),
    ).toThrow();
  });

  // GH #263 D10 contract: the top-level role override is UPDATE-only —
  // backend StaffCreate has no such field (extra="forbid"). On create the
  // role rides ONLY inside the CreateUserSection.
  it('rejects a top-level role (update-only override; create role lives in create_user)', () => {
    expect(() =>
      StaffCreateSchema.parse({
        first_name: 'И',
        last_name: 'П',
        role: 'admin',
      }),
    ).toThrow();
  });
});

// ─── StaffUpdate / StaffPatch (PUT full / PATCH three-state master) ─────────

describe('StaffUpdateSchema', () => {
  it('accepts a full canonical update payload (card + sections replace)', () => {
    const result = StaffUpdateSchema.parse({
      first_name: 'Пётр',
      last_name: 'Иванов',
      avatar_url: null,
      sort_order: 2,
      master: { specialty_ids: ['5f8a1c2d-000b-4000-8000-00000000000b'], color: '#AABBCC' },
      position_ids: ['admin'],
    });
    expect(result.master?.specialty_ids).toEqual(['5f8a1c2d-000b-4000-8000-00000000000b']);
    expect(result.position_ids).toEqual(['admin']);
  });

  it('master: null removes the section (D7 — blocked by activities server-side)', () => {
    const result = StaffUpdateSchema.parse({ first_name: 'П', last_name: 'И', master: null });
    expect(result.master).toBeNull();
  });

  it('has NO create_user (create-only flag, backend StaffUpdate)', () => {
    expect(() =>
      StaffUpdateSchema.parse({
        first_name: 'П',
        last_name: 'И',
        create_user: { phone: '+79991234567', password: 'x' },
      }),
    ).toThrow();
  });

  it('rejects a stray is_active (backend extra="forbid")', () => {
    expect(() =>
      StaffUpdateSchema.parse({ first_name: 'П', last_name: 'И', is_active: true }),
    ).toThrow();
  });

  // GH #263 D10: manual role override rides the PUT body — explicit beats
  // the position template; undefined = the template decides.
  it('accepts an optional role (GH #263 D10 manual override)', () => {
    const result = StaffUpdateSchema.parse({
      first_name: 'П',
      last_name: 'И',
      role: 'admin',
    });
    expect(result.role).toBe('admin');
  });

  it('role defaults to undefined (template decides when omitted)', () => {
    const result = StaffUpdateSchema.parse({ first_name: 'П', last_name: 'И' });
    expect(result.role).toBeUndefined();
  });

  it('rejects a role outside the UserRole enum (admin|master)', () => {
    expect(() =>
      StaffUpdateSchema.parse({ first_name: 'П', last_name: 'И', role: 'superuser' }),
    ).toThrow();
  });
});

describe('StaffPatchSchema', () => {
  it('accepts a partial payload (only sent keys)', () => {
    const result = StaffPatchSchema.parse({ first_name: 'Пётр' });
    expect(result.first_name).toBe('Пётр');
    expect(result.last_name).toBeUndefined();
    expect(result.master).toBeUndefined();
    expect(result.position_ids).toBeUndefined();
  });

  it('master is three-state: absent = keep, null = remove, payload = upsert', () => {
    expect(StaffPatchSchema.parse({}).master).toBeUndefined();
    expect(StaffPatchSchema.parse({ master: null }).master).toBeNull();
    expect(
      StaffPatchSchema.parse({
        master: { specialty_ids: ['5f8a1c2d-000a-4000-8000-00000000000a'], color: '#111111' },
      }).master,
    ).toEqual({ specialty_ids: ['5f8a1c2d-000a-4000-8000-00000000000a'], color: '#111111' });
  });
});

// ─── MasterViewResponse (GH #266 D8 — read-only /masters view) ──────────────

const validMasterView = {
  id: '5f8a1c2d-0001-4000-8000-000000000001', // = staff_id
  first_name: 'Анна',
  last_name: 'Иванова',
  specialty: 'живопись',
  color: '#FF6B6B',
  avatar_url: 'https://example.com/avatar.jpg',
  sort_order: 0,
  archived: false,
  created_at: '2024-01-15T10:00:00Z',
  updated_at: '2024-06-01T12:00:00Z',
};

describe('MasterViewResponseSchema', () => {
  it('parses a valid acting-master view row', () => {
    const result: MasterViewResponse = MasterViewResponseSchema.parse(validMasterView);
    expect(result.id).toBe(validMasterView.id);
    expect(result.specialty).toBe('живопись');
    expect(result.sort_order).toBe(0);
  });

  it('parses nullable avatar_url', () => {
    const result = MasterViewResponseSchema.parse({ ...validMasterView, avatar_url: null });
    expect(result.avatar_url).toBeNull();
  });

  it('rejects missing required field', () => {
    const { specialty: _specialty, ...without } = validMasterView;
    expect(() => MasterViewResponseSchema.parse(without)).toThrow();
  });

  it('parses archived flag (GH #267: mirrors masters.is_active)', () => {
    const result: MasterViewResponse = MasterViewResponseSchema.parse({
      ...validMasterView,
      archived: true,
    });
    expect(result.archived).toBe(true);
    expect(MasterViewResponseSchema.parse(validMasterView).archived).toBe(false);
  });

  it('rejects missing archived field', () => {
    const { archived: _archived, ...without } = validMasterView;
    expect(() => MasterViewResponseSchema.parse(without)).toThrow();
  });

  it('view carries NO position (positions live on the staff card, D8)', () => {
    // Response schemas are non-strict by convention (stray keys are dropped);
    // the CONTRACT is that the backend never emits this field.
    const result = MasterViewResponseSchema.parse({
      ...validMasterView,
      position: 'мастер',
    });
    expect(result).not.toHaveProperty('position');
  });
});

// ─── PositionResponse (GH #266 D4 — positions dictionary) ───────────────────

const validPosition = {
  id: 'master', // built-ins carry fixed string ids; user-defined get uuids
  title: 'Мастер',
  is_system: true,
  created_at: '2024-01-15T10:00:00Z',
  updated_at: '2024-06-01T12:00:00Z',
};

describe('PositionResponseSchema', () => {
  it('parses a built-in system position (fixed string id)', () => {
    const result = PositionResponseSchema.parse(validPosition);
    expect(result.id).toBe('master');
    expect(result.title).toBe('Мастер');
    expect(result.is_system).toBe(true);
  });

  it('parses a user-defined position (uuid id, is_system false)', () => {
    const result = PositionResponseSchema.parse({
      ...validPosition,
      id: '5f8a1c2d-0009-4000-8000-000000000009',
      title: 'СММ',
      is_system: false,
    });
    expect(result.is_system).toBe(false);
  });

  it('rejects missing required field', () => {
    const { title: _title, ...without } = validPosition;
    expect(() => PositionResponseSchema.parse(without)).toThrow();
  });

  it('dictionary has NO archived field (not archive-aware)', () => {
    // Response schemas are non-strict by convention (stray keys are dropped);
    // the CONTRACT is that the backend never emits archived for positions.
    const result = PositionResponseSchema.parse({ ...validPosition, archived: false });
    expect(result).not.toHaveProperty('archived');
  });
});

// ─── PositionCreate / PositionUpdate / PositionPatch (D4 write contract) ────

describe('PositionCreateSchema', () => {
  it('parses a canonical title payload', () => {
    const result = PositionCreateSchema.parse({ title: 'СММ-менеджер' });
    expect(result.title).toBe('СММ-менеджер');
  });

  it('rejects an empty title (bounds: 1–100)', () => {
    expect(() => PositionCreateSchema.parse({ title: '' })).toThrow();
  });

  it('rejects a title longer than 100 chars (bounds: 1–100)', () => {
    expect(() => PositionCreateSchema.parse({ title: 'д'.repeat(101) })).toThrow();
  });

  it('accepts exactly 100 chars (upper bound inclusive)', () => {
    expect(PositionCreateSchema.parse({ title: 'д'.repeat(100) }).title).toHaveLength(100);
  });

  it('rejects a missing title', () => {
    expect(() => PositionCreateSchema.parse({})).toThrow();
  });

  it('rejects a non-string title', () => {
    expect(() => PositionCreateSchema.parse({ title: 42 })).toThrow();
  });

  it('rejects unknown fields (strict — backend extra="forbid")', () => {
    expect(() => PositionCreateSchema.parse({ title: 'СММ', is_system: false })).toThrow();
  });
});

describe('PositionUpdateSchema', () => {
  it('accepts a full canonical update payload (title)', () => {
    const result = PositionUpdateSchema.parse({ title: 'Ведущий мастер' });
    expect(result.title).toBe('Ведущий мастер');
  });

  it('enforces the same title bounds 1–100 as create', () => {
    expect(() => PositionUpdateSchema.parse({ title: '' })).toThrow();
    expect(() => PositionUpdateSchema.parse({ title: 'д'.repeat(101) })).toThrow();
  });

  it('rejects a stray is_active (backend 422 parity, extra="forbid")', () => {
    expect(() => PositionUpdateSchema.parse({ title: 'СММ', is_active: true })).toThrow();
  });

  it('rejects update missing required title (PUT = full replace)', () => {
    expect(() => PositionUpdateSchema.parse({})).toThrow();
  });
});

describe('PositionPatchSchema', () => {
  it('accepts a partial payload (only title)', () => {
    const result = PositionPatchSchema.parse({ title: 'SMM-менеджер' });
    expect(result.title).toBe('SMM-менеджер');
  });

  it('accepts an empty object (change nothing)', () => {
    const result = PositionPatchSchema.parse({});
    expect(result.title).toBeUndefined();
  });

  it('still enforces title bounds on a partial payload', () => {
    expect(() => PositionPatchSchema.parse({ title: '' })).toThrow();
    expect(() => PositionPatchSchema.parse({ title: 'д'.repeat(101) })).toThrow();
  });

  it('keeps strictness on partial (unknown fields still rejected)', () => {
    expect(() => PositionPatchSchema.parse({ is_system: true })).toThrow();
  });
});

// ─── SpecialtyResponse (GH #599 — studio direction dictionary) ──────────────
// Mirror of the positions dictionary minus the system-row machinery: every
// specialty is user-defined (uuid id, no is_system, no PUT — rename is PATCH).

const validSpecialty = {
  id: '5f8a1c2d-000a-4000-8000-00000000000a',
  title: 'Живопись',
  created_at: '2024-01-15T10:00:00Z',
  updated_at: '2024-06-01T12:00:00Z',
};

describe('SpecialtyResponseSchema', () => {
  it('parses a dictionary row (uuid id)', () => {
    const result = SpecialtyResponseSchema.parse(validSpecialty);
    expect(result.id).toBe('5f8a1c2d-000a-4000-8000-00000000000a');
    expect(result.title).toBe('Живопись');
  });

  it('rejects missing required field', () => {
    const { title: _title, ...without } = validSpecialty;
    expect(() => SpecialtyResponseSchema.parse(without)).toThrow();
  });

  it('dictionary has NO archived field (not archive-aware)', () => {
    // Response schemas are non-strict by convention (stray keys are dropped);
    // the CONTRACT is that the backend never emits archived for specialties.
    const result = SpecialtyResponseSchema.parse({ ...validSpecialty, archived: false });
    expect(result).not.toHaveProperty('archived');
  });

  it('dictionary has NO is_system field (every row is user-defined — unlike positions)', () => {
    const result = SpecialtyResponseSchema.parse({ ...validSpecialty, is_system: false });
    expect(result).not.toHaveProperty('is_system');
  });
});

describe('SpecialtyCreateSchema', () => {
  it('parses a canonical title payload', () => {
    const result = SpecialtyCreateSchema.parse({ title: 'Керамика' });
    expect(result.title).toBe('Керамика');
  });

  it('rejects an empty title (bounds: 1–100)', () => {
    expect(() => SpecialtyCreateSchema.parse({ title: '' })).toThrow();
  });

  it('rejects a title longer than 100 chars (bounds: 1–100)', () => {
    expect(() => SpecialtyCreateSchema.parse({ title: 'ж'.repeat(101) })).toThrow();
  });

  it('accepts exactly 100 chars (upper bound inclusive)', () => {
    expect(SpecialtyCreateSchema.parse({ title: 'ж'.repeat(100) }).title).toHaveLength(100);
  });

  it('rejects a missing title', () => {
    expect(() => SpecialtyCreateSchema.parse({})).toThrow();
  });

  it('rejects a non-string title', () => {
    expect(() => SpecialtyCreateSchema.parse({ title: 42 })).toThrow();
  });

  it('rejects unknown fields (strict — backend extra="forbid")', () => {
    expect(() => SpecialtyCreateSchema.parse({ title: 'Живопись', is_system: false })).toThrow();
  });
});

describe('SpecialtyPatchSchema', () => {
  it('accepts a rename payload (title)', () => {
    const result = SpecialtyPatchSchema.parse({ title: 'Гончарное дело' });
    expect(result.title).toBe('Гончарное дело');
  });

  it('accepts an empty object (absent title = keep current)', () => {
    const result = SpecialtyPatchSchema.parse({});
    expect(result.title).toBeUndefined();
  });

  it('still enforces title bounds on a partial payload', () => {
    expect(() => SpecialtyPatchSchema.parse({ title: '' })).toThrow();
    expect(() => SpecialtyPatchSchema.parse({ title: 'ж'.repeat(101) })).toThrow();
  });

  it('keeps strictness on partial (unknown fields still rejected)', () => {
    expect(() => SpecialtyPatchSchema.parse({ is_system: true })).toThrow();
  });
});

// ─── LocationResponse ──────────────────────────────────────────────────────

const validLocation = {
  id: 'loc-1',
  title: 'Студия на Невском',
  kind: 'studio' as const,
  address: 'Невский пр. 28',
  description: 'Уютная студия',
  // GH #854: payment-terms for notification templates (seed leaves NULL).
  payment: null,
  capacity: 10,
  yandex_map_url: 'https://yandex.ru/maps/...',
  review_url: 'https://yandex.ru/reviews/...',
  record_info: 'Запись по телефону',
  image_url: 'https://example.com/studio.jpg',
  is_public: true, // GH #601: web-visibility flag (true = shown on the site)
  archived: false,
  created_at: '2024-01-15T10:00:00Z',
  updated_at: '2024-06-01T12:00:00Z',
};

describe('LocationResponseSchema', () => {
  it('parses a valid location response', () => {
    const result = LocationResponseSchema.parse(validLocation);
    expect(result.id).toBe('loc-1');
    expect(result.title).toBe('Студия на Невском');
    expect(result.capacity).toBe(10);
  });

  it('parses location with nullable fields', () => {
    const data = { ...validLocation, address: null, description: null };
    const result = LocationResponseSchema.parse(data);
    expect(result.address).toBeNull();
    expect(result.description).toBeNull();
  });

  it('rejects missing title', () => {
    const { title: _title, ...without } = validLocation;
    expect(() => LocationResponseSchema.parse(without)).toThrow();
  });

  it('parses location with location_hint', () => {
    const data = { ...validLocation, location_hint: 'Вход со двора' };
    const result = LocationResponseSchema.parse(data);
    expect(result.location_hint).toBe('Вход со двора');
  });

  it('parses location without location_hint (field absent)', () => {
    // Schema has location_hint as optional, so parsing should succeed without it
    const result = LocationResponseSchema.parse(validLocation);
    expect(result.location_hint).toBeUndefined();
  });

  it('parses location with sort_order', () => {
    const data = { ...validLocation, sort_order: 5 };
    const result = LocationResponseSchema.parse(data);
    expect(result.sort_order).toBe(5);
  });

  it('defaults sort_order to undefined when absent', () => {
    const result = LocationResponseSchema.parse(validLocation);
    expect(result.sort_order).toBeUndefined();
  });

  it('parses location with short_title', () => {
    const data = { ...validLocation, short_title: 'Гранд' };
    const result = LocationResponseSchema.parse(data);
    expect(result.short_title).toBe('Гранд');
  });

  it('parses location without short_title (field absent)', () => {
    const result = LocationResponseSchema.parse(validLocation);
    expect(result.short_title).toBeUndefined();
  });

  // GH #601: web-visibility flag — true = shown on the client site.
  it('parses location with is_public false (hidden from the site)', () => {
    const data = { ...validLocation, is_public: false };
    const result = LocationResponseSchema.parse(data);
    expect(result.is_public).toBe(false);
  });

  it('rejects non-boolean is_public', () => {
    const data = { ...validLocation, is_public: 'yes' };
    expect(() => LocationResponseSchema.parse(data)).toThrow();
  });

  it('parses location with null short_title', () => {
    const data = { ...validLocation, short_title: null };
    const result = LocationResponseSchema.parse(data);
    expect(result.short_title).toBeNull();
  });

  // GH #551: read stays unbounded — legacy rows above the 0–99 write bound
  // (e.g. capacity 150 written before rev.3) must keep parsing.
  it('parses a legacy capacity above 99 (read unbounded, GH #551)', () => {
    const result = LocationResponseSchema.parse({ ...validLocation, capacity: 150 });
    expect(result.capacity).toBe(150);
  });
});

// ─── ServiceResponse ────────────────────────────────────────────────────────

const validTariff = {
  id: 'tariff-1',
  service_id: 'service-1',
  title: 'Взрослый',
  description: 'Билет для взрослого',
  price: 2500,
  audience: 'all' as const,
  tariff_type: 'group' as const,
};

const validTag = {
  id: 'tag-1',
  title: 'масло',
};

// GH #223: nested material payload on ServiceResponse (read shape, spec §4/§5).
const validServiceMaterialItem = {
  id: 'material-1',
  title: 'Акварель',
  description: 'Акварельные краски',
  note: 'бумага 300 г',
};

const validService = {
  id: 'service-1',
  title: 'Мастер-класс по живописи',
  use_online_title: false,
  online_title: null,
  description: 'Научитесь писать маслом',
  image_url: 'https://example.com/painting.jpg',
  specialty_id: '5f8a1c2d-000a-4000-8000-00000000000a', // GH #599: the dictionary reference
  specialty: 'живопись', // GH #599: read-only display string from the link (kept)
  min_age: 6,
  max_age: 99,
  duration: 180,
  record_info: 'Запись за 24 часа',
  tariffs: [validTariff],
  tags: [validTag],
  materials: [validServiceMaterialItem],
  is_public: true, // GH #606: web-visibility flag (true = shown on the site)
  archived: false,
  created_at: '2024-01-15T10:00:00Z',
  updated_at: '2024-06-01T12:00:00Z',
};

describe('ServiceResponseSchema', () => {
  it('parses a valid service response with nested tariffs and tags', () => {
    const result = ServiceResponseSchema.parse(validService);
    expect(result.id).toBe('service-1');
    expect(result.title).toBe('Мастер-класс по живописи');
    expect(result.specialty_id).toBe('5f8a1c2d-000a-4000-8000-00000000000a');
    expect(result.specialty).toBe('живопись');
    expect(result.min_age).toBe(6);
    expect(result.max_age).toBe(99);
    expect(result.duration).toBe(180);
    expect(result.tariffs).toHaveLength(1);
    expect(result.tariffs[0].title).toBe('Взрослый');
    expect(result.tariffs[0].price).toBe(2500);
    expect(result.tags).toHaveLength(1);
    expect(result.tags[0].title).toBe('масло');
  });

  it('parses service with empty tariffs and tags', () => {
    const data = { ...validService, tariffs: [], tags: [] };
    const result = ServiceResponseSchema.parse(data);
    expect(result.tariffs).toHaveLength(0);
    expect(result.tags).toHaveLength(0);
  });

  it('strips legacy material_hint from service responses (GH #223 Task 13)', () => {
    // material_hint is retired: a legacy backend response still carrying the
    // key must parse, and the parsed result must not expose the field.
    const data = { ...validService, material_hint: 'Принести фартук' };
    const result = ServiceResponseSchema.parse(data);
    expect('material_hint' in result).toBe(false);
  });

  it('parses service without material_hint (field absent)', () => {
    // When field is absent and schema uses .optional(), parse should still succeed
    const result = ServiceResponseSchema.parse(validService);
    expect('material_hint' in result).toBe(false);
  });

  // ─── GH #223: nested materials (read shape, spec §4/§5) ───

  it('parses service with materials (GH #223)', () => {
    const result = ServiceResponseSchema.parse(validService);
    expect(result.materials).toHaveLength(1);
    expect(result.materials[0].id).toBe('material-1');
    expect(result.materials[0].title).toBe('Акварель');
    expect(result.materials[0].description).toBe('Акварельные краски');
    expect(result.materials[0].note).toBe('бумага 300 г');
  });

  it('defaults materials to [] when absent (GH #223)', () => {
    const { materials: _materials, ...noMaterials } = validService;
    const result = ServiceResponseSchema.parse(noMaterials);
    expect(result.materials).toEqual([]);
  });

  it('parses material item with null note (GH #223)', () => {
    const data = { ...validService, materials: [{ ...validServiceMaterialItem, note: null }] };
    const result = ServiceResponseSchema.parse(data);
    expect(result.materials[0].note).toBeNull();
  });

  // ─── GH #284: tariff audience (read shape) ───

  it('parses tariff audience (kid/adult/all)', () => {
    const data = {
      ...validService,
      tariffs: [
        { ...validTariff, id: 'tariff-kid', audience: 'kid' },
        { ...validTariff, id: 'tariff-adult', audience: 'adult' },
        { ...validTariff, id: 'tariff-all', audience: 'all' },
      ],
    };
    const result = ServiceResponseSchema.parse(data);
    expect(result.tariffs.map(t => t.audience)).toEqual(['kid', 'adult', 'all']);
  });

  it('rejects a tariff response without audience (backend always sends it)', () => {
    const { audience: _audience, ...noAudience } = validTariff;
    const data = { ...validService, tariffs: [noAudience] };
    expect(() => ServiceResponseSchema.parse(data)).toThrow();
  });

  it('rejects an unknown audience value (422 contract)', () => {
    const data = { ...validService, tariffs: [{ ...validTariff, audience: 'senior' }] };
    expect(() => ServiceResponseSchema.parse(data)).toThrow();
  });

  // ─── #676: tariff type (read shape) ───

  it('parses tariff_type (group/individual)', () => {
    const data = {
      ...validService,
      tariffs: [
        { ...validTariff, id: 'tariff-group', tariff_type: 'group' },
        { ...validTariff, id: 'tariff-individual', tariff_type: 'individual' },
      ],
    };
    const result = ServiceResponseSchema.parse(data);
    expect(result.tariffs.map(t => t.tariff_type)).toEqual(['group', 'individual']);
  });

  it('rejects a tariff response without tariff_type (backend always sends it, #676 loud failure)', () => {
    const { tariff_type: _tariffType, ...noType } = validTariff;
    const data = { ...validService, tariffs: [noType] };
    expect(() => ServiceResponseSchema.parse(data)).toThrow();
  });

  it('rejects an unknown tariff_type value (#676 — 422 contract)', () => {
    const data = { ...validService, tariffs: [{ ...validTariff, tariff_type: 'corporate' }] };
    expect(() => ServiceResponseSchema.parse(data)).toThrow();
  });

  // ─── GH #606: web-visibility flag (mirror of the #601 location tests) ───

  it('parses service with is_public false (hidden from the site, GH #606)', () => {
    const result = ServiceResponseSchema.parse({ ...validService, is_public: false });
    expect(result.is_public).toBe(false);
  });

  it('rejects non-boolean is_public (GH #606)', () => {
    const data = { ...validService, is_public: 'yes' };
    expect(() => ServiceResponseSchema.parse(data)).toThrow();
  });
});

// ─── ServicePublicTariffSchema (#606 trio + #676 type) ─────────────────────

describe('ServicePublicTariffSchema', () => {
  const validPublicTariff = {
    id: 'tariff-1',
    title: 'Взрослый',
    description: 'Индивидуальное занятие с мастером',
    price: 2500,
    tariff_type: 'group' as const,
  };

  it('parses the showcase quartet: id/title/price + tariff_type (#676)', () => {
    const result = ServicePublicTariffSchema.parse(validPublicTariff);
    expect(result).toEqual(validPublicTariff);
    const individual = ServicePublicTariffSchema.parse({ ...validPublicTariff, tariff_type: 'individual' });
    expect(individual.tariff_type).toBe('individual');
  });

  it('carries the tariff description since 07.12.2026 (owner decision — booking form)', () => {
    const result = ServicePublicTariffSchema.parse(validPublicTariff);
    expect(result.description).toBe('Индивидуальное занятие с мастером');
    // Nullable: пустое описание в базе едет как null.
    const noDescription = ServicePublicTariffSchema.parse({ ...validPublicTariff, description: null });
    expect(noDescription.description).toBeNull();
  });

  it('rejects a public tariff without tariff_type (backend always sends it — loud failure, #676)', () => {
    const { tariff_type: _tariffType, ...noType } = validPublicTariff;
    expect(() => ServicePublicTariffSchema.parse(noType)).toThrow();
  });

  it('rejects an unknown tariff_type value (#676 — 422 contract)', () => {
    expect(() => ServicePublicTariffSchema.parse({ ...validPublicTariff, tariff_type: 'corporate' })).toThrow();
  });

  it('staff-only fields stay outside the public tariff shape', () => {
    // audience/service_id never leave the anonymous dictionary (#606);
    // the parsed row must not carry them. description ЕДЕТ с 07.12.2026.
    const result = ServicePublicTariffSchema.parse(validPublicTariff);
    expect('audience' in result).toBe(false);
    expect('service_id' in result).toBe(false);
  });
});

// ─── ServiceMaterialItemSchema (GH #223) ───────────────────────────────────

describe('ServiceMaterialItemSchema', () => {
  it('parses a valid nested material item', () => {
    const result = ServiceMaterialItemSchema.parse(validServiceMaterialItem);
    expect(result.id).toBe('material-1');
    expect(result.title).toBe('Акварель');
    expect(result.description).toBe('Акварельные краски');
    expect(result.note).toBe('бумага 300 г');
  });

  it('accepts null note', () => {
    const result = ServiceMaterialItemSchema.parse({ ...validServiceMaterialItem, note: null });
    expect(result.note).toBeNull();
  });

  it('rejects missing note (backend always serializes it)', () => {
    const { note: _note, ...noNote } = validServiceMaterialItem;
    expect(() => ServiceMaterialItemSchema.parse(noNote)).toThrow();
  });

  it('rejects missing title', () => {
    const { title: _title, ...noTitle } = validServiceMaterialItem;
    expect(() => ServiceMaterialItemSchema.parse(noTitle)).toThrow();
  });
});

// ─── ServiceMaterialLinkSchema (GH #223, write shape spec §4) ───────────────

describe('ServiceMaterialLinkSchema', () => {
  it('parses a link with a note', () => {
    const result = ServiceMaterialLinkSchema.parse({ material_id: 'material-1', note: 'бумага 300 г' });
    expect(result.material_id).toBe('material-1');
    expect(result.note).toBe('бумага 300 г');
  });

  it('parses a link without note (optional)', () => {
    const result = ServiceMaterialLinkSchema.parse({ material_id: 'material-1' });
    expect(result.note).toBeUndefined();
  });

  it('parses a link with null note (clears the note, spec §4)', () => {
    const result = ServiceMaterialLinkSchema.parse({ material_id: 'material-1', note: null });
    expect(result.note).toBeNull();
  });

  it('rejects missing material_id', () => {
    expect(() => ServiceMaterialLinkSchema.parse({ note: 'без id' })).toThrow();
  });
});

// ─── ActivityCreate ─────────────────────────────────────────────────────────

const validActivityCreate = {
  master_id: 'master-1',
  service_id: 'service-1',
  location_id: 'loc-1',
  start: '2024-12-25T14:00:00Z',
  duration: 180,
  capacity: 10,
  is_private: false,
  comment: 'Комментарий',
  record_info: 'Запись обязательна',
};

describe('ActivityCreateSchema', () => {
  it('parses a valid activity create request', () => {
    const result = ActivityCreateSchema.parse(validActivityCreate);
    expect(result.master_id).toBe('master-1');
    expect(result.service_id).toBe('service-1');
    expect(result.start).toBe('2024-12-25T14:00:00Z');
    expect(result.duration).toBe(180);
    expect(result.is_private).toBe(false);
  });

  it('accepts minimal input without optional fields', () => {
    const minimal = {
      master_id: 'master-1',
      service_id: 'service-1',
      location_id: 'loc-1',
      start: '2024-12-25T14:00:00Z',
      duration: 180,
      capacity: 10,
    };
    const result = ActivityCreateSchema.parse(minimal);
    expect(result.is_private).toBeUndefined();
    expect(result.comment).toBeUndefined();
    expect(result.record_info).toBeUndefined();
  });

  it('rejects missing required fields', () => {
    const { master_id: _master_id, ...without } = validActivityCreate;
    expect(() => ActivityCreateSchema.parse(without)).toThrow();
  });

  // ─── GH #551: write bounds 0–99 (0 = «запись закрыта») ───
  // ActivityPatchSchema inherits via .partial(); response schemas stay unbounded.
  it('accepts capacity 0 and 99 (write bounds 0–99, GH #551)', () => {
    expect(ActivityCreateSchema.parse({ ...validActivityCreate, capacity: 0 }).capacity).toBe(0);
    expect(ActivityCreateSchema.parse({ ...validActivityCreate, capacity: 99 }).capacity).toBe(99);
  });

  it('rejects capacity -1 and 100 (write bounds 0–99, GH #551)', () => {
    expect(() => ActivityCreateSchema.parse({ ...validActivityCreate, capacity: -1 })).toThrow();
    expect(() => ActivityCreateSchema.parse({ ...validActivityCreate, capacity: 100 })).toThrow();
  });
});

// ─── ActivityPatch (GH #142) ────────────────────────────────────────────────

describe('ActivityPatchSchema', () => {
  it('parses a minimal partial payload (only start)', () => {
    const result = ActivityPatchSchema.parse({ start: '2026-09-03T10:30:00' });
    expect(result.start).toBe('2026-09-03T10:30:00');
    expect(result.master_id).toBeUndefined();
  });

  it('accepts occupied (wire anomaly — ignored by backend on PATCH)', () => {
    const result = ActivityPatchSchema.parse({ start: '2026-09-03T10:30:00', occupied: 3 });
    expect(result.occupied).toBe(3);
  });

  it('accepts any partial subset of ActivityCreate fields', () => {
    const patch: ActivityPatch = { duration: 120, capacity: 8, comment: 'новый' };
    const result = ActivityPatchSchema.parse(patch);
    expect(result.duration).toBe(120);
    expect(result.capacity).toBe(8);
    expect(result.comment).toBe('новый');
  });
});

// ─── ActivityResponse ───────────────────────────────────────────────────────

const validActivityResponse = {
  ...validActivityCreate,
  id: 'activity-1',
  created_at: '2024-06-01T12:00:00Z',
  updated_at: '2024-06-01T12:00:00Z',
  occupied: 3,
};

describe('ActivityResponseSchema', () => {
  it('parses a valid activity response', () => {
    const result = ActivityResponseSchema.parse(validActivityResponse);
    expect(result.id).toBe('activity-1');
    expect(result.occupied).toBe(3);
    expect(result).not.toHaveProperty('is_active');
  });

  it('rejects activity without occupied', () => {
    const { occupied: _, ...dataWithoutOccupied } = validActivityResponse;
    expect(() => ActivityResponseSchema.parse(dataWithoutOccupied)).toThrow();
  });
});

// ─── PhotoResponse (GH #211: 4-owner model, visitor_id removed) ─────────────

const validPhoto = {
  id: 'photo-1',
  filename: 'workshop-2024.jpg',
  client_id: 'client-1',
  service_id: 'service-1',
  activity_id: 'activity-1',
  location_id: 'location-1',
  is_public: true,
  tags: [{ id: 'tag-1', title: 'керамика' }],
  client_name: 'Иван Петров',
  created_at: '2024-06-01T12:00:00Z',
  updated_at: '2024-06-01T12:00:00Z',
};

describe('PhotoResponseSchema', () => {
  it('parses a valid photo response', () => {
    const result = PhotoResponseSchema.parse(validPhoto);
    expect(result.id).toBe('photo-1');
    expect(result.filename).toBe('workshop-2024.jpg');
    expect(result.client_id).toBe('client-1');
    expect(result.service_id).toBe('service-1');
    expect(result.activity_id).toBe('activity-1');
    expect(result.location_id).toBe('location-1');
    expect(result.is_public).toBe(true);
    expect(result.tags).toEqual([{ id: 'tag-1', title: 'керамика' }]);
    expect(result.client_name).toBe('Иван Петров');
  });

  it('parses photo with null owner fields and client_name', () => {
    const data = {
      ...validPhoto,
      client_id: null,
      service_id: null,
      activity_id: null,
      location_id: null,
      client_name: null,
      tags: [],
    };
    const result = PhotoResponseSchema.parse(data);
    expect(result.client_id).toBeNull();
    expect(result.location_id).toBeNull();
    expect(result.client_name).toBeNull();
    expect(result.tags).toEqual([]);
  });

  it('rejects visitor_id on the type (dropped in GH #211)', () => {
    const p: PhotoResponse = validPhoto;
    // @ts-expect-error visitor_id no longer exists on PhotoResponse
    expect(p.visitor_id).toBeUndefined();
  });

  it('rejects missing required field', () => {
    const { id: _id, ...without } = validPhoto;
    expect(() => PhotoResponseSchema.parse(without)).toThrow();
  });
});

describe('PhotoPublicResponseSchema (#493: ADR-015 audience schema)', () => {
  it('accepts the minimal public shape with string tags', () => {
    const parsed = PhotoPublicResponseSchema.parse({
      id: 'p1',
      filename: '/images/gallery/p1.jpg',
      tags: ['масло', 'акварель'],
    });
    expect(parsed.tags).toEqual(['масло', 'акварель']);
  });

  it('preserves managed public variant URLs', () => {
    const variants = {
      preview_url: '/api/v1/public/photos/p1/file/preview',
      large_url: '/api/v1/public/photos/p1/file/large',
    };
    expect(PhotoPublicResponseSchema.parse({ id: 'p1', filename: 'p1.jpg', ...variants }))
      .toMatchObject(variants);
  });

  it('defaults tags to [] and strips owner keys (zod non-strict)', () => {
    const parsed = PhotoPublicResponseSchema.parse({ id: 'p2', filename: 'f.jpg' });
    expect(parsed.tags).toEqual([]);
    const withOwner = PhotoPublicResponseSchema.parse({
      id: 'p2', filename: 'f.jpg', client_id: null,
    } as never) as Record<string, unknown>;
    expect(withOwner).not.toHaveProperty('client_id'); // extra keys stripped, owner data never typed
  });
});

describe('LocationPublicResponseSchema (#601: ADR-015 audience schema)', () => {
  it('accepts the 5-field public dictionary row', () => {
    const parsed = LocationPublicResponseSchema.parse({
      id: 'l1',
      title: 'Альпика',
      kind: 'studio',
      short_title: 'alpika',
      address: 'Альпика, 1 этаж',
      location_hint: '1 этаж, светлая студия с панорамными окнами',
    });
    expect(parsed).toStrictEqual({
      id: 'l1',
      title: 'Альпика',
      kind: 'studio',
      short_title: 'alpika',
      address: 'Альпика, 1 этаж',
      location_hint: '1 этаж, светлая студия с панорамными окнами',
    });
  });

  it('accepts null address/location_hint and strips staff-only keys (zod non-strict)', () => {
    const parsed = LocationPublicResponseSchema.parse({
      id: 'l2',
      title: 'Поляна 1389',
      kind: 'studio',
      short_title: '1389',
      address: null,
      location_hint: null,
      capacity: 30,
      is_public: true,
      archived: false,
    } as never) as Record<string, unknown>;
    expect(parsed).not.toHaveProperty('capacity'); // extra keys stripped — staff data never typed
    expect(parsed).not.toHaveProperty('is_public');
  });

  it('accepts short_title — the schedule-link key (#708)', () => {
    const parsed = LocationPublicResponseSchema.parse({
      id: 'l4',
      title: 'Гранд Отель Поляна',
      kind: 'studio',
      short_title: 'grand',
      address: null,
      location_hint: null,
    });
    expect(parsed.short_title).toBe('grand');
  });

  it('accepts a null short_title — studio without a link key (#708)', () => {
    const parsed = LocationPublicResponseSchema.parse({
      id: 'l5',
      title: 'Альпика',
      kind: 'studio',
      short_title: null,
      address: null,
      location_hint: null,
    });
    expect(parsed.short_title).toBeNull();
  });

  it('rejects a row missing title', () => {
    expect(() =>
      LocationPublicResponseSchema.parse({ id: 'l3', kind: 'studio', address: null, location_hint: null }),
    ).toThrow();
  });

  it('list schema parses the dictionary as a bare array (no envelope)', () => {
    const rows = LocationPublicListResponseSchema.parse([
      { id: 'l1', title: 'А', kind: 'studio', short_title: null, address: null, location_hint: null },
    ]);
    expect(rows).toHaveLength(1);
  });
});

describe('PhotoCreateSchema / PhotoUpdateSchema (GH #211 4-owner model)', () => {
  // Backend PhotoCreate (schemas/photo.py): filename required; owner slots
  // client_id/service_id/activity_id/location_id all optional-null; NO
  // visitor_id (dropped in GH #211).
  it('parses a create payload with the 4 owner slots', () => {
    const result = PhotoCreateSchema.parse({
      filename: 'a.jpg',
      client_id: 'client-1',
      service_id: null,
      activity_id: null,
      location_id: null,
      is_public: true,
      tag_ids: ['tag-1'],
    });
    expect(result.filename).toBe('a.jpg');
    expect(result.client_id).toBe('client-1');
    expect(result.is_public).toBe(true);
    expect(result.tag_ids).toEqual(['tag-1']);
  });

  it('rejects visitor_id on the PhotoCreate type', () => {
    const data: PhotoCreate = { filename: 'a.jpg', is_public: true, tag_ids: [] };
    // @ts-expect-error visitor_id no longer exists on PhotoCreate
    expect(data.visitor_id).toBeUndefined();
  });

  it('PhotoUpdateSchema accepts a partial payload (PATCH-like)', () => {
    const result = PhotoUpdateSchema.parse({ location_id: 'loc-1' });
    expect(result.location_id).toBe('loc-1');
  });
});

describe('PhotoListResponseSchema (GH #211)', () => {
  it('parses a paginated photo envelope', () => {
    const result = PhotoListResponseSchema.parse({
      items: [validPhoto],
      total: 1,
      page: 1,
      per_page: 20,
    });
    expect(result.items).toHaveLength(1);
    expect(result.items[0].id).toBe('photo-1');
    expect(result.total).toBe(1);
    expect(result.page).toBe(1);
    expect(result.per_page).toBe(20);
  });

  it('rejects envelope with malformed photo item', () => {
    expect(() =>
      PhotoListResponseSchema.parse({
        items: [{ id: 'p-1', filename: 'a.jpg' }],
        total: 1,
        page: 1,
        per_page: 20,
      }),
    ).toThrow();
  });
});

// ─── VisitResponse ──────────────────────────────────────────────────────────

const validVisit: VisitResponse = {
  id: 'visit-1',
  record_id: 'record-1',
  visitor_id: 'visitor-1',
  price: 2500,
  custom_price: null,
  status: 'waiting',
  created_at: '2024-06-01T12:00:00Z',
  updated_at: '2024-06-01T12:00:00Z',
};

describe('VisitResponseSchema', () => {
  it('parses a valid visit response', () => {
    const result = VisitResponseSchema.parse(validVisit);
    expect(result.id).toBe('visit-1');
    expect(result.record_id).toBe('record-1');
    expect(result.visitor_id).toBe('visitor-1');
    expect(result.price).toBe(2500);
    expect(result.status).toBe('waiting');
  });

  it('rejects missing required field', () => {
    const { id: _id, ...without } = validVisit;
    expect(() => VisitResponseSchema.parse(without)).toThrow();
  });
});

// ─── RecordResponse ────────────────────────────────────────────────────────

const validRecord: RecordResponse = {
  id: 'record-1',
  activity_id: 'activity-1',
  client_id: 'client-1',
  status: 'waiting', // VisitStatus value (#480 §3.3): 'confirmed' was a stale fixture string, never on the wire
  seats: 2,
  comment: 'VIP guests',
  custom_price: null,
  source: 'staff',
  created_at: '2024-06-01T12:00:00Z',
  updated_at: '2024-06-01T12:00:00Z',
  visits: [validVisit],
};

describe('RecordResponseSchema', () => {
  it('parses a valid record response with nested visits', () => {
    const result = RecordResponseSchema.parse(validRecord);
    expect(result.id).toBe('record-1');
    expect(result.activity_id).toBe('activity-1');
    expect(result.client_id).toBe('client-1');
    expect(result.status).toBe('waiting');
    expect(result.seats).toBe(2);
    expect(result.comment).toBe('VIP guests');
    expect(result.visits).toHaveLength(1);
    expect(result.visits[0].id).toBe('visit-1');
  });

  it('parses record with null client_id and comment', () => {
    const data = { ...validRecord, client_id: null, comment: null };
    const result = RecordResponseSchema.parse(data);
    expect(result.client_id).toBeNull();
    expect(result.comment).toBeNull();
  });

  it('parses record with empty visits', () => {
    const data = { ...validRecord, visits: [] };
    const result = RecordResponseSchema.parse(data);
    expect(result.visits).toHaveLength(0);
  });

  it('rejects missing required field', () => {
    const { id: _id, ...without } = validRecord;
    expect(() => RecordResponseSchema.parse(without)).toThrow();
  });

  it('requires source — creation-only provenance (GH #761)', () => {
    expectZodError(RecordResponseSchema, { ...validRecord, source: undefined });
    expect(RecordResponseSchema.parse({ ...validRecord, source: 'site' }).source).toBe('site');
  });
});

// ─── RecordCreate (GH #482: notify flag — manual mirror of the backend contract) ───

describe('RecordCreateSchema (#482)', () => {
  it('keeps the notify flag in the parsed payload', () => {
    const parsed = RecordCreateSchema.parse({
      activity_id: 'a-1',
      notify: true,
      visits: [{ price: 1000 }], // visits required (GH #479 mirror: list[VisitItem])
    });
    expect(parsed.notify).toBe(true);
  });

  it('keeps notify optional — legacy payloads without the flag still parse', () => {
    const parsed = RecordCreateSchema.parse({
      activity_id: 'a-1',
      visits: [{ price: 1000 }], // visits required (GH #479 mirror: list[VisitItem])
    });
    expect(parsed.notify).toBeUndefined();
  });
});

// ─── RecordViewResponse (GH #213: composite read endpoint display fields) ───

const recordViewVisit: VisitResponse = {
  id: 'visit-1',
  record_id: 'record-1',
  visitor_id: 'visitor-1',
  price: 2500,
  custom_price: null,
  status: 'waiting',
  created_at: '2024-06-01T12:00:00Z',
  updated_at: '2024-06-01T12:00:00Z',
};

const validRecordView: RecordView = {
  id: 'record-1',
  activity_id: 'activity-1',
  client_id: 'client-1',
  status: 'waiting', // VisitStatus value (#480 §3.3)
  seats: 2,
  comment: 'VIP guests',
  custom_price: null,
  source: 'staff',
  created_at: '2024-06-01T12:00:00Z',
  updated_at: '2024-06-01T12:00:00Z',
  visits: [recordViewVisit],
  client_name: 'Иван Петров',
  activity_start: '2024-12-25T14:00:00',
  service_title: 'Мастер-класс по живописи',
  master_name: 'Иванова Анна',
  location_name: 'Студия на Невском',
  master_color: '#FF6B6B',
  is_private: false,
  paid: 5000,
};

describe('RecordViewResponseSchema', () => {
  it('parses a valid record view response with all display fields', () => {
    const result = RecordViewResponseSchema.parse(validRecordView);
    expect(result.id).toBe('record-1');
    expect(result.visits).toHaveLength(1);
    expect(result.client_name).toBe('Иван Петров');
    expect(result.activity_start).toBe('2024-12-25T14:00:00');
    expect(result.service_title).toBe('Мастер-класс по живописи');
    expect(result.master_name).toBe('Иванова Анна');
    expect(result.location_name).toBe('Студия на Невском');
    expect(result.master_color).toBe('#FF6B6B');
    expect(result.is_private).toBe(false);
    expect(result.paid).toBe(5000);
  });

  it('parses record view with null display fields and paid 0', () => {
    const data = {
      ...validRecordView,
      client_id: null,
      client_name: null,
      activity_start: null,
      service_title: null,
      master_name: null,
      location_name: null,
      master_color: null,
      paid: 0,
    };
    const result = RecordViewResponseSchema.parse(data);
    expect(result.client_name).toBeNull();
    expect(result.activity_start).toBeNull();
    expect(result.service_title).toBeNull();
    expect(result.master_name).toBeNull();
    expect(result.location_name).toBeNull();
    expect(result.master_color).toBeNull();
    expect(result.paid).toBe(0);
  });

  it('rejects record view missing a display field', () => {
    const { is_private: _, ...without } = validRecordView;
    expect(() => RecordViewResponseSchema.parse(without)).toThrow();
  });

  it('rejects record view missing base RecordResponse fields', () => {
    const { id: _, ...without } = validRecordView;
    expect(() => RecordViewResponseSchema.parse(without)).toThrow();
  });

  it('rejects non-integer paid', () => {
    const data = { ...validRecordView, paid: 100.5 };
    expect(() => RecordViewResponseSchema.parse(data)).toThrow();
  });

  it('RecordView is a valid type', () => {
    const r: RecordView = validRecordView;
    expect(r.paid).toBe(5000);
  });
});

// ─── RecordCreateSchema / RecordUpdateSchema (GH #479 — mirror alignment) ──

describe('RecordCreateSchema', () => {
  it('parses a canonical admin create (visitor_id-based visits)', () => {
    const result = RecordCreateSchema.parse({
      activity_id: 'a-1',
      client_id: 'c-1',
      visits: [
        { visitor_id: 'v-1', tariff_id: 't-1', price: 3500 },
        { tariff_id: 't-1', price: 3500 }, // anonymous seat — no visitor_id
      ],
    });
    expect(result.visits).toHaveLength(2);
    expect(result.visits[0]?.visitor_id).toBe('v-1');
    expect(result.visits[0]?.tariff_id).toBe('t-1');
  });

  it('accepts name-based visits (name/age/tariff_id — web contract)', () => {
    const result = RecordCreateSchema.parse({
      activity_id: 'a-1',
      phone: '+79991234567',
      visits: [
        { name: 'Мария', age: 8, tariff_id: 't-kid', price: 2500 },
        { name: 'Петр', age: null, tariff_id: null, price: 2500 },
      ],
    });
    expect(result.visits[0]?.name).toBe('Мария');
    expect(result.visits[0]?.age).toBe(8);
    expect(result.visits[0]?.tariff_id).toBe('t-kid');
    expect(result.visits[1]?.age).toBeNull();
    expect(result.visits[1]?.tariff_id).toBeNull();
  });

  it('keeps visit price required (optional price is #499)', () => {
    expect(() =>
      RecordCreateSchema.parse({
        activity_id: 'a-1',
        visits: [{ name: 'Мария', tariff_id: 't-kid' }],
      }),
    ).toThrow();
  });

  it('rejects record-level status (backend 422 parity, extra="forbid")', () => {
    expect(() =>
      RecordCreateSchema.parse({
        activity_id: 'a-1',
        visits: [],
        status: 'confirmed',
      }),
    ).toThrow();
  });

  it('rejects record-level seats (seats = len(visits), server-computed)', () => {
    expect(() =>
      RecordCreateSchema.parse({
        activity_id: 'a-1',
        visits: [],
        seats: 2,
      }),
    ).toThrow();
  });

  it('rejects a payload without visits (backend: required list)', () => {
    expect(() => RecordCreateSchema.parse({ activity_id: 'a-1' })).toThrow();
  });

  it('RecordCreate type rejects status/seats (dropped from the mirror)', () => {
    const data: RecordCreate = {
      activity_id: 'a-1',
      visits: [{ visitor_id: 'v-1', price: 1000 }],
    };
    // @ts-expect-error status no longer exists on RecordCreate
    expect(data.status).toBeUndefined();
    // @ts-expect-error seats no longer exists on RecordCreate
    expect(data.seats).toBeUndefined();
  });
});

describe('RecordUpdateSchema', () => {
  it('parses a full-replacement PUT payload (activity_id + visits)', () => {
    const result = RecordUpdateSchema.parse({
      activity_id: 'a-1',
      client_id: 'c-1',
      comment: 'перенос',
      custom_price: 5000,
      visits: [{ visitor_id: 'v-1', tariff_id: 't-1', price: 3500 }],
    });
    expect(result.activity_id).toBe('a-1');
    expect(result.custom_price).toBe(5000);
  });

  it('accepts name-based visits (shared VisitItem contract)', () => {
    const result = RecordUpdateSchema.parse({
      activity_id: 'a-1',
      visits: [{ name: 'Мария', age: 8, tariff_id: 't-kid', price: 2500 }],
    });
    expect(result.visits[0]?.name).toBe('Мария');
  });

  it('requires activity_id (own PUT contract, NOT Create.partial())', () => {
    expect(() =>
      RecordUpdateSchema.parse({ visits: [{ price: 1000 }] }),
    ).toThrow();
  });

  it('rejects a payload without visits (full replacement needs the list)', () => {
    expect(() =>
      RecordUpdateSchema.parse({ activity_id: 'a-1', comment: null }),
    ).toThrow();
  });

  it('rejects record-level status/seats and create-only phone', () => {
    expect(() =>
      RecordUpdateSchema.parse({
        activity_id: 'a-1',
        visits: [],
        status: 'confirmed',
      }),
    ).toThrow();
    expect(() =>
      RecordUpdateSchema.parse({
        activity_id: 'a-1',
        visits: [],
        seats: 2,
      }),
    ).toThrow();
    expect(() =>
      RecordUpdateSchema.parse({
        activity_id: 'a-1',
        visits: [],
        phone: '+79991234567',
      }),
    ).toThrow();
  });

  it('RecordUpdate type rejects seats (dropped from the mirror)', () => {
    const data: RecordUpdate = {
      activity_id: 'a-1',
      visits: [{ price: 1000 }],
    };
    // @ts-expect-error seats no longer exists on RecordUpdate
    expect(data.seats).toBeUndefined();
  });
});

// ─── ClientResponse ────────────────────────────────────────────────────────

const validClient = {
  id: 'client-1',
  name: 'Иван Петров',
  phone: '+79991234567',
  email: null,
  channel: 'phone',
  created_at: '2024-06-01T12:00:00Z',
  updated_at: '2024-06-01T12:00:00Z',
  archived: false,
  notification_enabled: true,
};

describe('ClientResponseSchema', () => {
  it('parses a valid client response', () => {
    const result = ClientResponseSchema.parse(validClient);
    expect(result.id).toBe('client-1');
    expect(result.name).toBe('Иван Петров');
    expect(result.phone).toBe('+79991234567');
    expect(result.channel).toBe('phone');
    expect(result.archived).toBe(false);
  });

  it('rejects missing required field', () => {
    const { id: _id, ...without } = validClient;
    expect(() => ClientResponseSchema.parse(without)).toThrow();
  });
});

// ─── ClientUpdateSchema (GH #201, #207 — is_active removed) ───────────────

describe('ClientUpdateSchema', () => {
  it('accepts a full canonical update payload', () => {
    const result = ClientUpdateSchema.parse({
      name: 'Иван', phone: '+79991234567', email: null,
      channel: 'telegram',
    });
    expect(result.channel).toBe('telegram');
  });

  it('accepts all-null personal fields (deliberate wipe)', () => {
    const result = ClientUpdateSchema.parse({
      name: null, phone: null, email: null, channel: null,
    });
    expect(result.channel).toBeNull();
  });

  it('rejects a stray is_active (backend 422 parity, extra="forbid")', () => {
    expect(() =>
      ClientUpdateSchema.parse({
        name: 'Иван', phone: null, email: null, channel: null, is_active: true,
      }),
    ).toThrow();
  });

  it('rejects a missing personal field (required keys)', () => {
    expect(() =>
      ClientUpdateSchema.parse({
        name: 'Иван', phone: null, channel: null,
      } as never),
    ).toThrow();
  });

  it('rejects an invalid channel string', () => {
    expect(() =>
      ClientUpdateSchema.parse({
        name: null, phone: null, email: null,
        channel: 'instagram',
      }),
    ).toThrow();
  });
});

// ─── PaymentResponse ───────────────────────────────────────────────────────

const validPayment: PaymentResponse = {
  id: 'payment-1',
  record_id: 'record-1',
  amount: 5000,
  method: 'card',
  cashbox_id: null,
  cashbox_name: null,
  created_at: '2024-06-01T12:00:00Z',
  updated_at: '2024-06-01T12:00:00Z',
};

describe('PaymentResponseSchema', () => {
  it('parses a valid payment response', () => {
    const result = PaymentResponseSchema.parse(validPayment);
    expect(result.id).toBe('payment-1');
    expect(result.record_id).toBe('record-1');
    expect(result.amount).toBe(5000);
    expect(result.method).toBe('card');
  });

  it('parses payment with null method', () => {
    const data = { ...validPayment, method: null };
    const result = PaymentResponseSchema.parse(data);
    expect(result.method).toBeNull();
  });

  it('rejects missing required field', () => {
    const { id: _id, ...without } = validPayment;
    expect(() => PaymentResponseSchema.parse(without)).toThrow();
  });

  // #850: the cashbox pair rides from the assigned cashbox — both null on a
  // legacy payment (the fixture above), both filled for a custom cashbox
  // (method reads null there — the bridge only carries built-in legacy
  // codes). The backend serializes the None defaults ALWAYS, so an absent
  // key is a contract violation, not an optional legacy marker (#817).
  it('#850: parses the nullable cashbox pair — legacy nulls and a custom cashbox', () => {
    const legacy = PaymentResponseSchema.parse(validPayment);
    expect(legacy.cashbox_id).toBeNull();
    expect(legacy.cashbox_name).toBeNull();

    const cashboxId = '5f8a1c2d-0000-4000-8000-0000000000c1';
    const custom = PaymentResponseSchema.parse({
      ...validPayment,
      cashbox_id: cashboxId,
      cashbox_name: 'Студийная касса',
      method: null,
    });
    expect(custom.cashbox_id).toBe(cashboxId);
    expect(custom.cashbox_name).toBe('Студийная касса');
    expect(custom.method).toBeNull();

    const { cashbox_id: _c, ...withoutCashboxId } = validPayment;
    expect(() => PaymentResponseSchema.parse(withoutCashboxId)).toThrow();
    const { cashbox_name: _n, ...withoutCashboxName } = validPayment;
    expect(() => PaymentResponseSchema.parse(withoutCashboxName)).toThrow();
  });
});

// ─── Payment cashbox write contract (#850 — mirrors backend PaymentBase) ───
// Exactly one of cashbox_id / method on create (neither → 422
// CASHBOX_REQUIRED server-side); on update both may be absent (the pair
// absent → the cashbox stays unchanged) but never both together. Explicit
// nulls count as absent — the backend counts only non-null values.

describe('Payment cashbox write contract (#850)', () => {
  const cashboxId = '5f8a1c2d-0000-4000-8000-0000000000c1';

  it('create accepts exactly one source: cashbox_id alone or method alone', () => {
    expect(PaymentCreateSchema.parse({ record_id: 'r-1', amount: 100, cashbox_id: cashboxId }).cashbox_id).toBe(cashboxId);
    expect(PaymentCreateSchema.parse({ record_id: 'r-1', amount: 100, method: 'cash' }).method).toBe('cash');
    // Explicit null on the unchosen side counts as absent.
    expect(
      PaymentCreateSchema.parse({ record_id: 'r-1', amount: 100, cashbox_id: cashboxId, method: null }).cashbox_id,
    ).toBe(cashboxId);
    expect(
      PaymentCreateSchema.parse({ record_id: 'r-1', amount: 100, method: 'cash', cashbox_id: null }).method,
    ).toBe('cash');
  });

  it('create rejects both sources together and neither (CASHBOX_REQUIRED parity)', () => {
    expect(() =>
      PaymentCreateSchema.parse({ record_id: 'r-1', amount: 100, cashbox_id: cashboxId, method: 'cash' }),
    ).toThrow();
    expect(() => PaymentCreateSchema.parse({ record_id: 'r-1', amount: 100 })).toThrow();
    // Two explicit nulls = neither chosen.
    expect(() =>
      PaymentCreateSchema.parse({ record_id: 'r-1', amount: 100, cashbox_id: null, method: null }),
    ).toThrow();
    // A malformed cashbox_id is a field-level rejection (UUID).
    expect(() =>
      PaymentCreateSchema.parse({ record_id: 'r-1', amount: 100, cashbox_id: 'cashbox-1' }),
    ).toThrow();
  });

  it('update leaves both sources optional, but forbids the pair together', () => {
    // Absent pair = the cashbox stays unchanged; explicit nulls likewise.
    expect(PaymentUpdateSchema.parse({}).cashbox_id).toBeUndefined();
    expect(PaymentUpdateSchema.parse({ cashbox_id: null, method: null }).cashbox_id).toBeNull();
    expect(PaymentUpdateSchema.parse({ amount: 3000 }).amount).toBe(3000);
    expect(PaymentUpdateSchema.parse({ cashbox_id: cashboxId }).cashbox_id).toBe(cashboxId);
    expect(PaymentUpdateSchema.parse({ method: 'transfer' }).method).toBe('transfer');
    expect(() =>
      PaymentUpdateSchema.parse({ cashbox_id: cashboxId, method: 'cash' }),
    ).toThrow();
  });
});

// ─── Type exports compile check ────────────────────────────────────────────

describe('Type exports', () => {
  it('StaffResponse is a valid type', () => {
    const s: StaffResponse = validStaff;
    expect(s.first_name).toBe('Анна');
  });

  it('MasterViewResponse is a valid type', () => {
    const m: MasterViewResponse = validMasterView;
    expect(m.specialty).toBe('живопись');
  });

  it('LocationResponse is a valid type', () => {
    const l: LocationResponse = validLocation;
    expect(l.title).toBe('Студия на Невском');
  });

  it('ServiceResponse is a valid type', () => {
    const s: ServiceResponse = validService;
    expect(s.title).toBe('Мастер-класс по живописи');
  });

  it('ActivityCreate is a valid type', () => {
    const a: ActivityCreate = validActivityCreate;
    expect(a.master_id).toBe('master-1');
  });

  it('ActivityResponse is a valid type', () => {
    const a: ActivityResponse = validActivityResponse;
    expect(a.occupied).toBe(3);
  });

  it('PhotoResponse is a valid type', () => {
    const p: PhotoResponse = validPhoto;
    expect(p.filename).toBe('workshop-2024.jpg');
    expect(p.client_name).toBe('Иван Петров');
  });

  it('VisitResponse is a valid type', () => {
    const v: VisitResponse = validVisit;
    expect(v.record_id).toBe('record-1');
  });

  it('RecordResponse is a valid type', () => {
    const r: RecordResponse = validRecord;
    expect(r.activity_id).toBe('activity-1');
  });

  it('ClientResponse is a valid type', () => {
    const c: ClientResponse = validClient;
    expect(c.name).toBe('Иван Петров');
  });

  it('PaymentResponse is a valid type', () => {
    const p: PaymentResponse = validPayment;
    expect(p.amount).toBe(5000);
  });

  it('ServiceCreate input accepts minimal fields (defaults apply)', () => {
    const s: z.input<typeof ServiceCreateSchema> = {
      title: 'Рисование',
      duration: 120,
      specialty_id: '5f8a1c2d-000a-4000-8000-00000000000a', // GH #599: required reference
    };
    const parsed = ServiceCreateSchema.parse(s);
    expect(parsed.title).toBe('Рисование');
    expect(parsed.description).toBe('');
  });

  it('ServiceUpdate is a valid type', () => {
    const s: ServiceUpdate = {
      title: 'Обновлённое название',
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
    expect(s.title).toBe('Обновлённое название');
  });

  it('LocationCreate input accepts minimal fields (defaults apply)', () => {
    const l: z.input<typeof LocationCreateSchema> = {
      title: 'Новая студия',
      capacity: 20,
    };
    const parsed = LocationCreateSchema.parse(l);
    expect(parsed.title).toBe('Новая студия');
    expect(parsed.address).toBe('');
    // GH #854: payment defaults to the empty string like the other text
    // fields (clearing stores '' — never NULL).
    expect(parsed.payment).toBe('');
  });

  it('LocationUpdate is a valid type', () => {
    const l: LocationUpdate = {
      title: 'Обновлённая студия',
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
    };
    expect(l.title).toBe('Обновлённая студия');
  });

  it('TariffCreate input accepts minimal fields', () => {
    const t: z.input<typeof TariffCreateSchema> = {
      title: 'Взрослый',
      price: 2500,
    };
    const parsed = TariffCreateSchema.parse(t);
    expect(parsed.title).toBe('Взрослый');
    expect(parsed.description).toBe('');
  });
});

// ─── TariffCreateSchema ──────────────────────────────────────────────────

const validTariffCreate = {
  title: 'Детский',
  description: 'Билет для ребёнка',
  price: 1500,
};

describe('TariffCreateSchema', () => {
  it('parses a valid tariff create request', () => {
    const result = TariffCreateSchema.parse(validTariffCreate);
    expect(result.title).toBe('Детский');
    expect(result.description).toBe('Билет для ребёнка');
    expect(result.price).toBe(1500);
  });

  it('defaults description to empty string', () => {
    const data = { title: 'Стандарт', price: 2000 };
    const result = TariffCreateSchema.parse(data);
    expect(result.description).toBe('');
  });

  it('rejects negative price', () => {
    const data = { title: 'Бесплатный', price: -100 };
    expect(() => TariffCreateSchema.parse(data)).toThrow();
  });

  // ─── GH #284: tariff audience (write shape) ───

  it('defaults audience to "all" when absent', () => {
    const data = { title: 'Единый', price: 2000 };
    const result = TariffCreateSchema.parse(data);
    expect(result.audience).toBe('all');
  });

  it('accepts explicit audience values', () => {
    const result = TariffCreateSchema.parse({ title: 'Детский', price: 1500, audience: 'kid' });
    expect(result.audience).toBe('kid');
    const result2 = TariffCreateSchema.parse({ title: 'Взрослый', price: 2500, audience: 'adult' });
    expect(result2.audience).toBe('adult');
  });

  it('rejects an unknown audience value', () => {
    const data = { title: 'Стандарт', price: 2000, audience: 'senior' };
    expect(() => TariffCreateSchema.parse(data)).toThrow();
  });

  // ─── #676: tariff type (write shape) ───

  it('defaults tariff_type to "group" when absent', () => {
    const data = { title: 'Групповой', price: 2000 };
    const result = TariffCreateSchema.parse(data);
    expect(result.tariff_type).toBe('group');
  });

  it('accepts explicit tariff_type values', () => {
    const result = TariffCreateSchema.parse({ title: 'Индивидуальный', price: 5000, tariff_type: 'individual' });
    expect(result.tariff_type).toBe('individual');
    const result2 = TariffCreateSchema.parse({ title: 'Групповой', price: 2000, tariff_type: 'group' });
    expect(result2.tariff_type).toBe('group');
  });

  it('rejects an unknown tariff_type value', () => {
    const data = { title: 'Стандарт', price: 2000, tariff_type: 'corporate' };
    expect(() => TariffCreateSchema.parse(data)).toThrow();
  });

  // ─── GH #357: optional tariff id on the write shape (diff key on update) ───

  it('preserves id through parse so it reaches the request', () => {
    const data = { ...validTariffCreate, id: 'tariff-42' };
    const result = TariffCreateSchema.parse(data);
    expect(result.id).toBe('tariff-42');
  });

  it('still parses without id (create flow) and leaves it undefined', () => {
    const result = TariffCreateSchema.parse(validTariffCreate);
    expect(result.id).toBeUndefined();
  });
});

// ─── ServiceCreateSchema ─────────────────────────────────────────────────

const validServiceCreate = {
  title: 'Мастер-класс по глине',
  specialty_id: '5f8a1c2d-000b-4000-8000-00000000000b', // GH #599: the direction reference (required)
  duration: 90,
};

describe('ServiceCreateSchema', () => {
  it('parses a valid service create request with defaults', () => {
    const result = ServiceCreateSchema.parse(validServiceCreate);
    expect(result.title).toBe('Мастер-класс по глине');
    expect(result.duration).toBe(90);
    expect(result.description).toBe('');
    expect(result.image_url).toBe('');
    expect(result.specialty_id).toBe('5f8a1c2d-000b-4000-8000-00000000000b');
    expect(result.min_age).toBe(0);
    expect(result.max_age).toBe(18);
    expect(result.record_info).toBe('');
    expect(result.use_online_title).toBe(false);
    expect(result.online_title).toBeNull();
    expect(result.tariffs).toEqual([]);
    expect(result.tag_ids).toEqual([]);
  });

  it('specialty_id is REQUIRED (GH #599 — no default; a service must reference a direction)', () => {
    const { specialty_id: _id, ...without } = validServiceCreate;
    expect(() => ServiceCreateSchema.parse(without)).toThrow();
  });

  it('parses with all fields provided', () => {
    const data = {
      title: 'Рисование маслом',
      description: 'Учимся рисовать',
      image_url: 'https://example.com/img.jpg',
      specialty_id: '5f8a1c2d-000a-4000-8000-00000000000a',
      min_age: 6,
      max_age: 14,
      duration: 180,
      record_info: 'Запись за сутки',
      tariffs: [{ title: 'Взрослый', price: 3000 }],
      tag_ids: ['tag-1', 'tag-2'],
    };
    const result = ServiceCreateSchema.parse(data);
    expect(result.title).toBe('Рисование маслом');
    expect(result.tariffs).toHaveLength(1);
    expect(result.tag_ids).toHaveLength(2);
  });

  it('rejects empty title', () => {
    const data = { title: '', duration: 90 };
    expect(() => ServiceCreateSchema.parse(data)).toThrow();
  });

  it('rejects missing duration', () => {
    const { duration: _duration, ...data } = validServiceCreate;
    expect(() => ServiceCreateSchema.parse(data)).toThrow();
  });

  it('rejects duration < 15', () => {
    const data = { title: 'Короткий', duration: 10 };
    expect(() => ServiceCreateSchema.parse(data)).toThrow();
  });

  it('rejects duration > 480', () => {
    const data = { title: 'Длинный', duration: 481 };
    expect(() => ServiceCreateSchema.parse(data)).toThrow();
  });

  // ─── GH #223: materials links on write (spec §4) ───

  it('defaults materials to [] when absent (GH #223)', () => {
    const result = ServiceCreateSchema.parse(validServiceCreate);
    expect(result.materials).toEqual([]);
  });

  it('accepts materials links (GH #223)', () => {
    const data = {
      ...validServiceCreate,
      materials: [{ material_id: 'material-1', note: 'бумага 300 г' }, { material_id: 'material-2' }],
    };
    const result = ServiceCreateSchema.parse(data);
    expect(result.materials).toHaveLength(2);
    expect(result.materials[0]).toEqual({ material_id: 'material-1', note: 'бумага 300 г' });
    expect(result.materials[1].material_id).toBe('material-2');
  });

  it('rejects a materials link without material_id (GH #223)', () => {
    const data = { ...validServiceCreate, materials: [{ note: 'без id' }] };
    expect(() => ServiceCreateSchema.parse(data)).toThrow();
  });

  // ─── GH #606: web visibility (mirror of the #601 location defaults) ───

  it('defaults is_public to true when absent (GH #606: default = visible)', () => {
    const result = ServiceCreateSchema.parse(validServiceCreate);
    expect(result.is_public).toBe(true);
  });

  it('accepts is_public false (GH #606: hidden from the web)', () => {
    const result = ServiceCreateSchema.parse({ ...validServiceCreate, is_public: false });
    expect(result.is_public).toBe(false);
  });
});

// ─── ServiceUpdateSchema ─────────────────────────────────────────────────

describe('ServiceUpdateSchema', () => {
  it('accepts a full canonical update payload', () => {
    const result = ServiceUpdateSchema.parse({
      title: 'Новое название',
      specialty_id: '5f8a1c2d-000a-4000-8000-00000000000a',
      duration: 90,
    });
    expect(result.title).toBe('Новое название');
  });

  it('rejects a stray is_active (backend 422 parity, extra="forbid")', () => {
    expect(() =>
      ServiceUpdateSchema.parse({
        title: 'Новое название',
        specialty_id: '5f8a1c2d-000a-4000-8000-00000000000a',
        duration: 90,
        is_active: true,
      }),
    ).toThrow();
  });

  it('rejects update missing required create fields', () => {
    expect(() => ServiceUpdateSchema.parse({})).toThrow();
  });

  it('inherits materials from ServiceCreate and defaults to [] (GH #223)', () => {
    const result = ServiceUpdateSchema.parse({
      title: 'Новое название',
      specialty_id: '5f8a1c2d-000a-4000-8000-00000000000a',
      duration: 90,
    });
    expect(result.materials).toEqual([]);
  });

  it('still rejects an unknown key alongside materials (strict, GH #223)', () => {
    expect(() =>
      ServiceUpdateSchema.parse({
        title: 'Новое название',
        specialty_id: '5f8a1c2d-000a-4000-8000-00000000000a',
        duration: 90,
        materials: [{ material_id: 'material-1' }],
        bogus: true,
      }),
    ).toThrow();
  });

  // GH #606 §3.6: the modal's canonical PUT carries the current flag value —
  // is_public must be part of the full update contract (extra="forbid" parity).
  it('accepts is_public in the full update payload (GH #606)', () => {
    const result = ServiceUpdateSchema.parse({
      title: 'Новое название',
      // GH #599 post-merge: specialty_id is required in the canonical PUT.
      specialty_id: '5f8a1c2d-000a-4000-8000-00000000000a',
      duration: 90,
      is_public: false,
    });
    expect(result.is_public).toBe(false);
  });
});

// ─── LocationCreateSchema ────────────────────────────────────────────────

const validLocationCreate = {
  title: 'Новая студия',
  capacity: 15,
};

describe('LocationCreateSchema', () => {
  it('parses a valid location create request with defaults', () => {
    const result = LocationCreateSchema.parse(validLocationCreate);
    expect(result.title).toBe('Новая студия');
    expect(result.capacity).toBe(15);
    expect(result.address).toBe('');
    expect(result.description).toBe('');
    expect(result.yandex_map_url).toBe('');
    expect(result.review_url).toBe('');
    expect(result.record_info).toBe('');
    expect(result.image_url).toBe('');
    expect(result.location_hint).toBe('');
    expect(result.tag_ids).toEqual([]);
    expect(result.is_public).toBe(true); // GH #601: default = visible
    expect(result.kind).toBe('studio');
  });

  it('accepts is_public false (GH #601: hidden from the web)', () => {
    const result = LocationCreateSchema.parse({ ...validLocationCreate, is_public: false });
    expect(result.is_public).toBe(false);
  });

  it('parses with all fields', () => {
    const data = {
      title: 'Большой зал',
      address: 'ул. Ленина 10',
      description: 'Зал на 50 человек',
      capacity: 50,
      yandex_map_url: 'https://yandex.ru/maps/xxx',
      review_url: 'https://yandex.ru/reviews/xxx',
      record_info: 'Бронирование онлайн',
      image_url: 'https://example.com/hall.jpg',
      location_hint: 'Вход с парковки',
      tag_ids: ['tag-1'],
    };
    const result = LocationCreateSchema.parse(data);
    expect(result.title).toBe('Большой зал');
    expect(result.capacity).toBe(50);
    expect(result.tag_ids).toHaveLength(1);
  });

  it('rejects empty title', () => {
    const data = { title: '', capacity: 15 };
    expect(() => LocationCreateSchema.parse(data)).toThrow();
  });

  it('rejects missing capacity', () => {
    const { capacity: _capacity, ...data } = validLocationCreate;
    expect(() => LocationCreateSchema.parse(data)).toThrow();
  });

  // ─── GH #551 rev.3: write bounds 0–99 (server 422 parity) ───
  // 0 = «вместимость не задана» — legal, no operational effect. The old
  // 1–500 range is retired; LocationUpdateSchema inherits via .strict().
  it('accepts capacity 0 («вместимость не задана», GH #551 rev.3)', () => {
    const result = LocationCreateSchema.parse({ title: 'Студия', capacity: 0 });
    expect(result.capacity).toBe(0);
  });

  it('accepts capacity 99 (upper bound inclusive)', () => {
    const result = LocationCreateSchema.parse({ title: 'Студия', capacity: 99 });
    expect(result.capacity).toBe(99);
  });

  it('rejects capacity 100 (write bounds 0–99)', () => {
    expect(() => LocationCreateSchema.parse({ title: 'Студия', capacity: 100 })).toThrow();
  });

  // ─── GH #708: short_title is the ?locations= link key — client schema ───
  // mirrors the server rule (strip → empty «не задано», else ^[A-Za-z0-9-]{1,50}$).
  it('trims short_title (edges stripped, GH #708)', () => {
    const result = LocationCreateSchema.parse({ ...validLocationCreate, short_title: '  grand ' });
    expect(result.short_title).toBe('grand');
  });

  it('rejects a Cyrillic short_title (charset, GH #708)', () => {
    expect(() =>
      LocationCreateSchema.parse({ ...validLocationCreate, short_title: 'Гранд' }),
    ).toThrow();
  });

  it('rejects a 51-char short_title (ceiling 50, GH #708)', () => {
    expect(() =>
      LocationCreateSchema.parse({ ...validLocationCreate, short_title: 'a'.repeat(51) }),
    ).toThrow();
  });
});

// ─── LocationUpdateSchema ────────────────────────────────────────────────

describe('LocationUpdateSchema', () => {
  it('accepts a full canonical update payload', () => {
    const result = LocationUpdateSchema.parse({
      title: 'Обновлённое',
      capacity: 20,
    });
    expect(result.title).toBe('Обновлённое');
  });

  // GH #601 §2.1: the modal's canonical PUT carries the current flag value —
  // is_public must be part of the full update contract (extra="forbid" parity).
  it('accepts is_public in the full update payload', () => {
    const result = LocationUpdateSchema.parse({
      title: 'Обновлённое',
      capacity: 20,
      is_public: false,
    });
    expect(result.is_public).toBe(false);
  });

  it('rejects a stray is_active (backend 422 parity, extra="forbid")', () => {
    expect(() =>
      LocationUpdateSchema.parse({ title: 'Обновлённое', capacity: 20, is_active: true }),
    ).toThrow();
  });

  it('rejects legacy tag_ids (backend PUT parity)', () => {
    expect(() =>
      LocationUpdateSchema.parse({ title: 'Обновлённое', capacity: 20, tag_ids: [] }),
    ).toThrow();
  });

  it('rejects update missing required create fields', () => {
    expect(() => LocationUpdateSchema.parse({})).toThrow();
  });
});

// ─── StaffUpdateSchema — stray is_active (kept alongside the block above) ───

describe('StaffArchiveRequestSchema', () => {
  it('accepts the D6 checkbox body', () => {
    const result = StaffArchiveRequestSchema.parse({ archive_master: false, archive_user: true });
    expect(result.archive_master).toBe(false);
    expect(result.archive_user).toBe(true);
  });

  it('both checkboxes default to true (preselected dialog, D6)', () => {
    const result = StaffArchiveRequestSchema.parse({});
    expect(result.archive_master).toBe(true);
    expect(result.archive_user).toBe(true);
  });

  it('rejects unknown fields (backend extra="forbid")', () => {
    expect(() => StaffArchiveRequestSchema.parse({ archive_master: true, x: 1 })).toThrow();
  });
});

// ─── MaterialUpdateSchema ──────────────────────────────────────────────────

describe('MaterialUpdateSchema', () => {
  it('accepts a full canonical update payload', () => {
    const result = MaterialUpdateSchema.parse({ title: 'Глина' });
    expect(result.title).toBe('Глина');
  });

  it('rejects a stray is_active (backend 422 parity, extra="forbid")', () => {
    expect(() => MaterialUpdateSchema.parse({ title: 'Глина', is_active: true })).toThrow();
  });
});

// ─── archived-inversion parity (spec #207 §16) ──────────────────────────────
// Fixtures are serialized by the backend's own Pydantic response schemas
// (same objects FastAPI emits — the dev server on :8000 was unreachable at
// capture time, so the schemas themselves were the source of truth). They
// pin the API contract: responses expose `archived` (true = in archive) and
// never `is_active`; the frontend Zod schemas must round-trip them as-is.
// regenerate (repo root, backend venv):
//   backend/.venv/bin/python packages/api-client/scripts/gen_backend_fixtures.py

describe('archived-inversion parity with backend responses (spec #207 §16)', () => {
  it.each([
    ['staff', StaffResponseSchema],
    ['location', LocationResponseSchema],
    ['service', ServiceResponseSchema],
    ['material', MaterialResponseSchema],
    ['client', ClientResponseSchema],
  ] as const)('%s: parses backend response with correct archived polarity', (entity, schema) => {
    const { active, archived } = backendFixtures[entity];
    const parsedActive = schema.parse(active);
    const parsedArchived = schema.parse(archived);
    // Active DB row (is_active=true) serializes to archived=false, and vice versa.
    expect(parsedActive.archived).toBe(false);
    expect(parsedArchived.archived).toBe(true);
  });

  it.each([
    ['staff', StaffResponseSchema],
    ['location', LocationResponseSchema],
    ['service', ServiceResponseSchema],
    ['material', MaterialResponseSchema],
    ['client', ClientResponseSchema],
  ] as const)('%s: backend response has archived, never is_active', (entity, schema) => {
    const row = backendFixtures[entity].archived;
    expect(row).toHaveProperty('archived');
    expect(row).not.toHaveProperty('is_active');
    expect(schema.parse(row).archived).toBe(true);
  });

  it('client_with_stats inherits archived from ClientResponse', () => {
    const { active, archived } = backendFixtures.client_with_stats;
    expect(ClientWithStatsSchema.parse(active).archived).toBe(false);
    expect(ClientWithStatsSchema.parse(archived).archived).toBe(true);
    expect(backendFixtures.client_with_stats.archived).not.toHaveProperty('is_active');
  });

  // ─── #850 cashboxes & operation ledger fixture parity ───────────────────
  // The directory row KEEPS `is_active` (no archived-inversion adapter on
  // this vertical — the balance/ledger aggregates ride alongside), so the
  // pair pins the raw polarity instead of the inverted `archived` flag.

  it('#850: cashbox pair parses with correct is_active polarity', () => {
    const { active, archived } = backendFixtures.cashbox;
    expect(CashboxSchema.parse(active).is_active).toBe(true);
    expect(CashboxSchema.parse(archived).is_active).toBe(false);
    // The ledger aggregates travel on the read shape (computed, not columns).
    expect(CashboxSchema.parse(active).balance_kopecks).toBe(1245000);
    expect(CashboxSchema.parse(active).operations_count).toBe(3);
  });

  it('#850: the /active row is id/name only (masters never see balances)', () => {
    const parsed = CashboxActiveItemSchema.parse(backendFixtures.cashbox_active);
    expect(Object.keys(parsed).sort()).toEqual(['id', 'name']);
    expect(parsed.name).toBe('Студийная касса');
  });

  it('#850: ledger rows parse — posting with link, manual row without', () => {
    const posting = CashboxOperationSchema.parse(backendFixtures.cashbox_operation_payment);
    expect(posting.operation_type).toBe('payment');
    expect(posting.amount_kopecks).toBe(1500000);
    expect(posting.payment).toEqual({
      id: '5f8a1c2d-0009-4000-8000-000000000009',
      record_id: 'rec-1',
    });
    const manual = CashboxOperationSchema.parse(backendFixtures.cashbox_operation_manual);
    expect(manual.operation_type).toBe('withdrawal');
    // The signed NEGATIVE row; the payment link is gone with the hard-deleted
    // payment, the reason stays (a manual row's own field).
    expect(manual.amount_kopecks).toBe(-250000);
    expect(manual.payment).toBeNull();
    expect(manual.reason).toBe('Инкассация');
  });

  it('#850: payment rows carry the nullable cashbox pair and the method bridge', () => {
    // The built-in row rides the method bridge: the built-in cashbox's
    // legacy_code + its id/name.
    const builtin = PaymentResponseSchema.parse(backendFixtures.payment_builtin_method);
    expect(builtin.method).toBe('cash');
    expect(builtin.cashbox_id).toBe('5f8a1c2d-000d-4000-8000-00000000000d');
    expect(builtin.cashbox_name).toBe('Касса (наличные)');
    // A custom-cashbox payment loses the method bridge (None for a custom
    // cashbox) but keeps the pair.
    const custom = PaymentResponseSchema.parse(backendFixtures.payment_custom_cashbox);
    expect(custom.method).toBeNull();
    expect(custom.cashbox_id).toBe('5f8a1c2d-0007-4000-8000-000000000007');
    expect(custom.cashbox_name).toBe('Студийная касса');
    // The seed's no-cashbox row: all three null.
    const orphan = PaymentResponseSchema.parse(backendFixtures.payment_no_cashbox);
    expect(orphan.cashbox_id).toBeNull();
    expect(orphan.cashbox_name).toBeNull();
    expect(orphan.method).toBeNull();
  });
});

// ─── Auth (GH #247 spec §3.6/§4.1) ────────────────────────────────────────

describe('AuthMeSchema', () => {
  const validMe = {
    user: { id: 'u-1', phone: '+79990000001', role: 'admin', master_id: null, email: null },
    permissions: ['*'],
  };

  it('parses {user, permissions} and drops a legacy master key (#845)', () => {
    const parsed = AuthMeSchema.parse(validMe);
    expect(parsed.user.role).toBe('admin');
    expect(parsed.permissions).toEqual(['*']);
    expect('master' in parsed).toBe(false);
  });

  it('parses an old body that still carries master and strips it', () => {
    const withMaster = {
      ...validMe,
      user: { ...validMe.user, master_id: 'm-1' },
      master: { first_name: 'Анна', last_name: 'Петрова' },
    };
    const parsed = AuthMeSchema.parse(withMaster);
    expect('master' in parsed).toBe(false);
    expect(parsed.user.master_id).toBe('m-1');
  });

  it('rejects a body without permissions', () => {
    expect(() => AuthMeSchema.parse({ user: validMe.user })).toThrow();
  });
});

describe('UserSettingsCreateSchema (GH #247 §3.8)', () => {
  it('user_id is optional — session-derived on the server', () => {
    const parsed = UserSettingsCreateSchema.parse({ theme: 'dark' });
    expect(parsed.theme).toBe('dark');
    expect(parsed.user_id).toBeUndefined();
  });
});

// ─── UserSettings rename parity (GH #266 T8 Gap C) ──────────────────────────
// Backend already serializes column_order_staff (masters → staff, #266);
// the client schema must follow. Required-ness is unchanged: response
// requires the field, create defaults to [].

describe('UserSettings column rename (GH #266: column_order_masters → column_order_staff)', () => {
  const validSettings = {
    id: '5f8a1c2d-0008-4000-8000-000000000008',
    user_id: '5f8a1c2d-0009-4000-8000-000000000009',
    theme: 'light',
    language: 'ru',
    column_order_staff: ['5f8a1c2d-0001-4000-8000-000000000001'],
    column_order_locations: ['5f8a1c2d-0002-4000-8000-000000000002'],
    show_archived_masters: true,
    show_archived_locations: false,
    created_at: '2024-01-15T10:00:00Z',
    updated_at: '2024-06-01T12:00:00Z',
  };

  it('UserSettingsResponseSchema parses column_order_staff (required)', () => {
    const parsed = UserSettingsResponseSchema.parse(validSettings);
    expect(parsed.column_order_staff).toEqual(['5f8a1c2d-0001-4000-8000-000000000001']);
  });

  it('UserSettingsResponseSchema rejects the old column_order_masters key (missing required field)', () => {
    const { column_order_staff: _c, ...withOld } = validSettings;
    (withOld as Record<string, unknown>).column_order_masters = [];
    expect(() => UserSettingsResponseSchema.parse(withOld)).toThrow();
  });

  it('UserSettingsCreateSchema accepts column_order_staff, defaults to []', () => {
    const parsed = UserSettingsCreateSchema.parse({ theme: 'dark' });
    expect(parsed.column_order_staff).toEqual([]);
    const withCols = UserSettingsCreateSchema.parse({
      column_order_staff: ['id-1'],
    });
    expect(withCols.column_order_staff).toEqual(['id-1']);
  });
});

// ─── Archived visibility toggles (GH #267) ──────────────────────────────────
// Backend mirrors masters.is_active / locations.is_active as user_settings
// booleans: response always carries them; create defaults true/false
// (masters shown by default, locations hidden); update is partial.

describe('UserSettings archived visibility toggles (GH #267)', () => {
  const validSettings = {
    id: '5f8a1c2d-0008-4000-8000-000000000008',
    user_id: '5f8a1c2d-0009-4000-8000-000000000009',
    theme: 'light',
    language: 'ru',
    column_order_staff: [],
    column_order_locations: [],
    show_archived_masters: true,
    show_archived_locations: false,
    created_at: '2024-01-15T10:00:00Z',
    updated_at: '2024-06-01T12:00:00Z',
  };

  it('UserSettingsResponseSchema parses both toggles (required)', () => {
    const parsed: UserSettingsResponse = UserSettingsResponseSchema.parse(validSettings);
    expect(parsed.show_archived_masters).toBe(true);
    expect(parsed.show_archived_locations).toBe(false);
  });

  it('UserSettingsResponseSchema rejects missing toggles (required fields)', () => {
    const { show_archived_masters: _m, show_archived_locations: _l, ...without } = validSettings;
    expect(() => UserSettingsResponseSchema.parse(without)).toThrow();
  });

  it('UserSettingsCreateSchema defaults: masters true, locations false', () => {
    const parsed = UserSettingsCreateSchema.parse({});
    expect(parsed.show_archived_masters).toBe(true);
    expect(parsed.show_archived_locations).toBe(false);
  });

  it('UserSettingsCreateSchema accepts explicit overrides', () => {
    const parsed = UserSettingsCreateSchema.parse({
      show_archived_masters: false,
      show_archived_locations: true,
    });
    expect(parsed.show_archived_masters).toBe(false);
    expect(parsed.show_archived_locations).toBe(true);
  });

  it('UserSettingsUpdateSchema accepts partial toggles, strips user_id', () => {
    const parsed = UserSettingsUpdateSchema.parse({ show_archived_locations: true });
    expect(parsed).toEqual({ show_archived_locations: true });
    // user_id is omitted from the update contract: zod strips unknown keys.
    const withUser = UserSettingsUpdateSchema.parse({
      user_id: 'u-1',
      show_archived_masters: false,
    } as never);
    expect(withUser).toEqual({ show_archived_masters: false });
  });
});

// ─── My profile (GH #262 spec §4 — mirrors backend src/schemas/my.py) ─────

describe('MyProfileSchema (GH #262)', () => {
  const validProfile = {
    role: 'master',
    has_staff: true,
    has_master: true,
    first_name: 'Анна',
    last_name: 'Иванова',
    avatar_url: null,
    specialties: ['живопись', 'керамика'],
    patronymic: null,
    birth_date: null,
    residence_address: null,
    birth_place: null,
    passport_series_number: null,
    passport_issued_date: null,
    passport_issued_by: null,
    registration_address: null,
  };

  it('parses a full flat profile', () => {
    const parsed = MyProfileSchema.parse(validProfile);
    expect(parsed.role).toBe('master');
    expect(parsed.has_staff).toBe(true);
    expect(parsed.specialties).toEqual(['живопись', 'керамика']);
  });

  it('requires the status trio (role/has_staff/has_master)', () => {
    const { role: _r, ...noRole } = validProfile;
    expect(() => MyProfileSchema.parse(noRole)).toThrow();
  });

  it('date fields parse as YYYY-MM-DD strings', () => {
    const parsed = MyProfileSchema.parse({
      ...validProfile,
      birth_date: '1990-05-01',
      passport_issued_date: '2015-03-10',
    });
    expect(parsed.birth_date).toBe('1990-05-01');
    expect(parsed.passport_issued_date).toBe('2015-03-10');
  });
});

describe('MyProfileUpdateSchema (GH #262 — omitted=keep, null=clear)', () => {
  it('every key is optional (omitted = keep current value)', () => {
    const parsed = MyProfileUpdateSchema.parse({});
    expect(parsed.first_name).toBeUndefined();
    expect(parsed.patronymic).toBeUndefined();
  });

  it('explicit null clears a nullable column', () => {
    const parsed = MyProfileUpdateSchema.parse({ patronymic: null });
    expect(parsed.patronymic).toBeNull();
  });

  it('accepts specialties (read-only — server ignores it, #266 D5)', () => {
    const parsed = MyProfileUpdateSchema.parse({ specialties: ['керамика'] });
    expect(parsed.specialties).toEqual(['керамика']);
  });

  it('accepts avatar_url for round-tripping the response shape', () => {
    const parsed = MyProfileUpdateSchema.parse({ avatar_url: '/api/v1/files/avatar/x.webp' });
    expect(parsed.avatar_url).toBe('/api/v1/files/avatar/x.webp');
  });

  it('rejects an unknown key (backend extra=forbid)', () => {
    expect(() => MyProfileUpdateSchema.parse({ nope: 1 })).toThrow();
  });
});

// ─── «Кто я» + staff branches (#584 spec §4.1/§4.3) ──────────────────────

describe('MyWhoamiSchema (#584 §4.1 — GET /api/v1/my)', () => {
  it('parses a staff whoami (id, phone, email, roles)', () => {
    const parsed = MyWhoamiSchema.parse({
      id: 'u-1',
      phone: '+79990000001',
      email: 'admin@example.com',
      roles: ['admin', 'master'],
    });
    expect(parsed.id).toBe('u-1');
    expect(parsed.roles).toEqual(['admin', 'master']);
  });

  it('parses a client whoami — client accounts carry no email → null', () => {
    const parsed: MyWhoami = MyWhoamiSchema.parse({
      id: 'u-2',
      phone: '+79991234567',
      email: null,
      roles: ['client'],
    });
    expect(parsed.email).toBeNull();
    expect(parsed.roles).toEqual(['client']);
  });

  it('parses a combined whoami — roles: [client, master] (#611: client is the audience marker)', () => {
    const parsed: MyWhoami = MyWhoamiSchema.parse({
      id: 'u-3',
      phone: '+79990000003',
      email: null,
      roles: ['client', 'master'],
    });
    expect(parsed.roles).toEqual(['client', 'master']);
  });

  it('rejects an unknown role value (fail-closed, #480 §3.3)', () => {
    expect(() =>
      MyWhoamiSchema.parse({ id: 'u-1', phone: '+79990000001', email: null, roles: ['superuser'] }),
    ).toThrow();
  });

  it('rejects a body without roles (the branch admit list is mandatory)', () => {
    expect(() => MyWhoamiSchema.parse({ id: 'u-1', phone: '+79990000001', email: null })).toThrow();
  });
});

describe('MyStaffProfileSchema (#584 §4.3 — GET/PUT /api/v1/my/{master|admin})', () => {
  const adminBranchBody = {
    role: 'admin',
    has_staff: false,
    has_master: false,
    first_name: null,
    last_name: null,
    avatar_url: null,
    specialties: null,
    patronymic: null,
    birth_date: null,
    residence_address: null,
    birth_place: null,
    passport_series_number: null,
    passport_issued_date: null,
    passport_issued_by: null,
    registration_address: null,
    // The account half that moved here from /auth/me (#584 §4.3).
    user_id: 'u-1',
    phone: '+79990000001',
    email: 'admin@example.com',
    permissions: ['*'],
    // Master-branch-only addition: always on the wire, null in the admin
    // branch (backend serializes the None default). #845: no ``master``.
    master_section: null,
    positions: null,
  };

  it('parses an admin-branch profile (master_section present as null)', () => {
    const parsed = MyStaffProfileSchema.parse(adminBranchBody);
    expect(parsed.user_id).toBe('u-1');
    expect(parsed.permissions).toEqual(['*']);
    expect(parsed.master_section).toBeNull();
    expect(parsed.positions).toBeNull();
    expect('master' in parsed).toBe(false);
  });

  it('parses a master-branch profile with the section and the card identity', () => {
    const parsed: MyStaffProfile = MyStaffProfileSchema.parse({
      ...adminBranchBody,
      role: 'master',
      has_staff: true,
      has_master: true,
      first_name: 'Анна',
      last_name: 'Иванова',
      specialties: ['живопись'],
      positions: ['Мастер', 'Администратор'],
      master_section: { specialties: ['живопись'], color: '#004D56' },
    });
    expect(parsed.master_section).toEqual({ specialties: ['живопись'], color: '#004D56' });
    expect(parsed.last_name).toBe('Иванова');
    expect(parsed.positions).toEqual(['Мастер', 'Администратор']);
  });

  it('an empty positions list is [] (card without positions), not null', () => {
    const parsed = MyStaffProfileSchema.parse({ ...adminBranchBody, positions: [] });
    expect(parsed.positions).toEqual([]);
  });

  it('a missing positions key (old backend) parses to null', () => {
    const { positions: _p, ...withoutPositions } = adminBranchBody;
    expect(MyStaffProfileSchema.parse(withoutPositions).positions).toBeNull();
  });

  it('a legacy master key is dropped on parse (#845)', () => {
    const parsed = MyStaffProfileSchema.parse({
      ...adminBranchBody,
      master: { first_name: 'Анна', last_name: 'Иванова', avatar_url: null },
    });
    expect('master' in parsed).toBe(false);
  });

  it('rejects a body without the account half (moved from /auth/me)', () => {
    const { user_id: _u, permissions: _p, master_section: _ms, ...stripped } = adminBranchBody;
    expect(() => MyStaffProfileSchema.parse(stripped)).toThrow();
  });
});

describe('ChangePasswordSchema (GH #262)', () => {
  it('requires both current and new password', () => {
    expect(() => ChangePasswordSchema.parse({ current_password: 'a' })).toThrow();
    expect(() => ChangePasswordSchema.parse({ new_password: 'b' })).toThrow();
  });

  it('parses the pair', () => {
    const parsed = ChangePasswordSchema.parse({
      current_password: 'old123',
      new_password: 'new456',
    });
    expect(parsed.current_password).toBe('old123');
    expect(parsed.new_password).toBe('new456');
  });
});

// ─── Web-client auth & booking (GH #499 spec §4.2/§4.3/§5) ─────────────────

describe('OtpRequestSchema (GH #499 §4.2)', () => {
  it('parses {phone}', () => {
    const parsed = OtpRequestSchema.parse({ phone: '+79991234567' });
    expect(parsed.phone).toBe('+79991234567');
  });

  it('rejects a missing phone', () => {
    expect(() => OtpRequestSchema.parse({})).toThrow();
  });

  it('rejects an extra key (backend extra=forbid)', () => {
    expect(() => OtpRequestSchema.parse({ phone: '+79991234567', code: '123456' })).toThrow();
  });
});

describe('OtpRequestResponseSchema (GH #499 §4.2 — 202 body: {} or {dev_code})', () => {
  it('parses the empty body (dev_code absent outside dev — exclude_none)', () => {
    const parsed = OtpRequestResponseSchema.parse({});
    expect(parsed.dev_code).toBeUndefined();
  });

  it('parses dev_code when the dev transport handled the send', () => {
    const parsed = OtpRequestResponseSchema.parse({ dev_code: '123456' });
    expect(parsed.dev_code).toBe('123456');
  });
});

describe('OtpVerifySchema (GH #499 §4.2)', () => {
  it('parses the {phone, code} pair', () => {
    const parsed = OtpVerifySchema.parse({ phone: '+79991234567', code: '123456' });
    expect(parsed.phone).toBe('+79991234567');
    expect(parsed.code).toBe('123456');
  });

  it('rejects an empty code (min 1 — a missing code is malformed, not wrong)', () => {
    expect(() => OtpVerifySchema.parse({ phone: '+79991234567', code: '' })).toThrow();
  });

  it('rejects an extra key (backend extra=forbid)', () => {
    expect(() => OtpVerifySchema.parse({ phone: '+79991234567', code: '123456', extra: 1 })).toThrow();
  });
});

describe('MyClientSchema (GH #499 §4.3 — GET /my/client & verify 200)', () => {
  it('parses {phone, name}', () => {
    const parsed = MyClientSchema.parse({ phone: '+79991234567', name: 'Иван Петров' });
    expect(parsed.phone).toBe('+79991234567');
    expect(parsed.name).toBe('Иван Петров');
  });

  it('parses a null name (cardless account or nameless card)', () => {
    const parsed = MyClientSchema.parse({ phone: '+79991234567', name: null });
    expect(parsed.name).toBeNull();
  });

  it('rejects a missing phone', () => {
    expect(() => MyClientSchema.parse({ name: 'Иван Петров' })).toThrow();
  });
});

describe('MyClientNameUpdateSchema (GH #759 — PUT /my/client body)', () => {
  it('parses a 1-char name (the server floor; the form keeps its own 2)', () => {
    const parsed = MyClientNameUpdateSchema.parse({ name: 'Я' });
    expect(parsed.name).toBe('Я');
  });

  it('parses a 200-char name (the column limit)', () => {
    const parsed = MyClientNameUpdateSchema.parse({ name: 'М'.repeat(200) });
    expect(parsed.name).toHaveLength(200);
  });

  it('rejects an empty name', () => {
    expect(() => MyClientNameUpdateSchema.parse({ name: '' })).toThrow();
  });

  it('rejects a 201-char name', () => {
    expect(() => MyClientNameUpdateSchema.parse({ name: 'М'.repeat(201) })).toThrow();
  });

  it('rejects an extra key (backend extra=forbid — the name only)', () => {
    expect(() => MyClientNameUpdateSchema.parse({ name: 'Максим', client_id: 'abc' })).toThrow();
  });
});

describe('MyRecordCreateSchema (GH #499 §5 — strict booking wire)', () => {
  it('parses a full booking (comment + named visits with tariffs)', () => {
    const parsed = MyRecordCreateSchema.parse({
      activity_id: 'a-1',
      phone: '+79991234567',
      comment: 'Позвоните за день',
      visits: [
        { name: 'Мария', age: 30, tariff_id: 't-1' },
        { name: null, age: null, tariff_id: null },
      ],
    });
    expect(parsed.activity_id).toBe('a-1');
    expect(parsed.comment).toBe('Позвоните за день');
    expect(parsed.visits).toHaveLength(2);
    expect(parsed.visits[0].tariff_id).toBe('t-1');
  });

  it('parses a minimal booking (optionals omitted → anonymous visits)', () => {
    const parsed = MyRecordCreateSchema.parse({
      activity_id: 'a-1',
      phone: '+79991234567',
      visits: [{}],
    });
    expect(parsed.comment).toBeUndefined();
    expect(parsed.visits[0].name).toBeUndefined();
  });

  it('rejects an empty visits list (min 1)', () => {
    expect(() =>
      MyRecordCreateSchema.parse({ activity_id: 'a-1', phone: '+79991234567', visits: [] }),
    ).toThrow();
  });

  it('rejects 21 visits (max = MY_RECORD_MAX_VISITS = 20)', () => {
    const visits = Array.from({ length: 21 }, () => ({}));
    expect(() =>
      MyRecordCreateSchema.parse({ activity_id: 'a-1', phone: '+79991234567', visits }),
    ).toThrow();
  });

  it('accepts exactly 20 visits (boundary)', () => {
    const visits = Array.from({ length: 20 }, () => ({}));
    const parsed = MyRecordCreateSchema.parse({ activity_id: 'a-1', phone: '+79991234567', visits });
    expect(parsed.visits).toHaveLength(20);
  });

  it('rejects an unknown record key (backend extra=forbid)', () => {
    expect(() =>
      MyRecordCreateSchema.parse({
        activity_id: 'a-1',
        phone: '+79991234567',
        visits: [{}],
        client_id: 'c-1',
      }),
    ).toThrow();
  });

  it('rejects forbidden service fields on a visit — price/visitor_id never ride the wire', () => {
    expect(() =>
      MyRecordCreateSchema.parse({ activity_id: 'a-1', phone: '+79991234567', visits: [{ price: 100 }] }),
    ).toThrow();
    expect(() =>
      MyRecordCreateSchema.parse({ activity_id: 'a-1', phone: '+79991234567', visits: [{ visitor_id: 'v-1' }] }),
    ).toThrow();
  });
});

describe('MyRecordResponseSchema (GH #499 §5 — 201 body)', () => {
  const validResponse = {
    id: 'r-1',
    activity_id: 'a-1',
    start: '2026-10-25T12:00:00',
    comment: null,
    visits: [
      { name: 'Мария', age: 30, tariff_id: 't-1', price: 1500 },
      { name: null, age: null, tariff_id: null, price: 0 },
    ],
  };

  it('parses the 201 body (server-computed prices)', () => {
    const parsed = MyRecordResponseSchema.parse(validResponse);
    expect(parsed.id).toBe('r-1');
    expect(parsed.start).toBe('2026-10-25T12:00:00');
    expect(parsed.comment).toBeNull();
    expect(parsed.visits[0].price).toBe(1500);
    expect(parsed.visits[1].price).toBe(0);
  });

  it('rejects a visit missing price', () => {
    const broken = {
      ...validResponse,
      visits: [{ name: 'Мария', age: 30, tariff_id: 't-1' }],
    };
    expect(() => MyRecordResponseSchema.parse(broken)).toThrow();
  });

  it('rejects a missing required top-level field', () => {
    const { id: _id, ...without } = validResponse;
    expect(() => MyRecordResponseSchema.parse(without)).toThrow();
  });
});

// ─── Client cabinet read (GH #513 — the three /my lists) ────────────────────

describe('MyRecordItemSchema (GH #513 — GET /my/client/records items)', () => {
  const validVisit = { id: 'v-1', visitor_name: 'Мария', status: 'waiting', price: 1500 };
  const validItem = {
    id: 'r-1',
    activity_date: '2026-10-25',
    activity_start: '12:00:00',
    activity_end: '13:30:00',
    service_title: 'Рисунок песком',
    comment: 'Позвоните за день',
    visits: [validVisit, { id: 'v-2', visitor_name: null, status: 'visited', price: 0 }],
  };

  it('parses a record with its per-visitor rows', () => {
    const parsed = MyRecordItemSchema.parse(validItem);
    expect(parsed.id).toBe('r-1');
    expect(parsed.service_title).toBe('Рисунок песком');
    expect(parsed.visits).toHaveLength(2);
    expect(parsed.visits[1].visitor_name).toBeNull(); // anonymous seat is legal per domain
    expect(parsed.visits[1].price).toBe(0);
  });

  it('comment is nullable (client and staff both leave it)', () => {
    expect(MyRecordItemSchema.parse({ ...validItem, comment: null }).comment).toBeNull();
  });

  it('visit status reuses the VisitStatus union (#480)', () => {
    expect(MyVisitItemSchema.parse({ ...validVisit, status: 'cancelled' }).status).toBe('cancelled');
    expect(() => MyVisitItemSchema.parse({ ...validVisit, status: 'confirmed' })).toThrow(); // dead Wave-5 value
  });

  it('rejects a visit missing the snapshot price (#357 — price never absent)', () => {
    const { price: _price, ...without } = validVisit;
    expect(() => MyVisitItemSchema.parse(without)).toThrow();
  });

  it('rejects a record missing activity_end (computed server-side, always present)', () => {
    const { activity_end: _end, ...without } = validItem;
    expect(() => MyRecordItemSchema.parse(without)).toThrow();
  });
});

describe('MyPhotoItemSchema (GH #513 — GET /my/client/photos items)', () => {
  const validItem = {
    id: 'p-1',
    filename: '2026/10/photo-1.jpg',
    is_public: true,
    tags: ['весна', 'песок'],
    created_at: '2026-10-20T12:00:00Z',
  };

  it('parses a photo with resolved tag NAMES (string[])', () => {
    const parsed = MyPhotoItemSchema.parse(validItem);
    expect(parsed.tags).toEqual(['весна', 'песок']);
    expect(parsed.is_public).toBe(true);
  });

  it('preserves managed owner-scoped variant URLs', () => {
    const variants = {
      preview_url: '/api/v1/my/client/photos/p-1/file/preview',
      large_url: '/api/v1/my/client/photos/p-1/file/large',
    };
    expect(MyPhotoItemSchema.parse({ ...validItem, ...variants })).toMatchObject(variants);
  });

  it('an untagged photo parses with tags: []', () => {
    expect(MyPhotoItemSchema.parse({ ...validItem, tags: [] }).tags).toEqual([]);
  });

  it('is_public is required (the publish badge)', () => {
    const { is_public: _pub, ...without } = validItem;
    expect(() => MyPhotoItemSchema.parse(without)).toThrow();
  });
});

describe('MyPaymentItemSchema (GH #513 — GET /my/client/payments items)', () => {
  const validItem = {
    id: 'pay-1',
    amount: 4500,
    cashbox_id: null,
    cashbox_name: null,
    method: 'card',
    created_at: '2026-10-21T10:00:00Z',
    record: { id: 'r-1', activity_date: '2026-10-25', service_title: 'Рисунок песком' },
  };

  it('parses a payment with the brief record context', () => {
    const parsed = MyPaymentItemSchema.parse(validItem);
    expect(parsed.amount).toBe(4500);
    expect(parsed.record.id).toBe('r-1');
    expect(parsed.record.activity_date).toBe('2026-10-25');
    expect(parsed.record.service_title).toBe('Рисунок песком');
  });

  it('method is nullable (null → «Способ не указан»)', () => {
    expect(MyPaymentItemSchema.parse({ ...validItem, method: null }).method).toBeNull();
  });

  it('unknown method → ZodError (PaymentMethod union reused)', () => {
    expect(() => MyPaymentItemSchema.parse({ ...validItem, method: 'crypto' })).toThrow();
  });

  // #850: the cashbox label pair rides alongside `method` — both null for a
  // legacy payment (same «Способ не указан» screen label), filled for a
  // custom cashbox (method reads null — built-in legacy codes only).
  it('#850: carries the nullable cashbox label pair; keys are required-nullable', () => {
    const cashboxId = '5f8a1c2d-0000-4000-8000-0000000000c1';
    const custom = MyPaymentItemSchema.parse({
      ...validItem,
      cashbox_id: cashboxId,
      cashbox_name: 'Студийная касса',
      method: null,
    });
    expect(custom.cashbox_id).toBe(cashboxId);
    expect(custom.cashbox_name).toBe('Студийная касса');
    expect(custom.method).toBeNull();
    const { cashbox_id: _c, ...withoutCashboxId } = validItem;
    expect(() => MyPaymentItemSchema.parse(withoutCashboxId)).toThrow();
    const { cashbox_name: _n, ...withoutCashboxName } = validItem;
    expect(() => MyPaymentItemSchema.parse(withoutCashboxName)).toThrow();
  });

  it('record is REQUIRED — the null branch does not exist (FK + cascade)', () => {
    const { record: _record, ...without } = validItem;
    expect(() => MyPaymentItemSchema.parse(without)).toThrow();
    expect(() => MyPaymentItemSchema.parse({ ...validItem, record: null })).toThrow();
  });

  it('record context requires activity_date (exactly three fields, all required)', () => {
    expect(() =>
      MyPaymentRecordContextSchema.parse({ id: 'r-1', service_title: 'Рисунок песком' }),
    ).toThrow();
  });
});

describe('My lists ride the paginated envelope (GH #513)', () => {
  const envelope = { total: 1, page: 1, per_page: 20 };

  it('MyRecordListResponseSchema parses {items, total, page, per_page}', () => {
    const parsed = MyRecordListResponseSchema.parse({
      ...envelope,
      items: [
        {
          id: 'r-1',
          activity_date: '2026-10-25',
          activity_start: '12:00:00',
          activity_end: '13:30:00',
          service_title: 'Рисунок песком',
          comment: null,
          visits: [],
        },
      ],
    });
    expect(parsed.items).toHaveLength(1);
    expect(parsed.total).toBe(1);
    expect(parsed.per_page).toBe(20);
  });

  it('MyPhotoListResponseSchema parses the envelope', () => {
    const parsed = MyPhotoListResponseSchema.parse({
      ...envelope,
      items: [{ id: 'p-1', filename: 'f.jpg', is_public: false, tags: [], created_at: '2026-10-20T12:00:00Z' }],
    });
    expect(parsed.items[0].is_public).toBe(false);
  });

  it('MyPaymentListResponseSchema parses the envelope', () => {
    const parsed = MyPaymentListResponseSchema.parse({
      ...envelope,
      items: [
        {
          id: 'pay-1',
          amount: 4500,
          cashbox_id: null,
          cashbox_name: null,
          method: null,
          created_at: '2026-10-21T10:00:00Z',
          record: { id: 'r-1', activity_date: '2026-10-25', service_title: 'Рисунок песком' },
        },
      ],
    });
    expect(parsed.items[0].method).toBeNull();
  });

  it('a broken item fails the whole envelope (fail-closed validation)', () => {
    expect(() =>
      MyPaymentListResponseSchema.parse({ ...envelope, items: [{ id: 'pay-1', amount: 4500 }] }),
    ).toThrow();
  });
});

describe('GH #761 — individual booking schemas', () => {
  const schedule = { work_start: '10:30', work_end: '21:00', slot_minutes: 30, lead_minutes: 120 };

  it('IndividualBookingOptionsResponseSchema parses the public options', () => {
    const options = {
      services: [
        {
          service_id: 's1', title: 'Керамика', duration_minutes: 120,
          tariff: { id: 't1', price: 4500 },
          adult_tariff: { id: 't2', price: 3500 },
          kid_tariff: null,
        },
      ],
      locations: [{ id: 'loc1', capacity: 6 }],
      schedule,
    };
    expect(IndividualBookingOptionsResponseSchema.parse(options)).toEqual(options);
  });

  it('GH #832: a stale options payload without the guests data parses with empty defaults', () => {
    const stale = {
      services: [
        { service_id: 's1', title: 'Керамика', duration_minutes: 120, tariff: { id: 't1', price: 4500 } },
      ],
      schedule,
    };
    expect(IndividualBookingOptionsResponseSchema.parse(stale)).toEqual({
      services: [{ ...stale.services[0], adult_tariff: null, kid_tariff: null }],
      locations: [],
      schedule,
    });
  });

  it('MyIndividualBookingCreateSchema accepts the wire and rejects an extra field', () => {
    const body = {
      service_id: 's1', location_id: 'l1', start: '2026-12-11T14:00:00', comment: null,
    };
    expect(MyIndividualBookingCreateSchema.parse(body)).toEqual({
      ...body,
      additional_adults: 0,
      additional_kids: 0,
    });
    expectZodError(MyIndividualBookingCreateSchema, { ...body, master_id: 'm1' });
  });

  it('MyIndividualBookingCreateSchema — comment is optional', () => {
    const body = { service_id: 's1', location_id: 'l1', start: '2026-12-11T14:00:00' };
    expect(MyIndividualBookingCreateSchema.parse(body)).toEqual({
      ...body,
      additional_adults: 0,
      additional_kids: 0,
    });
  });

  it('MyIndividualBookingResponseSchema parses the 201 body', () => {
    const created = {
      record_id: 'r1', activity_id: 'a1', service_id: 's1', location_id: 'l1',
      start: '2026-12-11T14:00:00', duration_minutes: 120, price: 4500, comment: 'Привет',
    };
    expect(MyIndividualBookingResponseSchema.parse(created)).toEqual(created);
  });
});

// ─── Audit log reading API (GH #344, spec §6) ──────────────────────────────

describe('AuditLogResponseSchema (GH #344)', () => {
  const baseRow = {
    id: 'al-1',
    created_at: '2026-09-20T12:00:00Z',
    user: { id: 'u-1', label: 'Иванов Иван' },
    user_role: 'admin',
    action: 'update',
    entity: 'clients',
    entity_id: 'c-1',
    entity_label: 'Иванов Иван, +7 (9**) ***-45-67',
    changes: { name: ['Иванов Иван', 'Иванов И.'], phone: ['+7 (9**) ***-45-67', '+7 (9**) ***-45-99'] },
  };

  it('parses a full journal row (masked strings pass through verbatim)', () => {
    const parsed = AuditLogResponseSchema.parse(baseRow);
    expect(parsed.id).toBe('al-1');
    expect(parsed.user).toEqual({ id: 'u-1', label: 'Иванов Иван' });
    expect(parsed.user_role).toBe('admin');
    expect(parsed.action).toBe('update');
    expect(parsed.entity).toBe('clients');
    expect(parsed.changes).toEqual(baseRow.changes);
  });

  it('parses a null user (hard-deleted author keeps the row)', () => {
    const parsed = AuditLogResponseSchema.parse({ ...baseRow, user: null });
    expect(parsed.user).toBeNull();
  });

  it('parses null changes (reorder/create rows may carry no snapshot)', () => {
    const parsed = AuditLogResponseSchema.parse({ ...baseRow, changes: null });
    expect(parsed.changes).toBeNull();
  });

  it('parses scalar change values of every JSON kind (bool/number/null/list)', () => {
    const parsed = AuditLogResponseSchema.parse({
      ...baseRow,
      changes: { is_active: [true, false], seats: [2, 3], comment_free: [null, null], tag_ids: [['t1'], ['t1', 't2']] },
    });
    expect(parsed.changes).toEqual({
      is_active: [true, false],
      seats: [2, 3],
      comment_free: [null, null],
      tag_ids: [['t1'], ['t1', 't2']],
    });
  });

  it('parses a null entity_id (user_settings rows)', () => {
    const parsed = AuditLogResponseSchema.parse({ ...baseRow, entity_id: null });
    expect(parsed.entity_id).toBeNull();
  });
});

describe('AuditLogListResponseSchema (GH #344)', () => {
  it('parses the paginated envelope around journal rows', () => {
    const parsed = AuditLogListResponseSchema.parse({
      items: [
        {
          id: 'al-1',
          created_at: '2026-09-20T12:00:00Z',
          user: { id: 'u-1', label: 'Иванов Иван' },
          user_role: 'master',
          action: 'reorder',
          entity: 'locations',
          entity_id: 'l-1',
          entity_label: 'Занятие Студия',
          changes: null,
        },
      ],
      total: 1,
      page: 1,
      per_page: 20,
    });
    expect(parsed.items).toHaveLength(1);
    expect(parsed.total).toBe(1);
  });
});

describe('AuditLogAuthorResponseSchema (GH #344)', () => {
  it('parses {user_id, label} with a nullable label', () => {
    const withLabel = AuditLogAuthorResponseSchema.parse({ user_id: 'u-1', label: 'Иванов Иван' });
    expect(withLabel.label).toBe('Иванов Иван');
    const noLabel = AuditLogAuthorResponseSchema.parse({ user_id: 'u-2', label: null });
    expect(noLabel.label).toBeNull();
  });
});

// ─── GH #809: master-narrow read schemas (/my/master data contract) ────────

describe('MyMasterActivitySchema (GH #809)', () => {
  const baseActivity = {
    id: 'a-1',
    master_id: 'm-1',
    service_id: 's-1',
    service_title: 'Гончарный круг',
    service_min_age: 6,
    service_max_age: 99,
    location_id: 'l-1',
    start: '2026-12-19T10:00:00',
    duration: 90,
    capacity: 6,
    occupied: 2,
    is_private: false,
    comment: null,
    record_info: null,
  };

  it('parses the narrow activity shape (card + read-modal surface)', () => {
    const parsed = MyMasterActivitySchema.parse(baseActivity);
    expect(parsed.service_title).toBe('Гончарный круг');
    expect(parsed.occupied).toBe(2);
  });

  it('parses nullable service titles and age bounds (archived service)', () => {
    const parsed = MyMasterActivitySchema.parse({
      ...baseActivity,
      service_title: null,
      service_min_age: null,
      service_max_age: null,
    });
    expect(parsed.service_title).toBeNull();
    expect(parsed.service_min_age).toBeNull();
  });

  it('rejects a shape without a required field (occupied missing → ZodError)', () => {
    const { occupied: _omitted, ...withoutOccupied } = baseActivity;
    expect(() => MyMasterActivitySchema.parse(withoutOccupied)).toThrow(ZodError);
  });
});

describe('MyMasterRecordSummarySchema (GH #809)', () => {
  const baseSummary = {
    id: 'r-1',
    activity_id: 'a-1',
    client_name: 'Анна Петрова',
    client_phone: '+•••••••0011',
    activity_start: '2026-12-19T10:00:00',
    service_title: 'Гончарный круг',
    location_name: 'Студия',
    status: 'waiting',
    seats: 2,
    total: 2200,
    paid: 1000,
    comment: null,
    visits: [
      {
        id: 'v-1',
        visitor_id: 'vis-1',
        visitor_name: 'Гость А',
        status: 'waiting',
        price: 1500,
        custom_price: null,
        tariff_id: null,
        tariff_title: null,
      },
    ],
  };

  it('parses the summary with visit rows and the masked phone', () => {
    const parsed = MyMasterRecordSummarySchema.parse(baseSummary);
    expect(parsed.visits).toHaveLength(1);
    expect(parsed.total).toBe(2200);
    expect(parsed.paid).toBe(1000);
  });

  it('parses the anonymous record (no client, no phone)', () => {
    const parsed = MyMasterRecordSummarySchema.parse({
      ...baseSummary,
      client_name: null,
      client_phone: null,
      visits: [{ id: 'v-2', visitor_id: null, visitor_name: null, status: 'visited', price: 500, custom_price: null, tariff_id: null, tariff_title: null }],
    });
    expect(parsed.client_phone).toBeNull();
    expect(parsed.visits[0].visitor_name).toBeNull();
  });

  it('accepts any phone string — the mask is a server-side invariant, not a client format rule', () => {
    // The mask is applied server-side; the schema pins the SHAPE (nullable
    // string) — a full number arriving here is a server contract breach the
    // e2e/backend tests pin, not a client-side format rule.
    const parsed = MyMasterRecordSummarySchema.parse({
      ...baseSummary,
      client_phone: '+79995550011',
    });
    expect(parsed.client_phone).toBe('+79995550011');
  });

  it('rejects an unknown record status (strict VisitStatus)', () => {
    expect(() =>
      MyMasterRecordSummarySchema.parse({ ...baseSummary, status: 'unknown' }),
    ).toThrow(ZodError);
  });
});

describe('MyMasterRecordDetailSchema (GH #809)', () => {
  const summary = {
    id: 'r-1',
    activity_id: 'a-1',
    client_name: 'Анна Петрова',
    client_phone: '+•••••••0011',
    activity_start: '2026-12-19T10:00:00',
    service_title: 'Гончарный круг',
    location_name: 'Студия',
    status: 'waiting',
    seats: 1,
    total: 1500,
    paid: 0,
    comment: null,
    visits: [],
  };

  it('parses the detail with the payments table', () => {
    const parsed = MyMasterRecordDetailSchema.parse({
      ...summary,
      payments: [
        {
          id: 'p-1',
          amount: 1000,
          cashbox_id: 'b86e9bfe-1e0b-580b-a7d4-286a2e47f625',
          cashbox_name: 'Наличные',
          method: 'cash',
          created_at: '2026-12-18T12:00:00Z',
        },
      ],
    });
    expect(parsed.payments).toHaveLength(1);
    expect(parsed.payments[0].amount).toBe(1000);
    // #850: the master row carries the cashbox label pair (the real
    // directory name — a legacy payment would keep both null).
    expect(parsed.payments[0].cashbox_id).toBe('b86e9bfe-1e0b-580b-a7d4-286a2e47f625');
    expect(parsed.payments[0].cashbox_name).toBe('Наличные');
  });

  it('parses a legacy detail payment (both cashbox label fields null)', () => {
    const parsed = MyMasterRecordDetailSchema.parse({
      ...summary,
      payments: [
        { id: 'p-2', amount: 500, cashbox_id: null, cashbox_name: null, method: null, created_at: null },
      ],
    });
    expect(parsed.payments[0].cashbox_id).toBeNull();
    expect(parsed.payments[0].cashbox_name).toBeNull();
  });

  it('parses the detail without payments (online-only block may be empty)', () => {
    const parsed = MyMasterRecordDetailSchema.parse({ ...summary, payments: [] });
    expect(parsed.payments).toEqual([]);
  });
});

describe('MyMaster paginated lists (GH #809)', () => {
  it('MyMasterActivityListSchema parses the shared pagination envelope', () => {
    const parsed = MyMasterActivityListSchema.parse({
      items: [],
      total: 0,
      page: 1,
      per_page: 20,
    });
    expect(parsed.total).toBe(0);
  });

  it('MyMasterRecordListSchema parses a page of summaries', () => {
    const parsed = MyMasterRecordListSchema.parse({
      items: [
        {
          id: 'r-1',
          activity_id: 'a-1',
          client_name: null,
          client_phone: null,
          activity_start: null,
          service_title: null,
          location_name: null,
          status: 'waiting',
          seats: 0,
          total: 0,
          paid: 0,
          comment: null,
          visits: [],
        },
      ],
      total: 1,
      page: 1,
      per_page: 20,
    });
    expect(parsed.items).toHaveLength(1);
  });
});
