import { z } from 'zod';
import { api } from './client';
import {
  StaffResponseSchema,
  StaffAccountPreviewSchema,
  StaffAccountAttachSchema,
  type StaffResponse,
  type StaffAccountPreview,
  type StaffAccountAttach,
  type StaffCreate,
  type StaffUpdate,
  type StaffPatch,
  StaffArchiveRequestSchema,
  type StaffArchiveRequest,
  type MasterViewResponse,
  PositionResponseSchema,
  type PositionResponse,
  type PositionCreate,
  type PositionUpdate,
  type PositionPatch,
  SpecialtyResponseSchema,
  type SpecialtyResponse,
  type SpecialtyCreate,
  type SpecialtyPatch,
  LocationResponseSchema,
  type LocationResponse,
  ServiceResponseSchema,
  type ServiceResponse,
  ServiceCreateSchema,
  ServiceUpdateSchema,
  type ServiceUpdate,
  LocationCreateSchema,
  LocationUpdateSchema,
  type LocationUpdate,
  ActivityCreateSchema,
  type ActivityCreate,
  type ActivityPatch,
  ActivityResponseSchema,
  CopyWeekResultSchema,
  type CopyWeekResult,
  type ActivityResponse,
  PhotoResponseSchema,
  type PhotoResponse,
  type PhotoCreate,
  type PhotoUpdate,
  RecordResponseSchema,
  type RecordResponse,
  RecordViewListResponseSchema,
  type RecordView,
  type RecordCreate,
  type QuickRecordCreate,
  type RecordUpdate,
  ClientResponseSchema,
  type ClientResponse,
  type ClientCreate,
  type ClientUpdate,
  ClientWithStatsSchema,
  type ClientWithStats,
  CashboxListParamsSchema,
  CashboxListResponseSchema,
  CashboxActiveListResponseSchema,
  type CashboxActiveItem,
  CashboxSchema,
  CashboxCreateSchema,
  CashboxPatchSchema,
  CashboxOperationSchema,
  CashboxOperationListResponseSchema,
  CashboxOperationCreateSchema,
  type Cashbox,
  type CashboxListParams,
  type CashboxCreate,
  type CashboxPatch,
  type CashboxOperation,
  type CashboxOperationCreate,
  PaymentResponseSchema,
  PaymentTotalsResponseSchema,
  type PaymentResponse,
  type PaymentCreate,
  type PaymentUpdate,
  VisitorResponseSchema,
  type VisitorResponse,
  type VisitorCreate,
  type VisitorUpdate,
  VisitResponseSchema,
  type VisitResponse,
  type VisitCreate,
  type VisitPatch,
  TagResponseSchema,
  type TagResponse,
  type TagCreate,
  type TagUpdate,
  MaterialResponseSchema,
  type MaterialResponse,
  type MaterialCreate,
  type MaterialUpdate,
  UserSettingsResponseSchema,
  type UserSettingsResponse,
  type UserSettingsUpdate,
  UserPhonePatchSchema,
  type UserPhonePatch,
  UserResponseSchema,
  type UserResponse,
  PasswordLinkResponseSchema,
  type PasswordLinkResponse,
  PasswordSetupValidateResponseSchema,
  type PasswordSetupValidateResponse,
  StaffListResponseSchema,
  PositionListResponseSchema,
  SpecialtyListResponseSchema,
  MasterViewListResponseSchema,
  LocationListResponseSchema,
  TagListResponseSchema,
  MaterialListResponseSchema,
  ServiceListResponseSchema,
  StaffAllResponseSchema,
  PositionAllResponseSchema,
  SpecialtyAllResponseSchema,
  MasterViewAllResponseSchema,
  LocationAllResponseSchema,
  LocationPublicListResponseSchema,
  type LocationPublicListResponse,
  MasterPublicListResponseSchema,
  type MasterPublicListResponse,
  ServicePublicListResponseSchema,
  type ServicePublicListResponse,
  ServiceAllResponseSchema,
  TagAllResponseSchema,
  MaterialAllResponseSchema,
  ActivityListResponseSchema,
  ActivityPublicListResponseSchema,
  type ActivityPublicListResponse,
  PaymentListResponseSchema,
  RecordListResponseSchema,
  VisitorListResponseSchema,
  ClientListResponseSchema,
  PhotoListResponseSchema,
  PhotoPublicListResponseSchema,
  type PhotoListResponse,
  type PhotoPublicListResponse,
  type PaginatedResponse,
  AuthMeSchema,
  AuditLogListResponseSchema,
  type AuditLogResponse,
  type AuditLogAuthorResponse,
  AuditLogAuthorResponseSchema,
  NotificationDeliveryListSchema,
  NotificationDeliveryDetailSchema,
  NotificationResendResponseSchema,
  NotificationSettingsSchema,
  NotificationSettingsWriteBodySchema,
  NotificationQueueClearResultSchema,
  NotificationDeliveryStateSchema,
  NotificationTemplateSchema,
  NotificationTemplateListSchema,
  NotificationTemplateInputSchema,
  NotificationTemplatePreviewInputSchema,
  NotificationTemplatePreviewSchema,
  NotificationTemplateEventSchema,
  type NotificationTemplate,
  type NotificationTemplateInput,
  type NotificationTemplatePreviewInput,
  type NotificationTemplatePreview,
  type NotificationTemplateEvent,
  type NotificationDelivery,
  type NotificationDeliveryDetail,
  type NotificationDeliveryState,
  type NotificationSettings,
  type NotificationSettingsWriteBody,
  type NotificationQueueClearResult,
  type AuthMe,
  type MyProfileUpdate,
  MyWhoamiSchema,
  type MyWhoami,
  MyStaffProfileSchema,
  type MyStaffProfile,
  AvatarResponseSchema,
  type AvatarResponse,
  type StaffBranch,
  type ChangePassword,
  type VisitStatus,
  type ArchiveStatus,
  OtpRequestResponseSchema,
  type OtpRequestResponse,
  MyClientSchema,
  type MyClient,
  type MyClientNameUpdate,
  AuthMethodListSchema,
  type AuthMethodList,
  AuthCallInitiateResponseSchema,
  type AuthCallInitiateResponse,
  AuthCallStatusResponseSchema,
  type AuthCallStatusResponse,
  type MyRecordCreate,
  MyRecordResponseSchema,
  type MyRecordResponse,
  type MyRecordItem,
  type MyPhotoItem,
  type MyPaymentItem,
  MyRecordListResponseSchema,
  MyPhotoListResponseSchema,
  MyPaymentListResponseSchema,
  MyMasterActivityListSchema,
  type MyMasterActivityList,
  MyMasterRecordListSchema,
  type MyMasterRecordList,
  MyMasterRecordDetailSchema,
  type MyMasterRecordDetail,
  IndividualBookingOptionsResponseSchema,
  type IndividualBookingOptionsResponse,
  type MyIndividualBookingCreate,
  MyIndividualBookingResponseSchema,
  type MyIndividualBookingResponse,
} from './schemas';
import { ApiError } from './client';

// ─── List pagination ─────────────────────────────────────────────────────────

export interface ListParams {
  page?: number;
  per_page?: number;
  /** Archive filter — soft-delete entities only (masters/locations/services/materials).
   *  Ignored by endpoints that don't declare it (tags, visitors). */
  status?: ArchiveStatus | null;
  /** Server-side sort — dictionary list endpoints only (#205); must be in the endpoint's whitelist. */
  sort_by?: string;
  sort_order?: 'asc' | 'desc';
  /** Server-side search (GH #212); min 2 chars server-enforced. */
  q?: string;
  /** Services only (GH #223): filter services linked to this material.
   *  Ignored by endpoints that don't declare it. */
  material_id?: string;
}

function listQuery(params?: ListParams): string {
  const search = new URLSearchParams();
  if (params?.page) search.set('page', String(params.page));
  if (params?.per_page) search.set('per_page', String(params.per_page));
  if (params?.status) search.set('status', params.status);
  if (params?.sort_by) search.set('sort_by', params.sort_by);
  if (params?.sort_order) search.set('sort_order', params.sort_order);
  if (params?.q) search.set('q', params.q);
  if (params?.material_id) search.set('material_id', params.material_id);
  const qs = search.toString();
  return qs ? `?${qs}` : '';
}

// ─── GH #345: unified deferred-delete payloads for staff/client/service/
// location/material (mirrors resolveDeleteTag GH #318 / resolveDeleteRecord
// GH #285 rev7) ────────────────────────────────────────────────────────────

/** Execute-path body: `expected` (uuid id-sets snapshotted from the dry-run
 *  tree) is MANDATORY on the new contract (bare DELETE → 422
 *  expected_state_required); resolutions (nullify/cascade) optional — the
 *  pure path sends only expected. */
export interface ResolveDeleteEntityPayload {
  expected: Record<string, string[]>;
  resolutions?: Record<string, string>;
}

// Type guard splitting the union: legacy callers (Tables/useClientsMutations,
// migrating in Tasks 6–7) still pass the flat resolutions map; its values are
// strings, so a non-string `expected` discriminates unambiguously.
function isEntityPayload(
  payload: ResolveDeleteEntityPayload | Record<string, string>,
): payload is ResolveDeleteEntityPayload {
  return typeof payload.expected === 'object' && payload.expected !== null;
}

/** New form → {expected, resolutions?} (no resolutions key on the pure path);
 *  legacy flat map → {resolutions: map}, wire-identical to the old body. */
function resolveDeleteBody(
  payload: ResolveDeleteEntityPayload | Record<string, string>,
): ResolveDeleteEntityPayload | { resolutions: Record<string, string> } {
  if (isEntityPayload(payload)) {
    const body: ResolveDeleteEntityPayload = { expected: payload.expected };
    if (payload.resolutions !== undefined) body.resolutions = payload.resolutions;
    return body;
  }
  return { resolutions: payload };
}

// ─── Masters (read-only view, GH #266 D8) ─────────────────────────────────
// The paginated /api/v1/masters getter left the client in #606: admin reads
// /masters/all (getAllMasters), the client site uses the public dictionary
// below. The backend route itself stays — staff-guarded (#606 §3.3).

/** #606 / ADR-015: anonymous masters dictionary for the client site —
 * bare array of 5-field rows, no parameters; archived rows are excluded
 * server-side. */
export async function getPublicMasters(): Promise<MasterPublicListResponse> {
  return api('/api/v1/public/masters', MasterPublicListResponseSchema);
}

// ─── Staff (GH #266 — the full staff directory) ───────────────────────────

/** Staff sort whitelist (#266): position EXCLUDED — M2M makes the sort ambiguous. */
export type StaffSortBy = 'name' | 'specialty' | 'color' | 'avatar' | 'status';

export async function getStaff(params?: ListParams & { sort_by?: StaffSortBy }): Promise<PaginatedResponse<StaffResponse>> {
  return api(`/api/v1/staff${listQuery(params)}`, StaffListResponseSchema);
}

export async function getStaffById(id: string): Promise<StaffResponse> {
  return api(`/api/v1/staff/${id}`, StaffResponseSchema);
}

export async function previewStaffAccount(
  id: string,
  phone: string,
): Promise<StaffAccountPreview> {
  return api(`/api/v1/staff/${id}/account/preview`, StaffAccountPreviewSchema, {
    method: 'POST',
    body: JSON.stringify({ phone }),
  });
}

export async function attachStaffAccount(
  id: string,
  data: StaffAccountAttach,
): Promise<StaffResponse> {
  return api(`/api/v1/staff/${id}/account`, StaffResponseSchema, {
    method: 'POST',
    body: JSON.stringify(StaffAccountAttachSchema.parse(data)),
  });
}

// Create a card — one transaction: person + optional master section (D5),
// position ids, and the create-only account checkbox (D6).
export async function createStaff(data: StaffCreate): Promise<StaffResponse> {
  return api('/api/v1/staff', StaffResponseSchema, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

// Full update via PUT — card + sections replace, atomically.
export async function updateStaff(id: string, data: StaffUpdate): Promise<StaffResponse> {
  return api(`/api/v1/staff/${id}`, StaffResponseSchema, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

// PATCH for partial updates — master is three-state (absent/null/payload).
export async function patchStaff(id: string, data: StaffPatch): Promise<StaffResponse> {
  return api(`/api/v1/staff/${id}`, StaffResponseSchema, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
}

// D6 dismissal checkboxes: {archive_master, archive_user}, both default true.
// An archive call without a body = consent to the preselected choice.
export async function archiveStaff(
  id: string,
  checkboxes?: StaffArchiveRequest,
): Promise<StaffResponse> {
  return api(`/api/v1/staff/${id}/archive`, StaffResponseSchema, {
    method: 'POST',
    ...(checkboxes !== undefined ? { body: JSON.stringify(StaffArchiveRequestSchema.parse(checkboxes)) } : {}),
  });
}

// Restores the PERSON only (master/user flags are explicit toggles, D3).
export async function restoreStaff(id: string): Promise<StaffResponse> {
  return api(`/api/v1/staff/${id}/restore`, StaffResponseSchema, { method: 'POST' });
}

// Dry-run preview (GH #345, mirror of dryRunDeleteRecord GH #285 rev7):
// DELETE ?dry_run=true without body. 204 No Content → resolves; 409 → ApiError
// with .dependencies tree. Staff with activities is BLOCKED (Mode B archive);
// a plain staff member resolves clean.
export async function dryRunDeleteStaff(id: string): Promise<void> {
  await api(`/api/v1/staff/${id}?dry_run=true`, z.any(), { method: 'DELETE' });
}

// Execute a hard delete (GH #345): body {resolutions?, expected} — `expected`
// is MANDATORY server-side (bare DELETE → 422 expected_state_required).
// Accepts the legacy flat resolutions map (pre-#345 callers) additively.
export async function resolveDeleteStaff(
  id: string,
  payload: ResolveDeleteEntityPayload | Record<string, string>,
): Promise<void> {
  await api(`/api/v1/staff/${id}`, z.any(), { method: 'DELETE', body: JSON.stringify(resolveDeleteBody(payload)) });
}

// ─── Positions (GH #266 D4 — salary-side dictionary) ──────────────────────

export async function getPositions(params?: ListParams): Promise<PaginatedResponse<PositionResponse>> {
  return api(`/api/v1/positions${listQuery(params)}`, PositionListResponseSchema);
}

export async function getPosition(id: string): Promise<PositionResponse> {
  return api(`/api/v1/positions/${id}`, PositionResponseSchema);
}

export async function createPosition(data: PositionCreate): Promise<PositionResponse> {
  return api('/api/v1/positions', PositionResponseSchema, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updatePosition(id: string, data: PositionUpdate): Promise<PositionResponse> {
  return api(`/api/v1/positions/${id}`, PositionResponseSchema, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

// PATCH for partial updates — title only.
export async function patchPosition(
  id: string,
  data: PositionPatch,
): Promise<PositionResponse> {
  return api(`/api/v1/positions/${id}`, PositionResponseSchema, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
}

// Execute a hard delete (GH #324 family contract). The commit body carries
// the MANDATORY {expected} snapshot — the payload param defaults to the
// leaf-clean {expected: {}} (the T6 deletePayment/deleteVisit pattern),
// preserving the existing one-arg in-repo call sites. Built-ins (is_system)
// are rejected server-side with 422 POSITION_IS_SYSTEM BEFORE the fork —
// the client never second-guesses which rows are protected.
export interface DeletePositionPayload {
  expected: Record<string, string[]>;
}

export async function deletePosition(id: string, payload: DeletePositionPayload = { expected: {} }): Promise<void> {
  await api(`/api/v1/positions/${id}`, z.any(), {
    method: 'DELETE',
    body: JSON.stringify({ expected: payload.expected }),
  });
}

// Dry-run preview (GH #324, mirror of tags GH #318): DELETE ?dry_run=true
// without body. 204 No Content → unheld position; 409 → ApiError with
// .dependencies tree (the single staff_positions node «Сотрудник» carries
// items: [{id, label}] = staff ids/names snapshotted for the `expected`
// commit). System positions never reach here (422 before the fork).
export async function dryRunDeletePosition(id: string): Promise<void> {
  await api(`/api/v1/positions/${id}?dry_run=true`, z.any(), { method: 'DELETE' });
}

// Execute a hard delete (GH #324) — body contract mirrors tags:
// {expected, resolutions?}. `expected` is MANDATORY; busy position carries
// {staff_positions: [staff ids]}, unheld {expected: {}}.
export interface ResolveDeletePositionPayload {
  expected: Record<string, string[]>;
  resolutions?: Record<string, string>;
}

export async function resolveDeletePosition(id: string, payload: ResolveDeletePositionPayload): Promise<void> {
  const body: ResolveDeletePositionPayload = { expected: payload.expected };
  if (payload.resolutions !== undefined) body.resolutions = payload.resolutions;
  await api(`/api/v1/positions/${id}`, z.any(), { method: 'DELETE', body: JSON.stringify(body) });
}

// ─── Specialties (GH #599 — studio direction dictionary) ───────────────────
// Mirror of the positions surface minus the position-only extras: no GET
// /{id}, no PUT (rename is PATCH), no system rows. The list has NO sort_by —
// the order is fixed server-side (title ASC, id ASC).

export async function getSpecialties(params?: ListParams): Promise<PaginatedResponse<SpecialtyResponse>> {
  return api(`/api/v1/specialties${listQuery(params)}`, SpecialtyListResponseSchema);
}

export async function createSpecialty(data: SpecialtyCreate): Promise<SpecialtyResponse> {
  return api('/api/v1/specialties', SpecialtyResponseSchema, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

// PATCH is the rename surface (title only).
export async function patchSpecialty(
  id: string,
  data: SpecialtyPatch,
): Promise<SpecialtyResponse> {
  return api(`/api/v1/specialties/${id}`, SpecialtyResponseSchema, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
}

// Execute a hard delete (GH #324 family contract, the positions transport).
// The commit body carries the MANDATORY {expected} snapshot — the payload
// param defaults to the leaf-clean {expected: {}} (the T6 pattern).
// Dependency semantics (unlike positions): `services` is a VISIBLE BLOCKING
// dep (occupied by any service incl. archived → 409 has_dependencies, never
// resolvable); `staff_specialties` is auto-cascade (the materials pattern) —
// a staff-held direction commits with {"resolutions": {}} and the cards
// survive. A free row is a leaf.
export interface DeleteSpecialtyPayload {
  expected: Record<string, string[]>;
}

export async function deleteSpecialty(id: string, payload: DeleteSpecialtyPayload = { expected: {} }): Promise<void> {
  await api(`/api/v1/specialties/${id}`, z.any(), {
    method: 'DELETE',
    body: JSON.stringify({ expected: payload.expected }),
  });
}

// Dry-run preview (GH #324 family, mirror of positions): DELETE ?dry_run=true
// without body. 204 No Content → free/staff-held-only row; 409 → ApiError
// with .dependencies tree (the blocking services node «Услуга» — no
// resolution is ever offered for it).
export async function dryRunDeleteSpecialty(id: string): Promise<void> {
  await api(`/api/v1/specialties/${id}?dry_run=true`, z.any(), { method: 'DELETE' });
}

// Execute a hard delete (GH #324 family) — body contract mirrors positions:
// {expected, resolutions?}. `expected` is MANDATORY; the staff-held path
// carries {expected: {}} + {"resolutions": {}} (auto-cascade), the free row
// {expected: {}}.
export interface ResolveDeleteSpecialtyPayload {
  expected: Record<string, string[]>;
  resolutions?: Record<string, string>;
}

export async function resolveDeleteSpecialty(id: string, payload: ResolveDeleteSpecialtyPayload): Promise<void> {
  const body: ResolveDeleteSpecialtyPayload = { expected: payload.expected };
  if (payload.resolutions !== undefined) body.resolutions = payload.resolutions;
  await api(`/api/v1/specialties/${id}`, z.any(), { method: 'DELETE', body: JSON.stringify(body) });
}

// ─── Locations ─────────────────────────────────────────────────────────────

export async function getLocations(params?: ListParams): Promise<PaginatedResponse<LocationResponse>> {
  return api(`/api/v1/locations${listQuery(params)}`, LocationListResponseSchema);
}

/** #601 / ADR-015: anonymous location dictionary for the client site —
 * bare array of 4-field rows, no parameters; archived and hidden
 * (is_public=false) rows are excluded server-side. */
export async function getPublicLocations(): Promise<LocationPublicListResponse> {
  return api('/api/v1/public/locations', LocationPublicListResponseSchema);
}

// ─── Photos (GH #211: paginated list with filters/sort) ─────────────────────

export interface PhotoListParams {
  page?: number;
  per_page?: number;
  q?: string;
  client_id?: string;
  location_id?: string;
  activity_id?: string;
  service_id?: string;
  tag_id?: string[];
  is_public?: boolean; // GH #479: mirror of backend PhotoListParams (bool | None; None = no filter)
  sort_by?: 'filename' | 'is_public' | 'created_at';
  sort_order?: 'asc' | 'desc';
}

export async function getPhotos(params?: PhotoListParams): Promise<PhotoListResponse> {
  const search = new URLSearchParams();
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null) continue;
      if (k === 'tag_id') (v as string[]).forEach((t) => search.append('tag_id', t));
      else search.set(k, String(v));
    }
  }
  const qs = search.toString();
  return api(`/api/v1/photos${qs ? `?${qs}` : ''}`, PhotoListResponseSchema);
}

export interface PhotoPublicListParams {
  service_id?: string;
  page?: number;
  per_page?: number;
  id?: string[];
}

/** #493 / ADR-015: anonymous gallery list — minimal schema,
 * `is_public` is forced server-side and not a parameter. */
export async function getPublicPhotos(params?: PhotoPublicListParams): Promise<PhotoPublicListResponse> {
  const search = new URLSearchParams();
  if (params) {
    if (params.service_id) search.set('service_id', params.service_id);
    if (params.id) params.id.forEach((i) => search.append('id', i));
    if (params.page !== undefined) search.set('page', String(params.page));
    if (params.per_page !== undefined) search.set('per_page', String(params.per_page));
  }
  const qs = search.toString();
  return api(`/api/v1/public/photos${qs ? `?${qs}` : ''}`, PhotoPublicListResponseSchema);
}

// ─── Photos CRUD ────────────────────────────────────────────────────────

export async function createPhoto(data: PhotoCreate): Promise<PhotoResponse> {
  return api('/api/v1/photos', PhotoResponseSchema, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updatePhoto(id: string, data: PhotoUpdate): Promise<PhotoResponse> {
  return api(`/api/v1/photos/${id}`, PhotoResponseSchema, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

// Execute a hard delete (GH #324 family contract). The commit body carries
// the MANDATORY {expected} snapshot — the payload param defaults to the
// leaf-clean {expected: {}} (the T6 deletePayment/deleteVisit pattern),
// preserving the existing one-arg in-repo call sites; the admin UI uses the
// dry-run/resolve pair below for the deferred flow.
export interface DeletePhotoPayload {
  expected: Record<string, string[]>;
}

export async function deletePhoto(id: string, payload: DeletePhotoPayload = { expected: {} }): Promise<void> {
  await api(`/api/v1/photos/${id}`, z.any(), {
    method: 'DELETE',
    body: JSON.stringify({ expected: payload.expected }),
  });
}

// Dry-run preview (GH #324, mirror of tags GH #318): DELETE ?dry_run=true
// without body. 204 No Content → clean photo; 409 → ApiError with
// .dependencies tree (the single photo_tags node «Тег» carries items:
// [{id, label}] = tag ids/titles snapshotted for the `expected` commit).
export async function dryRunDeletePhoto(id: string): Promise<void> {
  await api(`/api/v1/photos/${id}?dry_run=true`, z.any(), { method: 'DELETE' });
}

// Execute a hard delete (GH #324) — body contract mirrors tags:
// {expected, resolutions?}. `expected` is MANDATORY; tagged photo carries
// {photo_tags: [tag ids]}, clean photo {expected: {}}.
export interface ResolveDeletePhotoPayload {
  expected: Record<string, string[]>;
  resolutions?: Record<string, string>;
}

export async function resolveDeletePhoto(id: string, payload: ResolveDeletePhotoPayload): Promise<void> {
  const body: ResolveDeletePhotoPayload = { expected: payload.expected };
  if (payload.resolutions !== undefined) body.resolutions = payload.resolutions;
  await api(`/api/v1/photos/${id}`, z.any(), { method: 'DELETE', body: JSON.stringify(body) });
}

// ─── Services ──────────────────────────────────────────────────────────────

export async function getServices(params?: ListParams): Promise<PaginatedResponse<ServiceResponse>> {
  return api(`/api/v1/services${listQuery(params)}`, ServiceListResponseSchema);
}

/** #606 / ADR-015: anonymous services dictionary for the client site —
 * bare array, no parameters; archived and hidden (is_public=false) rows
 * are excluded server-side. */
export async function getPublicServices(): Promise<ServicePublicListResponse> {
  return api('/api/v1/public/services', ServicePublicListResponseSchema);
}

/** `GET /api/v1/public/individual-booking-options` — anonymous (ADR-015):
 * services eligible for the site individual booking + the schedule rules (GH #761). */
export async function getIndividualBookingOptions(): Promise<IndividualBookingOptionsResponse> {
  return api(
    '/api/v1/public/individual-booking-options',
    IndividualBookingOptionsResponseSchema,
  );
}

// ─── Activities ────────────────────────────────────────────────────────────

export async function getActivities(params: {
  date_from?: string;
  date_to?: string;
  service_id?: string;
  q?: string;
  page?: number;
  per_page?: number;
}): Promise<PaginatedResponse<ActivityResponse>> {
  const search = new URLSearchParams();
  if (params.date_from) search.set('date_from', params.date_from);
  if (params.date_to) search.set('date_to', params.date_to);
  if (params.service_id) search.set('service_id', params.service_id);
  if (params.q) search.set('q', params.q);
  if (params.page) search.set('page', String(params.page));
  if (params.per_page) search.set('per_page', String(params.per_page));
  const qs = search.toString();
  return api(`/api/v1/activities${qs ? `?${qs}` : ''}`, ActivityListResponseSchema);
}

export interface ActivityPublicListParams {
  date_from?: string; // YYYY-MM-DD
  date_to?: string; // YYYY-MM-DD
  page?: number;
  per_page?: number;
}

/** #600 / ADR-015: anonymous schedule list — minimal schema, private
 * activities are excluded server-side and not a parameter; without
 * date_from the window starts today. */
export async function getPublicActivities(params?: ActivityPublicListParams): Promise<ActivityPublicListResponse> {
  const search = new URLSearchParams();
  if (params) {
    if (params.date_from) search.set('date_from', params.date_from);
    if (params.date_to) search.set('date_to', params.date_to);
    if (params.page !== undefined) search.set('page', String(params.page));
    if (params.per_page !== undefined) search.set('per_page', String(params.per_page));
  }
  const qs = search.toString();
  return api(`/api/v1/public/activities${qs ? `?${qs}` : ''}`, ActivityPublicListResponseSchema);
}

export async function getActivity(id: string): Promise<ActivityResponse> {
  return api(`/api/v1/activities/${id}`, ActivityResponseSchema);
}

export async function createActivity(data: ActivityCreate): Promise<ActivityResponse> {
  return api('/api/v1/activities', ActivityResponseSchema, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

// Backend uses PUT (full update), not PATCH.
export async function updateActivity(
  id: string,
  data: Partial<ActivityCreate>,
): Promise<ActivityResponse> {
  return api(`/api/v1/activities/${id}`, ActivityResponseSchema, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

// PATCH for partial updates — only send the changed fields.
export async function patchActivity(
  id: string,
  data: ActivityPatch,
): Promise<ActivityResponse> {
  return api(`/api/v1/activities/${id}`, ActivityResponseSchema, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
}

// Dry-run preview (GH #286 D2, mirror of the records dry-run #285 rev7):
// DELETE ?dry_run=true without body. 204 No Content → resolves; 409 → ApiError
// with .dependencies tree (the RECURSIVE activity subtree — records → their
// visits/payments — carries items: [{id, label}] for one-line previews).
export async function dryRunDeleteActivity(id: string): Promise<void> {
  await api(`/api/v1/activities/${id}?dry_run=true`, z.any(), { method: 'DELETE' });
}

// Execute a hard activity delete (GH #286 D2, mirror of resolveDeleteRecord) —
// body contract: {expected}. `expected` is MANDATORY (bare DELETE → 422
// expected_state_required): uuid id-sets of the user-confirmed dry-run subtree
// {records, visits, payments}; backend answers 409 stale_dependencies on
// mismatch (auto deps photos/activity_tags are exempt from the check).
export interface DeleteActivityWithExpectedPayload {
  expected: Record<string, string[]>;
}

export async function deleteActivityWithExpected(
  id: string,
  payload: DeleteActivityWithExpectedPayload,
): Promise<void> {
  await api(`/api/v1/activities/${id}`, z.any(), {
    method: 'DELETE',
    body: JSON.stringify({ expected: payload.expected }),
  });
}

// Atomic last-week copy (#242): merge dedup server-side; week_start is the
// TARGET week's Monday, locations is the explicit checked list from the popup.
export async function copyWeek(params: {
  week_start: string;
  locations: string[];
}): Promise<CopyWeekResult> {
  return api('/api/v1/activities/copy-week', CopyWeekResultSchema, {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

// ─── Records ────────────────────────────────────────────────────────────────

export async function getRecord(id: string): Promise<RecordResponse> {
  return api(`/api/v1/records/${id}`, RecordResponseSchema);
}

export async function getRecords(params?: {
  date_from?: string;
  date_to?: string;
  client_id?: string;
  activity_id?: string;
  location_id?: string;
  service_id?: string;
  master_id?: string;
  status?: VisitStatus;
  q?: string;
  sort_by?: string;
  sort_order?: string;
  page?: number;
  per_page?: number;
}): Promise<PaginatedResponse<RecordResponse>> {
  const search = new URLSearchParams();
  if (params?.date_from) search.set('date_from', params.date_from);
  if (params?.date_to) search.set('date_to', params.date_to);
  if (params?.client_id) search.set('client_id', params.client_id);
  if (params?.activity_id) search.set('activity_id', params.activity_id);
  if (params?.location_id) search.set('location_id', params.location_id);
  if (params?.service_id) search.set('service_id', params.service_id);
  if (params?.master_id) search.set('master_id', params.master_id);
  if (params?.status) search.set('status', params.status);
  if (params?.q) search.set('q', params.q);
  if (params?.sort_by) search.set('sort_by', params.sort_by);
  if (params?.sort_order) search.set('sort_order', params.sort_order);
  if (params?.page) search.set('page', String(params.page));
  if (params?.per_page) search.set('per_page', String(params.per_page));
  const qs = search.toString();
  return api(`/api/v1/records${qs ? `?${qs}` : ''}`, RecordListResponseSchema);
}

// GH #213: composite read endpoint for the records table — records + display
// fields (client name, activity start, service/master/location, paid) in one
// request. Param serialization mirrors getRecords byte-for-byte (single
// RecordListParams class on the backend).
export async function getRecordsView(params?: {
  date_from?: string;
  date_to?: string;
  client_id?: string;
  activity_id?: string;
  location_id?: string;
  service_id?: string;
  master_id?: string;
  status?: VisitStatus;
  q?: string;
  sort_by?: string;
  sort_order?: string;
  page?: number;
  per_page?: number;
}): Promise<PaginatedResponse<RecordView>> {
  const search = new URLSearchParams();
  if (params?.date_from) search.set('date_from', params.date_from);
  if (params?.date_to) search.set('date_to', params.date_to);
  if (params?.client_id) search.set('client_id', params.client_id);
  if (params?.activity_id) search.set('activity_id', params.activity_id);
  if (params?.location_id) search.set('location_id', params.location_id);
  if (params?.service_id) search.set('service_id', params.service_id);
  if (params?.master_id) search.set('master_id', params.master_id);
  if (params?.status) search.set('status', params.status);
  if (params?.q) search.set('q', params.q);
  if (params?.sort_by) search.set('sort_by', params.sort_by);
  if (params?.sort_order) search.set('sort_order', params.sort_order);
  if (params?.page) search.set('page', String(params.page));
  if (params?.per_page) search.set('per_page', String(params.per_page));
  const qs = search.toString();
  return api(`/api/v1/records/view${qs ? `?${qs}` : ''}`, RecordViewListResponseSchema);
}

// ─── Clients ────────────────────────────────────────────────────────────────

export async function getClientsWithStats(
  // GH #232: `ids` serializes as repeated `id` query keys (backend accepts
  // ≤100 after dedup). Keys are collected explicitly — no spread of the
  // filters bag into searchParams.
  params?: Record<string, string | number | boolean | string[] | null | undefined>,
): Promise<PaginatedResponse<ClientWithStats>> {
  const search = new URLSearchParams();
  if (params) {
    Object.entries(params).forEach(([key, value]) => {
      if (key === 'ids') return; // handled explicitly below
      if (value !== undefined && value !== null && value !== '') {
        search.append(key, String(value));
      }
    });
    if (Array.isArray(params.ids)) {
      for (const id of params.ids) search.append('id', id);
    }
  }
  const qs = search.toString();
  return api(`/api/v1/clients${qs ? `?${qs}` : ''}`, ClientListResponseSchema);
}

// GH #211: light paginated client list for photo pickers/typeaheads.
// Photo pickers always request status: "active" — archived clients must not
// surface (spec §7.3).
export interface ClientListParams {
  q?: string;
  phone?: string; // GH #221: digits-mode national-substring filter, 4-15 digits
  per_page?: number;
  page?: number;
  status?: 'active' | 'archived';
}

export async function getClientsPaged(
  params: ClientListParams,
): Promise<PaginatedResponse<ClientWithStats>> {
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) search.set(k, String(v));
  }
  const qs = search.toString();
  return api(`/api/v1/clients${qs ? `?${qs}` : ''}`, ClientListResponseSchema);
}

export async function createClient(data: ClientCreate): Promise<ClientResponse> {
  return api('/api/v1/clients', ClientResponseSchema, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateClient(id: string, data: ClientUpdate): Promise<ClientResponse> {
  return api(`/api/v1/clients/${id}`, ClientResponseSchema, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function patchClient(
  id: string,
  data: Partial<Pick<ClientResponse, 'name' | 'phone' | 'email' | 'channel' | 'notification_enabled'>>,
): Promise<ClientResponse> {
  return api(`/api/v1/clients/${id}`, ClientResponseSchema, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
}

export async function archiveClient(id: string): Promise<ClientResponse> {
  return api(`/api/v1/clients/${id}/archive`, ClientResponseSchema, { method: 'POST' });
}

export async function restoreClient(id: string): Promise<ClientResponse> {
  return api(`/api/v1/clients/${id}/restore`, ClientResponseSchema, { method: 'POST' });
}

// Dry-run preview (GH #345, mirror of dryRunDeleteRecord GH #285 rev7):
// DELETE ?dry_run=true without body. 204 No Content → resolves; 409 → ApiError
// with .dependencies tree (client nodes carry items: [{id, label}]).
export async function dryRunDeleteClient(id: string): Promise<void> {
  await api(`/api/v1/clients/${id}?dry_run=true`, z.any(), { method: 'DELETE' });
}

// Execute a hard delete (GH #345): body {resolutions?, expected} — `expected`
// is MANDATORY server-side (bare DELETE → 422 expected_state_required).
// Client is the only entity whose resolvable commit carries both. Accepts the
// legacy flat resolutions map (pre-#345 callers) additively.
export async function resolveDeleteClient(
  id: string,
  payload: ResolveDeleteEntityPayload | Record<string, string>,
): Promise<void> {
  await api(`/api/v1/clients/${id}`, z.any(), { method: 'DELETE', body: JSON.stringify(resolveDeleteBody(payload)) });
}

// ─── Payments ───────────────────────────────────────────────────────────────

export async function getPayments(params?: {
  record_id?: string;
  page?: number;
  per_page?: number;
}): Promise<PaginatedResponse<PaymentResponse>> {
  const search = new URLSearchParams();
  if (params?.record_id) search.set('record_id', params.record_id);
  if (params?.page) search.set('page', String(params.page));
  if (params?.per_page) search.set('per_page', String(params.per_page));
  const qs = search.toString();
  return api(`/api/v1/payments${qs ? `?${qs}` : ''}`, PaymentListResponseSchema);
}

export async function getPaymentTotals(recordIds: string[]): Promise<Record<string, number>> {
  const search = new URLSearchParams();
  recordIds.forEach((id) => search.append('record_ids', id));
  const qs = search.toString();
  const res = await api(`/api/v1/payments/totals${qs ? `?${qs}` : ''}`, PaymentTotalsResponseSchema);
  return res.totals;
}

// ─── Records CRUD ─────────────────────────────────────────────────────────

export async function createRecord(data: RecordCreate): Promise<RecordResponse> {
  return api('/api/v1/records', RecordResponseSchema, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function createQuickRecord(data: QuickRecordCreate): Promise<RecordResponse> {
  return api('/api/v1/records/quick', RecordResponseSchema, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateRecord(id: string, data: RecordUpdate): Promise<RecordResponse> {
  return api(`/api/v1/records/${id}`, RecordResponseSchema, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

// Dry-run preview (GH #285 rev7): DELETE ?dry_run=true without body.
// 204 No Content → resolves; 409 → ApiError with .dependencies tree
// (record nodes carry items: [{id, label}] for one-line previews).
export async function dryRunDeleteRecord(id: string): Promise<void> {
  await api(`/api/v1/records/${id}?dry_run=true`, z.any(), { method: 'DELETE' });
}

// Execute a hard delete (GH #285 rev7) — body contract: {expected, resolutions?}.
// `expected` is MANDATORY (contract "every delete carries state"): uuid id-sets
// snapshotted from the dry-run tree; backend answers 409 stale_dependencies on
// mismatch. resolutions (nullify/cascade) optional — pure path sends only expected.
export interface ResolveDeleteRecordPayload {
  expected: Record<string, string[]>;
  resolutions?: Record<string, string>;
}

export async function resolveDeleteRecord(id: string, payload: ResolveDeleteRecordPayload): Promise<void> {
  const body: ResolveDeleteRecordPayload = { expected: payload.expected };
  if (payload.resolutions !== undefined) body.resolutions = payload.resolutions;
  await api(`/api/v1/records/${id}`, z.any(), { method: 'DELETE', body: JSON.stringify(body) });
}

export async function patchRecord(id: string, data: Partial<Pick<RecordResponse, 'status' | 'comment' | 'custom_price'> & { visits?: Array<{ visitor_id?: string | null; tariff_id?: string | null; price: number; custom_price?: number | null; status?: string }> }>): Promise<RecordResponse> {
  return api(`/api/v1/records/${id}`, RecordResponseSchema, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
}

// ─── Payments CRUD ────────────────────────────────────────────────────────

export async function createPayment(data: PaymentCreate): Promise<PaymentResponse> {
  return api('/api/v1/payments', PaymentResponseSchema, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updatePayment(id: string, data: PaymentUpdate): Promise<PaymentResponse> {
  return api(`/api/v1/payments/${id}`, PaymentResponseSchema, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

// PATCH for partial updates — only send the changed fields.
export async function patchPayment(
  id: string,
  data: { amount?: number; method?: string },
): Promise<PaymentResponse> {
  return api(`/api/v1/payments/${id}`, PaymentResponseSchema, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
}

// Execute a hard delete (GH #324 family contract, leaf): the commit carries
// the MANDATORY {expected} body (bare DELETE → 422 expected_state_required
// server-side). Payments are leaves — their preview tree is always empty, so
// the default body is the leaf-clean snapshot {expected: {}}; the payload
// param stays optional to preserve the existing one-arg in-repo call sites.
export interface DeletePaymentPayload {
  expected: Record<string, string[]>;
}

export async function deletePayment(id: string, payload: DeletePaymentPayload = { expected: {} }): Promise<void> {
  await api(`/api/v1/payments/${id}`, z.any(), {
    method: 'DELETE',
    body: JSON.stringify({ expected: payload.expected }),
  });
}

// ─── Client Visitors ─────────────────────────────────────────────────────

export async function getClientVisitors(clientId: string): Promise<VisitorResponse[]> {
  return api(`/api/v1/clients/${clientId}/visitors`, z.array(VisitorResponseSchema));
}

// ─── Visitors CRUD ────────────────────────────────────────────────────────

export async function getVisitors(params?: ListParams): Promise<PaginatedResponse<VisitorResponse>> {
  return api(`/api/v1/visitors${listQuery(params)}`, VisitorListResponseSchema);
}

export async function createVisitor(data: VisitorCreate): Promise<VisitorResponse> {
  return api('/api/v1/visitors', VisitorResponseSchema, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateVisitor(id: string, data: VisitorUpdate): Promise<VisitorResponse> {
  return api(`/api/v1/visitors/${id}`, VisitorResponseSchema, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function patchVisitor(id: string, data: VisitorUpdate): Promise<VisitorResponse> {
  return api(`/api/v1/visitors/${id}`, VisitorResponseSchema, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
}

// Execute a hard delete (GH #324 family contract, Task 8). The commit body
// carries the MANDATORY {expected} snapshot — the payload param defaults to
// the leaf-clean {expected: {}} (the T6 deletePayment/deleteVisit pattern),
// preserving the existing one-arg in-repo call sites (the anonymous-visit
// conversion rollback deletes a just-created, visit-less visitor). With
// visits the deferred pipeline sends BOTH groups {visits, visitor_tags}
// via resolveDeleteVisitor below.
export interface DeleteVisitorPayload {
  expected: Record<string, string[]>;
}

export async function deleteVisitor(id: string, payload: DeleteVisitorPayload = { expected: {} }): Promise<void> {
  await api(`/api/v1/visitors/${id}`, z.any(), {
    method: 'DELETE',
    body: JSON.stringify({ expected: payload.expected }),
  });
}

// Dry-run preview (GH #324 Task 8, mirror of photos/positions): DELETE
// ?dry_run=true without body. 204 No Content → visit-less visitor; 409 →
// ApiError with .dependencies tree — the «Посещение» node (NON-auto,
// allowed_actions: ["cascade"], items: [{id, label}] = visit ids/labels
// snapshotted for the `expected` commit) AND the visitor_tags auto node
// (join rows die with the visitor).
export async function dryRunDeleteVisitor(id: string): Promise<void> {
  await api(`/api/v1/visitors/${id}?dry_run=true`, z.any(), { method: 'DELETE' });
}

// Execute a hard delete (GH #324 Task 8) — body contract mirrors the family:
// {expected, resolutions?}. `expected` is MANDATORY and carries BOTH groups'
// id-sets built from the dialog tree's items (visits + visitor_tags — the
// executor deletes both); a visit-less visitor commits as {expected: {}}.
export interface ResolveDeleteVisitorPayload {
  expected: Record<string, string[]>;
  resolutions?: Record<string, string>;
}

export async function resolveDeleteVisitor(id: string, payload: ResolveDeleteVisitorPayload): Promise<void> {
  const body: ResolveDeleteVisitorPayload = { expected: payload.expected };
  if (payload.resolutions !== undefined) body.resolutions = payload.resolutions;
  await api(`/api/v1/visitors/${id}`, z.any(), { method: 'DELETE', body: JSON.stringify(body) });
}

// ─── Client Phone Lookup (GH #212: /clients/search → /clients/get) ──────────

export async function getClientByPhone(phone: string): Promise<ClientResponse> {
  return api(
    `/api/v1/clients/get?phone=${encodeURIComponent(phone)}`,
    ClientResponseSchema,
  );
}

// GH #213: per-id client fetch (ClientQuickCard header, ActivityDetailsModal).
// Backend route: GET /clients/{client_id} → ClientResponse (clients.py:73-89).
export async function getClientById(id: string): Promise<ClientResponse> {
  return api(`/api/v1/clients/${id}`, ClientResponseSchema);
}

// ─── Visit Status ─────────────────────────────────────────────────────────

export async function updateVisitStatus(id: string, status: string): Promise<VisitResponse> {
  return api(`/api/v1/visits/${id}/status`, VisitResponseSchema, {
    method: 'PUT',
    body: JSON.stringify({ status }),
  });
}

// ─── Visits CRUD ────────────────────────────────────────────────────────

export async function createVisit(data: VisitCreate): Promise<VisitResponse> {
  return api('/api/v1/visits', VisitResponseSchema, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function patchVisit(id: string, data: VisitPatch): Promise<VisitResponse> {
  return api(`/api/v1/visits/${id}`, VisitResponseSchema, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
}

// Execute a hard delete (GH #324 family contract, leaf): the commit carries
// the MANDATORY {expected} body (bare DELETE → 422 expected_state_required
// server-side). Visits are leaves — their preview tree is always empty, so
// the default body is the leaf-clean snapshot {expected: {}}; the payload
// param stays optional to preserve the existing one-arg in-repo call sites.
export interface DeleteVisitPayload {
  expected: Record<string, string[]>;
}

export async function deleteVisit(id: string, payload: DeleteVisitPayload = { expected: {} }): Promise<void> {
  await api(`/api/v1/visits/${id}`, z.any(), {
    method: 'DELETE',
    body: JSON.stringify({ expected: payload.expected }),
  });
}

// ─── Tags ──────────────────────────────────────────────────────────────────

export async function getTags(params?: ListParams): Promise<PaginatedResponse<TagResponse>> {
  return api(`/api/v1/tags${listQuery(params)}`, TagListResponseSchema);
}

export async function getTag(id: string): Promise<TagResponse> {
  return api(`/api/v1/tags/${id}`, TagResponseSchema);
}

export async function createTag(data: TagCreate): Promise<TagResponse> {
  return api('/api/v1/tags', TagResponseSchema, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateTag(id: string, data: TagUpdate): Promise<TagResponse> {
  return api(`/api/v1/tags/${id}`, TagResponseSchema, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

export async function deleteTag(id: string): Promise<void> {
  await api(`/api/v1/tags/${id}`, z.any(), { method: 'DELETE' });
}

// Dry-run preview (GH #318, mirror of records GH #285 rev7): DELETE ?dry_run=true
// without body. 204 No Content → resolves; 409 → ApiError with .dependencies tree
// (nodes carry items: [{id, label}] for one-line previews).
export async function dryRunDeleteTag(id: string): Promise<void> {
  await api(`/api/v1/tags/${id}?dry_run=true`, z.any(), { method: 'DELETE' });
}

// Execute a hard delete (GH #318) — body contract mirrors records: {expected, resolutions?}.
// `expected` is MANDATORY (contract "every delete carries state"): uuid id-sets
// snapshotted from the dry-run tree; backend answers 409 stale_dependencies on
// mismatch. resolutions (nullify/cascade) optional — pure path sends only expected.
export interface ResolveDeleteTagPayload {
  expected: Record<string, string[]>;
  resolutions?: Record<string, string>;
}

export async function resolveDeleteTag(id: string, payload: ResolveDeleteTagPayload): Promise<void> {
  const body: ResolveDeleteTagPayload = { expected: payload.expected };
  if (payload.resolutions !== undefined) body.resolutions = payload.resolutions;
  await api(`/api/v1/tags/${id}`, z.any(), { method: 'DELETE', body: JSON.stringify(body) });
}

// ─── Services CRUD ─────────────────────────────────────────────────────────

export async function createService(data: z.input<typeof ServiceCreateSchema>): Promise<ServiceResponse> {
  return api('/api/v1/services', ServiceResponseSchema, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateService(id: string, data: ServiceUpdate): Promise<ServiceResponse> {
  return api(`/api/v1/services/${id}`, ServiceResponseSchema, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

// PATCH for partial updates — only send the changed fields.
export async function patchService(
  id: string,
  data: Partial<ServiceUpdate>,
): Promise<ServiceResponse> {
  return api(`/api/v1/services/${id}`, ServiceResponseSchema, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
}

export async function archiveService(id: string): Promise<ServiceResponse> {
  return api(`/api/v1/services/${id}/archive`, ServiceResponseSchema, { method: 'POST' });
}

export async function restoreService(id: string): Promise<ServiceResponse> {
  return api(`/api/v1/services/${id}/restore`, ServiceResponseSchema, { method: 'POST' });
}

// Dry-run preview (GH #345, mirror of dryRunDeleteRecord GH #285 rev7):
// DELETE ?dry_run=true without body. 204 No Content → resolves; 409 → ApiError
// with .dependencies tree. Service with activities is BLOCKED (Mode B archive).
export async function dryRunDeleteService(id: string): Promise<void> {
  await api(`/api/v1/services/${id}?dry_run=true`, z.any(), { method: 'DELETE' });
}

// Execute a hard delete (GH #345): body {resolutions?, expected} — `expected`
// is MANDATORY server-side (bare DELETE → 422 expected_state_required).
// Accepts the legacy flat resolutions map (pre-#345 callers) additively.
export async function resolveDeleteService(
  id: string,
  payload: ResolveDeleteEntityPayload | Record<string, string>,
): Promise<void> {
  await api(`/api/v1/services/${id}`, z.any(), { method: 'DELETE', body: JSON.stringify(resolveDeleteBody(payload)) });
}

// ─── Locations CRUD ────────────────────────────────────────────────────────

export async function createLocation(data: z.input<typeof LocationCreateSchema>): Promise<LocationResponse> {
  return api('/api/v1/locations', LocationResponseSchema, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateLocation(id: string, data: LocationUpdate): Promise<LocationResponse> {
  return api(`/api/v1/locations/${id}`, LocationResponseSchema, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

// PATCH for partial updates — only send the changed fields.
export async function patchLocation(
  id: string,
  data: Partial<LocationUpdate>,
): Promise<LocationResponse> {
  return api(`/api/v1/locations/${id}`, LocationResponseSchema, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
}

export async function archiveLocation(id: string): Promise<LocationResponse> {
  return api(`/api/v1/locations/${id}/archive`, LocationResponseSchema, { method: 'POST' });
}

export async function restoreLocation(id: string): Promise<LocationResponse> {
  return api(`/api/v1/locations/${id}/restore`, LocationResponseSchema, { method: 'POST' });
}

// Dry-run preview (GH #345, mirror of dryRunDeleteRecord GH #285 rev7):
// DELETE ?dry_run=true without body. 204 No Content → resolves; 409 → ApiError
// with .dependencies tree. Location with activities is BLOCKED (Mode B archive).
export async function dryRunDeleteLocation(id: string): Promise<void> {
  await api(`/api/v1/locations/${id}?dry_run=true`, z.any(), { method: 'DELETE' });
}

// Execute a hard delete (GH #345): body {resolutions?, expected} — `expected`
// is MANDATORY server-side (bare DELETE → 422 expected_state_required).
// Accepts the legacy flat resolutions map (pre-#345 callers) additively.
export async function resolveDeleteLocation(
  id: string,
  payload: ResolveDeleteEntityPayload | Record<string, string>,
): Promise<void> {
  await api(`/api/v1/locations/${id}`, z.any(), { method: 'DELETE', body: JSON.stringify(resolveDeleteBody(payload)) });
}

export async function reorderLocations(ids: string[]): Promise<void> {
  await api('/api/v1/locations/reorder', z.any(), {
    method: 'PUT',
    body: JSON.stringify({ ids }),
  });
}

// ─── Materials ──────────────────────────────────────────────────────────

export async function getMaterials(params?: ListParams): Promise<PaginatedResponse<MaterialResponse>> {
  return api(`/api/v1/materials${listQuery(params)}`, MaterialListResponseSchema);
}

export async function createMaterial(data: MaterialCreate): Promise<MaterialResponse> {
  return api('/api/v1/materials', MaterialResponseSchema, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function updateMaterial(id: string, data: MaterialUpdate): Promise<MaterialResponse> {
  return api(`/api/v1/materials/${id}`, MaterialResponseSchema, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

// PATCH for partial updates — only send the changed fields.
export async function patchMaterial(
  id: string,
  data: Partial<MaterialUpdate>,
): Promise<MaterialResponse> {
  return api(`/api/v1/materials/${id}`, MaterialResponseSchema, {
    method: 'PATCH',
    body: JSON.stringify(data),
  });
}

export async function archiveMaterial(id: string): Promise<MaterialResponse> {
  return api(`/api/v1/materials/${id}/archive`, MaterialResponseSchema, { method: 'POST' });
}

export async function restoreMaterial(id: string): Promise<MaterialResponse> {
  return api(`/api/v1/materials/${id}/restore`, MaterialResponseSchema, { method: 'POST' });
}

// Dry-run preview (GH #345, mirror of dryRunDeleteRecord GH #285 rev7):
// DELETE ?dry_run=true without body. 204 No Content → resolves; 409 → ApiError
// with .dependencies tree (Material's only dep is AUTO — services links).
export async function dryRunDeleteMaterial(id: string): Promise<void> {
  await api(`/api/v1/materials/${id}?dry_run=true`, z.any(), { method: 'DELETE' });
}

// Execute a hard delete (GH #345): body {resolutions?, expected} — `expected`
// is MANDATORY server-side (bare DELETE → 422 expected_state_required).
// Accepts the legacy flat resolutions map (pre-#345 callers) additively.
export async function resolveDeleteMaterial(
  id: string,
  payload: ResolveDeleteEntityPayload | Record<string, string>,
): Promise<void> {
  await api(`/api/v1/materials/${id}`, z.any(), { method: 'DELETE', body: JSON.stringify(resolveDeleteBody(payload)) });
}

// ─── Dictionary bare /all endpoints (GH #205) ────────────────────────────────

/** Params for bare /all dictionary endpoints (#205). */
export interface AllParams {
  status?: 'active' | 'all' | 'archived';
}

function allQuery(params?: AllParams): string {
  const search = new URLSearchParams();
  if (params?.status) search.set('status', params.status);
  const qs = search.toString();
  return qs ? `?${qs}` : '';
}

export async function getAllMasters(params?: AllParams): Promise<MasterViewResponse[]> {
  return api(`/api/v1/masters/all${allQuery(params)}`, MasterViewAllResponseSchema);
}

export async function getAllStaff(params?: AllParams): Promise<StaffResponse[]> {
  return api(`/api/v1/staff/all${allQuery(params)}`, StaffAllResponseSchema);
}

// Plain dictionary — no archive status, no params (GH #205 bare-array contract).
export async function getAllPositions(): Promise<PositionResponse[]> {
  return api('/api/v1/positions/all', PositionAllResponseSchema);
}

// GH #599: same plain-dictionary shape — the dropdown source for service
// forms and staff checkboxes (BARE_LIST_MAX_ROWS guard lives server-side).
export async function getAllSpecialties(): Promise<SpecialtyResponse[]> {
  return api('/api/v1/specialties/all', SpecialtyAllResponseSchema);
}

export async function getAllLocations(params?: AllParams): Promise<LocationResponse[]> {
  return api(`/api/v1/locations/all${allQuery(params)}`, LocationAllResponseSchema);
}

export async function getAllServices(params?: AllParams): Promise<ServiceResponse[]> {
  return api(`/api/v1/services/all${allQuery(params)}`, ServiceAllResponseSchema);
}

export async function getAllMaterials(params?: AllParams): Promise<MaterialResponse[]> {
  return api(`/api/v1/materials/all${allQuery(params)}`, MaterialAllResponseSchema);
}

/** Tags have no archive status — no params. */
export async function getAllTags(): Promise<TagResponse[]> {
  return api('/api/v1/tags/all', TagAllResponseSchema);
}

// ─── Audit log (GH #344 spec §6 — admin-only reading surface) ──────────────

/** Conjunctive filters of GET /api/v1/audit-logs (spec §6); sort is fixed
 *  server-side (created_at DESC) — no sort params exist in v1. */
export interface AuditLogListParams {
  page?: number;
  per_page?: number;
  user_id?: string;
  action?: string;
  entity?: string;
  entity_id?: string;
  date_from?: string; // YYYY-MM-DD, 00:00:00 inclusive
  date_to?: string; // YYYY-MM-DD, through the end of the day
}

export async function getAuditLogs(
  params?: AuditLogListParams,
): Promise<PaginatedResponse<AuditLogResponse>> {
  const search = new URLSearchParams();
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== '') search.set(k, String(v));
    }
  }
  const qs = search.toString();
  return api(`/api/v1/audit-logs${qs ? `?${qs}` : ''}`, AuditLogListResponseSchema);
}

export async function getAuditLogAuthors(): Promise<AuditLogAuthorResponse[]> {
  return api('/api/v1/audit-logs/authors', z.array(AuditLogAuthorResponseSchema));
}

export interface NotificationDeliveryListParams {
  state?: NotificationDeliveryState;
  event?: string;
  date_from?: string;
  date_to?: string;
  page?: number;
  per_page?: number;
}

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
});

export async function listNotificationDeliveries(
  params: NotificationDeliveryListParams = {},
): Promise<PaginatedResponse<NotificationDelivery>> {
  const validated = z.object({
    state: NotificationDeliveryStateSchema.optional(), event: z.string().max(100).optional(),
    date_from: isoDay.optional(), date_to: isoDay.optional(),
    page: z.number().int().min(1).optional(), per_page: z.number().int().min(1).max(100).optional(),
  }).strict().parse(params);
  if (validated.date_from && validated.date_to && validated.date_from > validated.date_to) {
    throw new Error('date_from must not be later than date_to');
  }
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(validated)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  const query = search.toString();
  return api(`/api/v1/notifications/deliveries${query ? `?${query}` : ''}`, NotificationDeliveryListSchema);
}

export async function getNotificationDelivery(id: string): Promise<NotificationDeliveryDetail> {
  return api(`/api/v1/notifications/deliveries/${encodeURIComponent(z.string().uuid().parse(id))}`, NotificationDeliveryDetailSchema);
}

export async function resendNotification(deliveryId: string): Promise<{ id: string }> {
  const delivery_id = z.string().uuid().parse(deliveryId);
  return api('/api/v1/notifications/send', NotificationResendResponseSchema, {
    method: 'POST', body: JSON.stringify({ delivery_id }),
  });
}

export async function listNotificationTemplates(params: {
  event?: NotificationTemplateEvent; channel?: 'telegram' | 'universal'; page?: number; per_page?: number;
} = {}): Promise<PaginatedResponse<NotificationTemplate>> {
  const validated = z.object({
    event: NotificationTemplateEventSchema.optional(),
    channel: z.enum(['telegram', 'universal']).optional(),
    page: z.number().int().min(1).optional(),
    per_page: z.number().int().min(1).max(100).optional(),
  }).strict().parse(params);
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(validated)) {
    if (value !== undefined) search.set(key, String(value));
  }
  const query = search.toString();
  return api(`/api/v1/notifications/templates${query ? `?${query}` : ''}`, NotificationTemplateListSchema);
}

export async function createNotificationTemplate(data: NotificationTemplateInput): Promise<NotificationTemplate> {
  return api('/api/v1/notifications/templates', NotificationTemplateSchema, {
    method: 'POST', body: JSON.stringify(NotificationTemplateInputSchema.parse(data)),
  });
}

export async function updateNotificationTemplate(id: string, data: NotificationTemplateInput): Promise<NotificationTemplate> {
  return api(`/api/v1/notifications/templates/${encodeURIComponent(z.string().uuid().parse(id))}`, NotificationTemplateSchema, {
    method: 'PUT', body: JSON.stringify(NotificationTemplateInputSchema.parse(data)),
  });
}

export async function deleteNotificationTemplate(id: string): Promise<void> {
  await api(`/api/v1/notifications/templates/${encodeURIComponent(z.string().uuid().parse(id))}`, z.any(), { method: 'DELETE' });
}

export async function previewNotificationTemplate(data: NotificationTemplatePreviewInput): Promise<NotificationTemplatePreview> {
  return api('/api/v1/notifications/templates/preview', NotificationTemplatePreviewSchema, {
    method: 'POST', body: JSON.stringify(NotificationTemplatePreviewInputSchema.parse(data)),
  });
}

// #818 — stop-crane: the GET loads the pause state + the queue counter;
// the PATCH answer IS the new state (the UI never re-GETs after a write).
export async function getNotificationSettings(): Promise<NotificationSettings> {
  return api('/api/v1/notifications/settings', NotificationSettingsSchema);
}

export async function updateNotificationSettings(data: NotificationSettingsWriteBody): Promise<NotificationSettings> {
  return api('/api/v1/notifications/settings', NotificationSettingsSchema, {
    method: 'PATCH', body: JSON.stringify(NotificationSettingsWriteBodySchema.parse(data)),
  });
}

export async function clearNotificationQueue(): Promise<NotificationQueueClearResult> {
  return api('/api/v1/notifications/queue/clear', NotificationQueueClearResultSchema, { method: 'POST' });
}


// ─── Auth (GH #247 spec §3.6/§4.1) ────────────────────────────────────────

export async function login(phone: string, password: string): Promise<AuthMe> {
  return api('/api/v1/auth/login', AuthMeSchema, {
    method: 'POST',
    body: JSON.stringify({ phone, password }),
  });
}

export async function logout(): Promise<void> {
  await api('/api/v1/auth/logout', z.any(), { method: 'POST' });
}

// #584 §4.5/§5: getMe() is REMOVED — /auth/me is deleted from the backend.
// The guest bootstrap is now the whoami chain: getMyWhoami() →
// getMyStaffProfile(branch) (see the section below). AuthMeSchema stays
// for the login response only.

// POST /auth/change-password (GH #262 spec §4): wrong current password →
// 401 AUTH_INVALID_CREDENTIALS, policy breach → 422 PASSWORD_POLICY; 204
// keeps the current session and revokes all others (server-side).
export async function changePassword(data: ChangePassword): Promise<void> {
  await api('/api/v1/auth/change-password', z.any(), {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

// ─── «Кто я» + staff branches (#584 spec §4.1/§4.3) ───────────────────────
// GET /api/v1/my is the audience-neutral whoami; the staff profile lives
// under STATIC branch prefixes — a dynamic {branch} path parameter is
// forbidden by the spec (it would shadow GET /my/client and the settings
// branches by registration order). The branch is the audience address,
// never different data: same account, same rows.

// Guest bootstrap probe (spec §5): a 401 here means "no session" —
// resolved to null, not thrown, so AuthContext can distinguish guest from
// error. The 401 also never triggers the unauthorized handler (client.ts:
// the exact-path GET /api/v1/my exception — NOT a /my prefix).
export async function getMyWhoami(): Promise<MyWhoami | null> {
  try {
    return await api('/api/v1/my', MyWhoamiSchema);
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return null;
    throw e;
  }
}

// Branch profile + permissions (GH #262 §4 own data + the account half
// that moved from /auth/me). The master branch additionally carries the
// master section and its snapshot; the admin branch leaves them null.
export async function getMyStaffProfile(branch: StaffBranch): Promise<MyStaffProfile> {
  return api(`/api/v1/my/${branch}`, MyStaffProfileSchema);
}

// Partial update: only sent keys apply, explicit null clears a nullable
// field (domain-rules/profile.md). Returns the full branch profile.
export async function updateMyStaffProfile(
  branch: StaffBranch,
  data: MyProfileUpdate,
): Promise<MyStaffProfile> {
  return api(`/api/v1/my/${branch}`, MyStaffProfileSchema, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

// Multipart avatar upload — the former /my/portrait, renamed by #584
// (decision 2026-11-13); the upload contract is unchanged (5 MB,
// JPEG/PNG/WebP). The browser sets the boundary Content-Type itself
// (client.ts skips the JSON default for FormData bodies).
export async function uploadAvatar(branch: StaffBranch, file: File): Promise<AvatarResponse> {
  const form = new FormData();
  form.append('file', file);
  return api(`/api/v1/my/${branch}/avatar`, AvatarResponseSchema, {
    method: 'POST',
    body: form,
  });
}

// ─── Web-client auth & booking (GH #499 spec §4.2/§4.3/§5) ────────────────
// The client branch rides the same transport (credentials included); its
// session cookie is memo_client_session. /auth/* 401s never fire the staff
// unauthorized handler (client.ts), so a wrong OTP code surfaces as a plain
// thrown ApiError(401) for the login form to render.

// 202 ALWAYS for any valid phone (staff numbers are indistinguishable — no
// enumeration oracle, spec §4.2); 503 NOTIFICATION_TRANSPORT_UNAVAILABLE when no
// transport is configured (fail-closed).
export async function requestOtpCode(phone: string): Promise<OtpRequestResponse> {
  return api('/api/v1/auth/otp/request', OtpRequestResponseSchema, {
    method: 'POST',
    body: JSON.stringify({ phone }),
  });
}

// 200 {phone, name} + the memo_client_session cookie on success; any refusal
// is the unified 401 (and rides the IP counter server-side).
export async function verifyOtpCode(phone: string, code: string): Promise<MyClient> {
  return api('/api/v1/auth/otp/verify', MyClientSchema, {
    method: 'POST',
    body: JSON.stringify({ phone, code }),
  });
}

// ─── Client auth method registry & callcheck (GH #593 spec §Эндпоинты) ─────
// The client-auth method registry — the single source the frontend picker
// builds from: an unavailable method is honestly absent there, never offered
// with endpoints that would 503.

// GET /auth/methods — [{id: "sms_otp" | "call", available: bool}].
export async function getAuthMethods(): Promise<AuthMethodList> {
  return api('/api/v1/auth/methods', AuthMethodListSchema);
}

// POST /auth/call/initiate — 202 {handle, call: {phone, pretty, expires_at}}
// on a real check; the silent staff-skip 202 is the EMPTY object (the
// initiate itself never fails soft: 422 PHONE_INVALID before gates, 429
// gates, 503 fail-closed transport).
export async function initiateCallAuth(phone: string): Promise<AuthCallInitiateResponse> {
  return api('/api/v1/auth/call/initiate', AuthCallInitiateResponseSchema, {
    method: 'POST',
    body: JSON.stringify({ phone }),
  });
}

// POST /auth/call/status — poll by the one-time handle → waiting/confirmed/
// expired; `confirmed` carries the memo_client_session cookie on the same
// response; an invalid/consumed handle throws ApiError(404).
export async function callAuthStatus(handle: string): Promise<AuthCallStatusResponse> {
  return api('/api/v1/auth/call/status', AuthCallStatusResponseSchema, {
    method: 'POST',
    body: JSON.stringify({ handle }),
  });
}

// The client cabinet's «who am I» (spec §4.3) — same shape as the verify
// response.
export async function getMyClient(): Promise<MyClient> {
  return api('/api/v1/my/client', MyClientSchema);
}

// PUT /my/client (#759) — save the self-reported name into the OWN client
// card (the owner comes from the client session, the body carries the name
// only): 200 MyClient (the response name passes the server's stub→null
// read rule), 422 validation, 429 rate limit (10 successes / 15 min),
// 401 without a client session. The overwrite is unconditional.
export async function updateMyClient(data: MyClientNameUpdate): Promise<MyClient> {
  return api('/api/v1/my/client', MyClientSchema, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
}

// Client booking (spec §5; #584 §4.2 moved the branch under /my/client):
// 201 MyRecordResponse; 404 unknown activity, 409 capacity, 422
// PHONE_INVALID/TARIFF_REQUIRED/TARIFF_NOT_FOUND, 429 soft anti-spam
// (20 records / 40 visits per 15 min). Logout stays the existing
// POST /auth/logout — it revokes whichever session cookie is presented.
export async function createMyRecord(data: MyRecordCreate): Promise<MyRecordResponse> {
  return api('/api/v1/my/client/records', MyRecordResponseSchema, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

/** `POST /api/v1/my/client/individual-bookings` — a private activity + the
 * client's record in one transaction (GH #761). 201; 401 without a client
 * session; 403 CSRF; 422/409 by rule; 429 above 10 successes per 15 min. */
export async function createMyIndividualBooking(
  data: MyIndividualBookingCreate,
): Promise<MyIndividualBookingResponse> {
  return api('/api/v1/my/client/individual-bookings', MyIndividualBookingResponseSchema, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

// ─── Client cabinet read (GH #513 — the three «my» lists; #584 §4.2 moved
// them under /my/client/*) ──────────────────────────────────────────────
// Own-scoped reads behind the client session cookie (memo_client_session —
// the same transport, client.ts includes credentials). The query is the
// bare pagination brick: page/per_page + the machine ?id= narrowing
// (#232, repeated query keys, ANDs with the server-side owner filter).
// No own content filters, no sort params (sorting is fixed server-side).

export interface MyListParams {
  page?: number;
  per_page?: number;
  /** Machine narrowing by id set (#232): serializes as ?id=X&id=Y. */
  id?: string[];
}

function myListQuery(params?: MyListParams): string {
  const search = new URLSearchParams();
  if (params?.page) search.set('page', String(params.page));
  if (params?.per_page) search.set('per_page', String(params.per_page));
  params?.id?.forEach((v) => search.append('id', v));
  const qs = search.toString();
  return qs ? `?${qs}` : '';
}

// Own records with visits (fixed sort: activity start DESC, id ASC).
// 401 AUTH_UNAUTHORIZED without a client session; 422 on bad pagination.
export async function listMyRecords(params?: MyListParams): Promise<PaginatedResponse<MyRecordItem>> {
  return api(`/api/v1/my/client/records${myListQuery(params)}`, MyRecordListResponseSchema);
}

// All the client's photos regardless of publicity (fixed sort:
// created_at DESC, id ASC); tags arrive resolved to names (string[]).
export async function listMyPhotos(params?: MyListParams): Promise<PaginatedResponse<MyPhotoItem>> {
  return api(`/api/v1/my/client/photos${myListQuery(params)}`, MyPhotoListResponseSchema);
}

// Payments of the client's records (ownership is THROUGH the record;
// fixed sort: created_at DESC, id ASC); each item carries the always-
// present record context {id, activity_date, service_title}.
export async function listMyPayments(params?: MyListParams): Promise<PaginatedResponse<MyPaymentItem>> {
  return api(`/api/v1/my/client/payments${myListQuery(params)}`, MyPaymentListResponseSchema);
}

// ─── Master data contract (GH #809 — /api/v1/my/master/{activities,records}) ───
// The master view's own-schedule / own-records READ surface: admission is
// role master ONLY (an admin holding a master section gets 403 — its
// surface is the admin interface), narrowing is server-side scope. Read-
// only: no mutation methods here — the master's write rights stay on the
// old admin addresses (interface restriction only, owner decision 3).

export interface MyMasterActivityParams {
  date_from?: string; // YYYY-MM-DD
  date_to?: string; // YYYY-MM-DD
  page?: number;
  per_page?: number;
}

// The master's own activities on a date range (the schedule grid's source
// switch feeds this into the existing transform — no parallel pipeline).
export async function getMyMasterActivities(
  params: MyMasterActivityParams,
): Promise<MyMasterActivityList> {
  const search = new URLSearchParams();
  if (params.date_from) search.set('date_from', params.date_from);
  if (params.date_to) search.set('date_to', params.date_to);
  if (params.page) search.set('page', String(params.page));
  if (params.per_page) search.set('per_page', String(params.per_page));
  const qs = search.toString();
  return api(`/api/v1/my/master/activities${qs ? `?${qs}` : ''}`, MyMasterActivityListSchema);
}

export interface MyMasterRecordParams {
  /** REQUIRED — the screen pages by periods, never «all records». */
  date_from: string; // YYYY-MM-DD
  date_to: string; // YYYY-MM-DD
  /** Narrows within the scope: a foreign activity id yields an EMPTY page. */
  activity_id?: string;
  page?: number;
  per_page?: number;
}

// The master's own records on a REQUIRED date range (fixed newest-day-first
// server sort; the client phone arrives ONLY in the masked shape).
export async function getMyMasterRecords(
  params: MyMasterRecordParams,
): Promise<MyMasterRecordList> {
  const search = new URLSearchParams();
  search.set('date_from', params.date_from);
  search.set('date_to', params.date_to);
  if (params.activity_id) search.set('activity_id', params.activity_id);
  if (params.page) search.set('page', String(params.page));
  if (params.per_page) search.set('per_page', String(params.per_page));
  const qs = search.toString();
  return api(`/api/v1/my/master/records${qs ? `?${qs}` : ''}`, MyMasterRecordListSchema);
}

// One master record with the full read composition (visits + payments).
// 403 AUTH_FORBIDDEN = the record EXISTS but is another master's (the #809
// owner decision — the temporary exception to «чужое = 404»); 404 = no such
// record. The payments table is the online-only block (never cached).
export async function getMyMasterRecord(recordId: string): Promise<MyMasterRecordDetail> {
  return api(`/api/v1/my/master/records/${recordId}`, MyMasterRecordDetailSchema);
}

// ─── User Settings (#584 §4.4 — under the staff branches) ──────────────
// Own-only since GH #247 §3.8: the server derives the user from the session
// — no user_id query parameter anywhere. The staff instance mounts under
// BOTH /my/master/settings and /my/admin/settings — same account, same
// rows; the branch is the audience address. The client instance
// (/my/client/settings) is a ready backend surface WITHOUT api-client
// methods: they arrive together with a consumer (spec §4.4).

export async function getUserSettings(branch: StaffBranch): Promise<UserSettingsResponse> {
  return api(`/api/v1/my/${branch}/settings`, UserSettingsResponseSchema);
}

export async function updateUserSettings(
  branch: StaffBranch,
  data: UserSettingsUpdate,
): Promise<UserSettingsResponse> {
  return api(
    `/api/v1/my/${branch}/settings`,
    UserSettingsResponseSchema,
    {
      method: 'PUT',
      body: JSON.stringify(data),
    },
  );
}

// PATCH for partial updates — only send the changed fields.
export async function patchUserSettings(
  branch: StaffBranch,
  data: Partial<UserSettingsUpdate>,
): Promise<UserSettingsResponse> {
  return api(
    `/api/v1/my/${branch}/settings`,
    UserSettingsResponseSchema,
    {
      method: 'PATCH',
      body: JSON.stringify(data),
    },
  );
}

// ─── Users vertical (#348 spec §5 — admin-side account ops) ────────────────

// Admin-side phone edit of an account (S5): body is STRICTLY {phone}
// (backend extra="forbid"); 404 unknown account, 422 PHONE_TAKEN /
// PHONE_INVALID. Returns the account shape {id, phone, role, staff_id,
// password_is_set, is_active} — the same block the staff card carries.
export async function patchUser(id: string, data: UserPhonePatch): Promise<UserResponse> {
  return api(`/api/v1/users/${id}`, UserResponseSchema, {
    method: 'PATCH',
    body: JSON.stringify(UserPhonePatchSchema.parse(data)),
  });
}

// Issue a one-time password-setup link (S3/S7): the RAW token is returned
// EXACTLY ONCE — the frontend assembles the handover URL from the page
// origin ({origin}/password-setup#token=…) and shows it in the dialog;
// repeat viewing is impossible by construction (only the SHA-256 digest is
// stored). Errors: 404 unknown account, 422 ACCOUNT_DEACTIVATED.
export async function issuePasswordLink(id: string): Promise<PasswordLinkResponse> {
  return api(`/api/v1/users/${id}/password-link`, PasswordLinkResponseSchema, {
    method: 'POST',
  });
}

// ─── Public password setup (#348 spec §5/§6 — anonymous, token is the
// authority) ────────────────────────────────────────────────────────────────

// Probe a setup link on page open (spec §6 screen chooser): 200 {ok: true} →
// the password form; the single 422 PASSWORD_LINK_INVALID (one answer for
// unknown / expired / used / inactive) → «Ссылка недействительна или истекла».
// The token comes from the URL fragment (#token=…).
export async function validatePasswordSetup(token: string): Promise<PasswordSetupValidateResponse> {
  return api('/api/v1/auth/password-setup/validate', PasswordSetupValidateResponseSchema, {
    method: 'POST',
    body: JSON.stringify({ token }),
  });
}

// Consume the one-time link and set the account password → 204 (resolves
// undefined). A weak password answers 422 PASSWORD_POLICY (inline single
// message); any invalid-token state answers the single 422
// PASSWORD_LINK_INVALID. The 204 consumed the token — and the page already
// stripped the fragment, so a refresh never re-issues the request.
export async function passwordSetup(token: string, password: string): Promise<void> {
  await api('/api/v1/auth/password-setup', z.any(), {
    method: 'POST',
    body: JSON.stringify({ token, password }),
  });
}

// ─── Cashboxes directory & operation ledger (#850 spec «API и безопасность») ──

// GET /api/v1/cashboxes — pagination + the archive-status filter (ACTIVE
// default). Validation rides the shared CashboxListParamsSchema (backend
// defaults page=1/per_page=20/status=active; per_page > 100 → ZodError
// client-side — the 422-analog of the shared per_page ceiling), so the
// validated query always carries the effective page/per_page/status.
export async function getCashboxes(
  params?: CashboxListParams,
): Promise<PaginatedResponse<Cashbox>> {
  const validated = CashboxListParamsSchema.strict().parse(params ?? {});
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(validated)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) search.append(key, String(item));
    } else {
      search.set(key, String(value));
    }
  }
  const query = search.toString();
  return api(`/api/v1/cashboxes${query ? `?${query}` : ''}`, CashboxListResponseSchema);
}

// GET /active — the masters' dropdown source: bare id/name array, no params.
export async function getActiveCashboxes(): Promise<CashboxActiveItem[]> {
  return api('/api/v1/cashboxes/active', CashboxActiveListResponseSchema);
}

export async function createCashbox(data: CashboxCreate): Promise<Cashbox> {
  return api('/api/v1/cashboxes', CashboxSchema, {
    method: 'POST', body: JSON.stringify(CashboxCreateSchema.parse(data)),
  });
}

export async function patchCashbox(id: string, data: CashboxPatch): Promise<Cashbox> {
  return api(`/api/v1/cashboxes/${encodeURIComponent(z.string().uuid().parse(id))}`, CashboxSchema, {
    method: 'PATCH', body: JSON.stringify(CashboxPatchSchema.parse(data)),
  });
}

export async function archiveCashbox(id: string): Promise<Cashbox> {
  return api(`/api/v1/cashboxes/${encodeURIComponent(z.string().uuid().parse(id))}/archive`, CashboxSchema, {
    method: 'POST',
  });
}

export async function restoreCashbox(id: string): Promise<Cashbox> {
  return api(`/api/v1/cashboxes/${encodeURIComponent(z.string().uuid().parse(id))}/restore`, CashboxSchema, {
    method: 'POST',
  });
}

// GET /api/v1/cashboxes/{id}/operations — the ledger history in issued order
// (posted_at DESC); the PaginationParams brick only (no extra filters).
export async function getCashboxOperations(
  id: string,
  params: { page?: number; per_page?: number } = {},
): Promise<PaginatedResponse<CashboxOperation>> {
  const cashboxId = z.string().uuid().parse(id);
  const validated = z.object({
    page: z.number().int().min(1).optional(),
    per_page: z.number().int().min(1).max(100).optional(),
  }).strict().parse(params);
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(validated)) {
    if (value !== undefined) search.set(key, String(value));
  }
  const query = search.toString();
  return api(
    `/api/v1/cashboxes/${encodeURIComponent(cashboxId)}/operations${query ? `?${query}` : ''}`,
    CashboxOperationListResponseSchema,
  );
}

// POST /api/v1/cashboxes/{id}/operations — the manual ledger entry. The
// discriminated union on `kind` is validated client-side (a missing/unknown
// kind, a cross-kind stray field or a zero withdrawal → ZodError, the 422
// parity); `operation_id` is the idempotency key.
export async function createCashboxOperation(
  id: string,
  data: CashboxOperationCreate,
): Promise<CashboxOperation> {
  return api(
    `/api/v1/cashboxes/${encodeURIComponent(z.string().uuid().parse(id))}/operations`,
    CashboxOperationSchema,
    { method: 'POST', body: JSON.stringify(CashboxOperationCreateSchema.parse(data)) },
  );
}

const CertificateTermsSchema = z.object({
  nominal_rub: z.number().int().positive(),
  validity_days: z.number().int().positive().nullable(),
});

const ShopOfferSchema = z.object({
  id: z.string().uuid(),
  kind: z.literal('certificate'),
  currency: z.literal('RUB'),
  price_rub: z.number().int().positive(),
  price_kopecks: z.number().int().positive().optional(),
  details: CertificateTermsSchema,
});

const ShopOrderSchema = z.object({
  id: z.string().uuid(),
  currency: z.literal('RUB'),
  total_rub: z.number().positive(),
  total_kopecks: z.number().int().positive().optional(),
  payment_configured: z.boolean().optional(),
  created_at: z.string(),
  status: z.enum(['pending_payment', 'paid']),
  items: z.array(z.object({
    id: z.string().uuid(),
    offer_id: z.string().uuid(),
    kind: z.literal('certificate'),
    price_rub: z.number().positive(),
    price_kopecks: z.number().int().nonnegative().optional(),
    details: CertificateTermsSchema.extend({
      validity_days: z.number().int().positive(),
      inscription: z.string(),
    }),
  })),
});

export type ShopOffer = z.infer<typeof ShopOfferSchema>;
export type ShopOrder = z.infer<typeof ShopOrderSchema>;

export interface ShopCheckout {
  request_id: string;
  items: Array<{
    offer_id: string;
    kind: ShopOffer['kind'];
    expected_price_rub: number;
    details: {
      expected_nominal_rub: number;
      expected_validity_days: number | null;
      inscription: string;
    };
  }>;
}

export function getShopOffers() {
  return api('/api/v1/public/shop/offers', z.array(ShopOfferSchema), { cache: 'no-store' });
}

export function createShopOrder(checkout: ShopCheckout) {
  return api('/api/v1/public/shop/orders', ShopOrderSchema, {
    method: 'POST',
    cache: 'no-store',
    body: JSON.stringify(checkout),
  });
}

const ShopPaymentSchema = z.object({
  order_id: z.string().uuid(),
  status: z.enum(['available', 'disabled', 'checking', 'pending', 'failed', 'needs_review', 'paid']),
  payment_url: z.string().url().optional(),
  receipt_contact_required: z.boolean().optional(),
});

export type ShopPayment = z.infer<typeof ShopPaymentSchema>;

export function getShopPayment(orderId: string, key: string) {
  return api(`/api/v1/public/shop/orders/${encodeURIComponent(orderId)}/payment-status`, ShopPaymentSchema, {
    method: 'POST',
    cache: 'no-store',
    body: JSON.stringify({ key }),
  });
}

export function startShopPayment(orderId: string, key: string, receiptContact?: string) {
  return api(`/api/v1/public/shop/orders/${encodeURIComponent(orderId)}/pay`, ShopPaymentSchema, {
    method: 'POST',
    cache: 'no-store',
    body: JSON.stringify({ key, receipt_contact: receiptContact }),
  });
}
