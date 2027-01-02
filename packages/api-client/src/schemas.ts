import { z } from 'zod';

// ─── Contract enums (#480 — named enum dictionaries) ────────────────────────
// Single reuse layer for the contract's six enums: request schemas below
// reference the named dictionaries instead of inline literals, and UIs derive
// value lists from `XSchema.options` (zod ^3.23 tuple in DECLARATION order —
// the client-side order, not the enums.py order). Parity with the backend
// (`backend/src/models/enums.py`, `backend/src/domain/visit_status.py`) is by
// value SET, not order. There is deliberately NO RecordStatus dictionary:
// record status carries VisitStatus values — it is derived from visits
// server-side (docs/domain-rules/records.md, "Single enum: VisitStatus").

export const VisitStatusSchema = z.enum(['waiting', 'visited', 'missed', 'cancelled']);
export type VisitStatus = z.infer<typeof VisitStatusSchema>;

// GH #761: where a record came from — creation-only provenance. A response
// field only; absent from every create/update schema.
export const RecordSourceSchema = z.enum(['staff', 'site']);
export type RecordSource = z.infer<typeof RecordSourceSchema>;

export const PaymentMethodSchema = z.enum(['cash', 'card', 'transfer']);
export type PaymentMethod = z.infer<typeof PaymentMethodSchema>;

// Declaration order is the client's UI-list order (telegram, whatsapp, max) —
// deliberately NOT the enums.py order (TELEGRAM, MAX, WHATSAPP), #480 §3.1.
export const ChannelSchema = z.enum(['telegram', 'whatsapp', 'max']);
export type Channel = z.infer<typeof ChannelSchema>;

// #611: `UserRole` is the STAFF-permission role of `users.role` — admin|master
// only, the `client` member is deleted (a client-only persona is a user with
// role NULL, identified by its session audience, never by `User.role`).
export const UserRoleSchema = z.enum(['admin', 'master']); // mirrors backend UserRole order
export type UserRole = z.infer<typeof UserRoleSchema>;

// #611 split: the frozen `/my` whoami (#584) still emits the literal 'client'
// as an AUDIENCE MARKER for a client session (backend
// src/auth/permissions.py) — a different axis than `User.role`, so it gets
// its own dictionary; never reuse UserRoleSchema for the whoami role list.
export const MyRoleSchema = z.enum(['admin', 'master', 'client']);
export type MyRole = z.infer<typeof MyRoleSchema>;

export const TariffAudienceSchema = z.enum(['kid', 'adult', 'all']);
export type TariffAudience = z.infer<typeof TariffAudienceSchema>;

// #676: tariff FORMAT marker (group = joins the public price range / group
// booking counters, individual = booked privately). Russian display labels
// live in the UI layer — contracts carry canonical values only.
export const TariffTypeSchema = z.enum(['group', 'individual']);
export type TariffType = z.infer<typeof TariffTypeSchema>;

// Soft-delete list filter (?status=active|archived|all) — a query enum of the
// dictionary list endpoints, not a row state.
export const ArchiveStatusSchema = z.enum(['active', 'archived', 'all']);
export type ArchiveStatus = z.infer<typeof ArchiveStatusSchema>;

// ─── Staff (GH #266 — composite staff card, full directory CRUD) ───────────
// The /api/v1/staff card carries an optional master section (the 1:0..1
// masters extension, D5), a list of position ids (M2M staff_positions), and —
// create only — an account-creation flag (D6). `archived` = the PERSON flag
// (staff.is_active inverted, #207); `master.archived` = the schedule flag
// (masters.is_active inverted) — three independent flags, D3.

export const StaffMasterSectionSchema = z.object({
  // GH #599: `specialty` stays the DISPLAY string (linked dictionary titles
  // joined «, » alphabetically); `specialty_ids` rides along in the SAME
  // title order — the id set for master-section writes.
  specialty: z.string(),
  specialty_ids: z.array(z.string()),
  color: z.string(),
  archived: z.boolean(), // schedule-archive flag (masters.is_active inverted, D3)
  created_at: z.string(),
  updated_at: z.string(),
});
export type StaffMasterSection = z.infer<typeof StaffMasterSectionSchema>;

// The card's account block (#348 spec §5): {id, phone, role,
// password_is_set, is_active, link_expires_at}. null = no account;
// is_active=false = archived account (the block stays, read-only).
// link_expires_at = the LIVE setup link's expiry or null (used/expired/
// none) — the raw token is never here (it surfaces exactly once, in the
// issue response). `id` is the account's users.id — the addressable key
// for PATCH /users/:id and POST /users/:id/password-link (staff.id and
// users.id are different UUIDs; the block is the only frontend source).
export const StaffAccountSchema = z.object({
  id: z.string(),
  phone: z.string(),
  // #611: a card-linked client-only user has role NULL (users.role mirrors
  // AS-IS); non-null values stay strict (#480 §3.3).
  role: UserRoleSchema.nullable(),
  password_is_set: z.boolean(),
  is_active: z.boolean(),
  link_expires_at: z.string().nullable(),
});
export type StaffAccount = z.infer<typeof StaffAccountSchema>;

export const StaffAccountCandidateSchema = z.object({
  id: z.string(),
  phone: z.string(),
  role: UserRoleSchema.nullable(),
  is_active: z.boolean(),
  password_is_set: z.boolean(),
  staff_id: z.string().nullable(),
  staff_name: z.string().nullable(),
  client_name: z.string().nullable(),
});
export type StaffAccountCandidate = z.infer<typeof StaffAccountCandidateSchema>;
export const StaffAccountPreviewSchema = z.object({
  suggested_role: UserRoleSchema,
  candidate: StaffAccountCandidateSchema.nullable(),
});
export type StaffAccountPreview = z.infer<typeof StaffAccountPreviewSchema>;
export const StaffAccountAttachSchema = z.object({
  phone: z.string().min(1).max(20),
  role: UserRoleSchema,
  expected_user_id: z.string().nullable(),
  expected_role: UserRoleSchema.nullable(),
});
export type StaffAccountAttach = z.infer<typeof StaffAccountAttachSchema>;

export const StaffResponseSchema = z.object({
  id: z.string(),
  first_name: z.string(),
  last_name: z.string(),
  avatar_url: z.string().nullable(),
  sort_order: z.number(),
  master: StaffMasterSectionSchema.nullable(),
  position_ids: z.array(z.string()),
  // T8 Gap B (D6): a linked users row exists — ANY is_active. Drives the
  // visibility of the «Архивировать учётку» dismissal checkbox.
  has_user: z.boolean(),
  // #348: the linked account projection (null = no account on the card).
  account: StaffAccountSchema.nullable(),
  archived: z.boolean(), // person archive (staff.is_active inverted, #207)
  created_at: z.string(), // ISO datetime string
  updated_at: z.string(), // ISO datetime string
});
export type StaffResponse = z.infer<typeof StaffResponseSchema>;

// Master-section payload (D5): presence semantics validated at the SERVICE
// level (SPECIALTY_REQUIRED/COLOR_REQUIRED error codes) — the schema accepts
// an empty id list / empty strings rather than a generic 422, mirroring
// backend MasterSection. GH #599: `specialty_ids` is the hard-replace
// direction set (M2M staff_specialties) — duplicates dedupe server-side,
// >50 distinct ids → 422, unknown id → 422; a live section with an empty
// set raises SPECIALTY_REQUIRED there, not here.
// `archived` (T8 Gap A): optional — undefined = don't touch the schedule
// flag; true = archive the section (row kept, D7); false = restore acting.
export const MasterSectionInputSchema = z
  .object({
    specialty_ids: z.array(z.string()),
    color: z.string(),
    archived: z.boolean().optional(),
  })
  .strict();
export type MasterSectionInput = z.infer<typeof MasterSectionInputSchema>;

// Account-creation checkbox (D6): a section object or literal false —
// never bare true. PASSWORDLESS since #348 (spec §5/§6): the admin only
// enters the phone; the owner sets the password via the one-time setup
// link the admin hands over. `.strict()` parity with the backend
// CreateUserSection (extra="forbid") — a stray password key fails here,
// loudly, instead of 422-ing at the server.
export const CreateUserSectionSchema = z
  .object({
    phone: z.string().min(1).max(20),
    // GH #263 D10: manual role override — a sent value beats the position
    // template; omitted → the backend template decides (admin > master).
    role: UserRoleSchema.nullable().optional(),
  })
  .strict();
export type CreateUserSection = z.infer<typeof CreateUserSectionSchema>;

// Shared card shape: Create and Update differ by the create-only account
// flag (D6) AND the update-only top-level role override (D10) — backend
// StaffCreate has NO top-level role (extra="forbid"); on create the role
// rides ONLY inside CreateUserSection. `.strict()` on the base is inherited
// by extend() (zod keeps unknownKeys).
const StaffCardSchema = z
  .object({
    first_name: z.string().min(1).max(100),
    last_name: z.string().min(1).max(100),
    avatar_url: z.string().nullable().optional().default(null),
    sort_order: z.number().optional().default(0),
    master: MasterSectionInputSchema.nullable().optional().default(null),
    position_ids: z.array(z.string()).optional().default([]),
  })
  .strict();

export const StaffCreateSchema = StaffCardSchema.extend({
  create_user: z.union([CreateUserSectionSchema, z.literal(false)]).optional().default(false),
});
export type StaffCreate = z.input<typeof StaffCreateSchema>;

// is_active is NOT accepted (#207): archive/restore is via POST endpoints.
// .strict() mirrors backend extra="forbid" — a stray is_active is rejected (422).
// create_user is CREATE-ONLY (an account is created exactly once).
// GH #263 D10: the top-level manual role override for the linked account is
// UPDATE-only — a sent value beats the position template; omitted → the
// template decides (anchors admin > master, fixed position ids, D4 #266).
export const StaffUpdateSchema = StaffCardSchema.extend({
  role: UserRoleSchema.nullable().optional(),
});
export type StaffUpdate = z.input<typeof StaffUpdateSchema>;

// PATCH three-state master: absent = keep, null = remove, payload = upsert.
export const StaffPatchSchema = StaffUpdateSchema.partial();
export type StaffPatch = z.input<typeof StaffPatchSchema>;

// Body of POST /staff/{id}/archive — D6 dismissal checkboxes (both default true).
export const StaffArchiveRequestSchema = z
  .object({
    archive_master: z.boolean().default(true),
    archive_user: z.boolean().default(true),
  })
  .strict();
export type StaffArchiveRequest = z.infer<typeof StaffArchiveRequestSchema>;

// ─── MasterViewResponse (GH #266 D8 — read-only /masters view) ──────────────
// /api/v1/masters is a VIEW over staff ⨝ masters serving ACTING masters only
// (masters.is_active = true): schedule filters + the client site #48. The
// write-side fields are gone — `id` = staff_id; no `position` (positions live
// on the staff card). `archived` (GH #267) mirrors masters.is_active: the
// paginated list stays acting-only (always false), while bare /all with
// status=all|archived can return archived rows.

export const MasterViewResponseSchema = z.object({
  id: z.string(), // = staff_id (master extension PK)
  first_name: z.string(),
  last_name: z.string(),
  specialty: z.string(),
  color: z.string(),
  avatar_url: z.string().nullable(),
  sort_order: z.number(),
  archived: z.boolean(), // = not masters.is_active (GH #267)
  created_at: z.string(), // ISO datetime string
  updated_at: z.string(), // ISO datetime string
});
export type MasterViewResponse = z.infer<typeof MasterViewResponseSchema>;

/** #606: public masters dictionary item — minimal audience schema (ADR-015,
 * naming per LocationPublicResponseSchema): exactly the 5 showcase fields
 * (name, specialty, photo); archived rows are excluded server-side,
 * staff-only fields (color, sort_order, archived, timestamps) never leave
 * through this schema. */
export const MasterPublicResponseSchema = z.object({
  id: z.string(),
  first_name: z.string(),
  last_name: z.string(),
  specialty: z.string(),
  avatar_url: z.string().nullable(),
});
export type MasterPublicResponse = z.infer<typeof MasterPublicResponseSchema>;

// ─── PositionResponse (GH #266 D4 — positions dictionary) ───────────────────
// Built-ins carry fixed string ids (master/admin, is_system=true — title
// editable, deletion forbidden server-side); user-defined get uuid ids.
// Not archive-aware — no archived field.

export const PositionResponseSchema = z.object({
  id: z.string(),
  title: z.string(),
  is_system: z.boolean(),
  created_at: z.string(), // ISO datetime string
  updated_at: z.string(), // ISO datetime string
});
export type PositionResponse = z.infer<typeof PositionResponseSchema>;

export const PositionCreateSchema = z
  .object({
    title: z.string().min(1).max(100),
  })
  .strict();
export type PositionCreate = z.input<typeof PositionCreateSchema>;

// is_system is NOT accepted: the built-in flag is owned by the dictionary.
export const PositionUpdateSchema = PositionCreateSchema;
export type PositionUpdate = z.input<typeof PositionUpdateSchema>;

export const PositionPatchSchema = PositionCreateSchema.partial();
export type PositionPatch = z.input<typeof PositionPatchSchema>;

// ─── SpecialtyResponse (GH #599 — studio direction dictionary) ──────────────
// Mirror of the positions dictionary minus the system-row machinery: every
// row is user-defined (uuid id, no is_system), no PUT (rename is PATCH).
// The title is normalized server-side (trim, whitespace collapse, NFC);
// uniqueness is case-insensitive (409 SPECIALTY_TITLE_TAKEN on collision).

export const SpecialtyResponseSchema = z.object({
  id: z.string(),
  title: z.string(),
  created_at: z.string(), // ISO datetime string
  updated_at: z.string(), // ISO datetime string
});
export type SpecialtyResponse = z.infer<typeof SpecialtyResponseSchema>;

export const SpecialtyCreateSchema = z
  .object({
    title: z.string().min(1).max(100),
  })
  .strict();
export type SpecialtyCreate = z.input<typeof SpecialtyCreateSchema>;

// PATCH is the only rename surface (no PUT endpoint); backend SpecialtyPatch.
export const SpecialtyPatchSchema = SpecialtyCreateSchema.partial();
export type SpecialtyPatch = z.input<typeof SpecialtyPatchSchema>;

// ─── LocationResponse ──────────────────────────────────────────────────────

const PrintTemplateLayoutSchema = z.object({
  day_x: z.number(), time_x: z.number(), title_x: z.number(),
  start_y: z.number(), right: z.number(), bottom: z.number().nullish(), font_size: z.number(), line_height: z.number(),
});
export const PrintTemplateSelectionSchema = z.object({ image_id: z.string(), layout: PrintTemplateLayoutSchema });
export type PrintTemplateSelection = z.input<typeof PrintTemplateSelectionSchema>;

export const LocationResponseSchema = z.object({
  print_hotel_logo_key: z.string().nullish(),
  print_studio_logo_key: z.string().nullish(),
  print_template_image_id: z.string().nullish(),
  print_template_layout: PrintTemplateLayoutSchema.nullish(),
  id: z.string(),
  title: z.string(),
  kind: z.enum(['studio', 'art_point']).optional(),
  short_title: z.string().nullable().optional(),
  address: z.string().nullable(),
  description: z.string().nullable(),
  // GH #854: payment-terms text for notification templates; never shown
  // on the public site (admin-only field, mirrors backend LocationBase).
  payment: z.string().nullable(),
  payment_redirect_url: z.string().nullish(),
  quick_record_cashbox_ids: z.array(z.string()).optional(),
  capacity: z.number(),
  yandex_map_url: z.string().nullable(),
  review_url: z.string().nullable(),
  record_info: z.string().nullable(),
  image_url: z.string().nullable(),
  location_hint: z.string().nullable().optional(),
  sort_order: z.number().optional(),
  // GH #601: web-visibility flag — true = shown on the client site, false =
  // hidden from the site only (fully working in admin). NOT NULL column,
  // always serialized. Distinct from `archived`.
  is_public: z.boolean(),
  archived: z.boolean(), // inverted: archived = true means the location is in the archive (#207)
  created_at: z.string(), // ISO datetime string
  updated_at: z.string(), // ISO datetime string
});

export type LocationResponse = z.infer<typeof LocationResponseSchema>;

/** #601: public location dictionary item — minimal audience schema
 * (ADR-015, naming per PhotoPublicResponseSchema): exactly the 5 fields
 * the web consumes; archived and is_public=false rows are excluded
 * server-side, `is_public` itself never leaves through this schema.
 * #708: `short_title` is the `?locations=` link key (null — no key). */
export const LocationPublicResponseSchema = z.object({
  id: z.string(),
  title: z.string(),
  kind: z.enum(['studio', 'art_point']).optional(),
  short_title: z.string().nullable(),
  address: z.string().nullable(),
  location_hint: z.string().nullable(),
});
export type LocationPublicResponse = z.infer<typeof LocationPublicResponseSchema>;

// ─── PhotoResponse ──────────────────────────────────────────────────────────

export const PhotoResponseSchema = z.object({
  id: z.string(),
  filename: z.string(),
  image_id: z.string().nullish(),
  preview_url: z.string().nullish(),
  large_url: z.string().nullish(),
  client_id: z.string().nullable(), // GH #211: replaces visitor_id
  service_id: z.string().nullable(),
  activity_id: z.string().nullable(),
  location_id: z.string().nullable(),
  is_public: z.boolean(),
  tags: z.array(z.object({ id: z.string(), title: z.string() })).default([]),
  client_name: z.string().nullable(), // denormalized for list display
  created_at: z.string(),
  updated_at: z.string(),
});

export type PhotoResponse = z.infer<typeof PhotoResponseSchema>;

/** #493: public gallery photo — minimal audience schema (ADR-015);
 * tags are plain title strings (server resolves), never tag objects. */
export const PhotoPublicResponseSchema = z.object({
  id: z.string(),
  filename: z.string(),
  preview_url: z.string().nullish(),
  large_url: z.string().nullish(),
  tags: z.array(z.string()).default([]),
});
export type PhotoPublicResponse = z.infer<typeof PhotoPublicResponseSchema>;

// ─── PhotoCreate (request body) ──────────────────────────────────────────
// GH #211: 4-owner model — at most ONE of client_id/service_id/activity_id/
// location_id may be non-null (server 422s on ≥2; visitor_id is gone).
export const PhotoCreateSchema = z.object({
  filename: z.string().min(1).optional(),
  image_id: z.string().min(1).optional(),
  client_id: z.string().nullable().optional(),
  service_id: z.string().nullable().optional(),
  activity_id: z.string().nullable().optional(),
  location_id: z.string().nullable().optional(),
  is_public: z.boolean().default(false),
  tag_ids: z.array(z.string()).default([]),
});
export type PhotoCreate = z.infer<typeof PhotoCreateSchema>;

export const PhotoUpdateSchema = PhotoCreateSchema.partial();
export type PhotoUpdate = z.infer<typeof PhotoUpdateSchema>;

export const MediaLibraryFolderSchema = z.object({
  id: z.string(),
  name: z.string(),
});

export const MediaLibraryFileSchema = MediaLibraryFolderSchema.extend({
  preview_url: z.string().nullable(),
});

export const MediaLibraryPageSchema = z.object({
  folder_id: z.string(),
  breadcrumbs: z.array(MediaLibraryFolderSchema),
  folders: z.array(MediaLibraryFolderSchema),
  files: z.array(MediaLibraryFileSchema),
  has_more: z.boolean(),
  writable: z.boolean().optional(),
  can_create_folder: z.boolean().optional(),
});

export type MediaLibraryFile = z.infer<typeof MediaLibraryFileSchema>;
export type MediaLibraryPage = z.infer<typeof MediaLibraryPageSchema>;

// ─── TariffResponse (nested in ServiceResponse) ────────────────────────────

// GH #284: canonical audience marker on tariffs. Russian display labels live in
// the UI layer — contracts carry canonical values only.
export const TariffResponseSchema = z.object({
  id: z.string(),
  service_id: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  price: z.number(),
  // Backend always serializes audience (Task 1) — required, so a degraded
  // response fails loudly instead of silently resetting marks to «all».
  audience: TariffAudienceSchema,
  // Backend always serializes tariff_type (#676) — required, so a degraded
  // response fails loudly instead of silently booking individual tariffs
  // into group contexts (price range, group seat counters).
  tariff_type: TariffTypeSchema,
  show_in_web: z.boolean().optional(),
});

export type TariffResponse = z.infer<typeof TariffResponseSchema>;

// ─── TagResponse (nested in ServiceResponse) ───────────────────────────────

export const TagResponseSchema = z.object({
  id: z.string(),
  title: z.string(),
});

export type TagResponse = z.infer<typeof TagResponseSchema>;

// ─── TagCreate (request body) ───────────────────────────────────────────

export const TagCreateSchema = z.object({
  title: z.string().min(1).max(100),
});
export type TagCreate = z.infer<typeof TagCreateSchema>;

export const TagUpdateSchema = TagCreateSchema.partial();
export type TagUpdate = z.infer<typeof TagUpdateSchema>;

// ─── ServiceMaterial link payloads (GH #223) ────────────────────────────────
// Read shape (nested on ServiceResponse): the material's `description` travels
// with the link so clients render the `note ?? description` fallback without
// extra fetches (spec §4/§5). Write shape (Create/Update): { material_id, note? }
// mirrors backend `ServiceMaterialLinkIn`.

/** Nested material on ServiceResponse (read shape). */
export const ServiceMaterialItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  note: z.string().nullable(),
});
export type ServiceMaterialItem = z.infer<typeof ServiceMaterialItemSchema>;

/** Material link sent on service create/update (write shape, spec §4). */
export const ServiceMaterialLinkSchema = z.object({
  material_id: z.string(),
  note: z.string().nullable().optional(),
});
export type ServiceMaterialLink = z.infer<typeof ServiceMaterialLinkSchema>;

// ─── ServiceResponse ───────────────────────────────────────────────────────

export const ServiceResponseSchema = z.object({
  id: z.string(),
  title: z.string(),
  use_online_title: z.boolean().optional(),
  online_title: z.string().nullable().optional(),
  print_age_label: z.string().nullish(),
  description: z.string(),
  image_url: z.string(),
  // GH #599: the direction reference (required UUID) + the read-only display
  // string from the link — both travel on the response.
  specialty_id: z.string(),
  specialty: z.string(),
  min_age: z.number(),
  max_age: z.number().nullable(),
  duration: z.number(),
  record_info: z.string(),
  tariffs: z.array(TariffResponseSchema),
  tags: z.array(TagResponseSchema),
  materials: z.array(ServiceMaterialItemSchema).default([]),
  // GH #606: web-visibility flag — true = shown on the client site, false =
  // hidden from the site only (fully working in admin). NOT NULL column,
  // always serialized. Distinct from `archived`.
  is_public: z.boolean(),
  archived: z.boolean(), // inverted: archived = true means the service is in the archive (#207)
  created_at: z.string(), // ISO datetime string
  updated_at: z.string(), // ISO datetime string
});

export type ServiceResponse = z.infer<typeof ServiceResponseSchema>;

/** #606: nested tariff of ServicePublicResponse — the showcase quartet (the
 * price range / the tariff choice at booking). `tariff_type` is showcase
 * -needed (#676: web splits group tariffs into the price range and the group
 * booking counters). `description` travels since 07.12.2026 (owner decision):
 * the booking form shows it under the tariff title. `audience`/`service_id`
 * remain staff-only — they never leave through the anonymous dictionary. */
export const ServicePublicTariffSchema = z.object({
  id: z.string(),
  title: z.string(),
  // Optional, not loud-required: description is display-only (booking form
  // line under the title) — an absent one degrades to no line, never to a
  // wrong price; tariff_type below stays the loud contract.
  description: z.string().nullable().optional(),
  price: z.number(),
  // Backend always serializes tariff_type (#676) — required, so a degraded
  // response fails loudly instead of silently mixing individual tariffs into
  // group contexts (loud-failure canon #284).
  tariff_type: TariffTypeSchema,
});
export type ServicePublicTariff = z.infer<typeof ServicePublicTariffSchema>;

/** #606: nested material of ServicePublicResponse — the «what to bring»
 * list; the link `note` travels with the material's `description` (the
 * `note ?? description` fallback, #223); the staff-contract `id` is
 * dropped — the web never keys materials. */
export const ServicePublicMaterialSchema = z.object({
  title: z.string(),
  description: z.string(),
  note: z.string().nullable(),
});
export type ServicePublicMaterial = z.infer<typeof ServicePublicMaterialSchema>;

/** #606: public services dictionary item — minimal audience schema (ADR-015):
 * exactly the 10 showcase fields — the web-form fields (title, description,
 * image_url, specialty, ages) plus the nested transport (tariffs, materials,
 * tags). `max_age` is the only nullable scalar (null = no upper age limit);
 * tags are plain title strings (the PhotoPublicResponse #493 precedent).
 * Staff-only fields (duration, record_info, archived, is_public, timestamps)
 * never leave through this schema; archived and hidden rows are excluded
 * server-side. */
export const ServicePublicResponseSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  image_url: z.string(),
  specialty: z.string(),
  min_age: z.number(),
  max_age: z.number().nullable(),
  tariffs: z.array(ServicePublicTariffSchema).default([]),
  group_booking_unavailable: z.boolean().optional(),
  materials: z.array(ServicePublicMaterialSchema).default([]),
  tags: z.array(z.string()).default([]),
});
export type ServicePublicResponse = z.infer<typeof ServicePublicResponseSchema>;

// ─── ActivityCreate (request body — no id, created_at, updated_at, occupied) ─
// Fields with backend defaults use .optional() — the backend handles default logic.

export const ActivityCreateSchema = z.object({
  master_id: z.string(),
  service_id: z.string(),
  location_id: z.string(),
  start: z.string(), // floating local time (RFC 5545), NOT an instant — no zone suffix
  duration: z.number(),
  // GH #551: write bounds 0–99 (0 = «запись закрыта»); server 422 parity.
  // ActivityPatchSchema inherits via .partial(); response schemas stay unbounded (legacy rows).
  capacity: z.number().min(0).max(99),
  is_private: z.boolean().optional(),
  comment: z.string().nullable().optional(),
  record_info: z.string().nullable().optional(),
});

export type ActivityCreate = z.infer<typeof ActivityCreateSchema>;

// ─── ActivityPatch (GH #142) ────────────────────────────────────────────────
// occupied is a documented wire anomaly: server-computed on read, backend
// Pydantic silently ignores it on PATCH; the frontend sends it for optimistic
// parity. Derived from the create schema so drift is a compile error.
export const ActivityPatchSchema = ActivityCreateSchema.partial().extend({
  occupied: z.number().optional(),
});
export type ActivityPatch = z.infer<typeof ActivityPatchSchema>;

// ─── ActivityResponse ──────────────────────────────────────────────────────
// Defined independently (not via extend) to keep output types clean.

export const ActivityResponseSchema = z.object({
  id: z.string(),
  master_id: z.string(),
  service_id: z.string(),
  location_id: z.string(),
  start: z.string(), // floating local time (RFC 5545), NOT an instant — no zone suffix
  duration: z.number(),
  capacity: z.number(),
  is_private: z.boolean(),
  comment: z.string().nullable(),
  record_info: z.string().nullable(),
  created_at: z.string(), // ISO datetime string
  updated_at: z.string(), // ISO datetime string
  occupied: z.number(),
  /** Denormalized service title for list displays (GH #212); null when the service is archived/deleted. */
  service_title: z.string().nullable().optional(),
});

export type ActivityResponse = z.infer<typeof ActivityResponseSchema>;

/** #600: public schedule activity — minimal audience schema (ADR-015),
 * only what the anonymous web schedule consumes: 8 fields, no is_private /
 * comment / record_info, no timestamps, no denormalized titles.
 * `occupied` rides the same SUM(seats) computation as the staff list;
 * private activities never leave through this schema (forced server-side). */
export const ActivityPublicResponseSchema = z.object({
  id: z.string(),
  service_id: z.string(),
  master_id: z.string(),
  location_id: z.string(),
  start: z.string(), // floating local time (RFC 5545), NOT an instant — no zone suffix
  duration: z.number(), // minutes
  capacity: z.number(),
  occupied: z.number(), // computed: SUM(seats) of active records
});
export type ActivityPublicResponse = z.infer<typeof ActivityPublicResponseSchema>;

// ─── CopyWeekResult (#242: POST /api/v1/activities/copy-week response) ──────
// Merge breakdown — each counter asserted independently by backend tests.

export const CopyWeekResultSchema = z.object({
  copied: z.number(),
  skipped_duplicates: z.number(),
  skipped_filtered: z.number(),
  skipped_no_master: z.number(),
});

export type CopyWeekResult = z.infer<typeof CopyWeekResultSchema>;

// ─── VisitorResponse ─────────────────────────────────────────────────────

export const VisitorResponseSchema = z.object({
  id: z.string(),
  client_id: z.string(),
  name: z.string(),
  age: z.number().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

export type VisitorResponse = z.infer<typeof VisitorResponseSchema>;

// ─── VisitResponse ─────────────────────────────────────────────────────────

export const VisitResponseSchema = z.object({
  id: z.string(),
  record_id: z.string(),
  visitor_id: z.string().nullable().optional(),
  tariff_id: z.string().nullable().optional(),
  price: z.number(),
  custom_price: z.number().nullable(),
  status: VisitStatusSchema, // strict (#480 §3.3)
  created_at: z.string(),
  updated_at: z.string(),
});

export type VisitResponse = z.infer<typeof VisitResponseSchema>;

// ─── VisitCreate (request body) ──────────────────────────────────────────

export const VisitCreateSchema = z.object({
  record_id: z.string(),
  visitor_id: z.string().nullable().optional(),
  tariff_id: z.string().nullable().optional(),
  price: z.number().int().min(0),
  custom_price: z.number().nullable().optional(),
  status: VisitStatusSchema.optional(),
});

export type VisitCreate = z.infer<typeof VisitCreateSchema>;

// ─── VisitPatch (request body) ───────────────────────────────────────────

export const VisitPatchSchema = z.object({
  reset_price_to_tariff: z.boolean().optional(),
  visitor_id: z.string().nullable().optional(),
  tariff_id: z.string().nullable().optional(),
  price: z.number().int().min(0).optional(),
  custom_price: z.number().nullable().optional(),
  status: VisitStatusSchema.optional(),
});

export type VisitPatch = z.infer<typeof VisitPatchSchema>;

// ─── RecordResponse ────────────────────────────────────────────────────────

export const RecordResponseSchema = z.object({
  id: z.string(),
  activity_id: z.string(),
  client_id: z.string().nullable(),
  // strict (#480 §3.3): record status is DERIVED from visits server-side and
  // carries VisitStatus values (domain rule "Single enum: VisitStatus").
  status: VisitStatusSchema,
  seats: z.number(),
  comment: z.string().nullable(),
  custom_price: z.number().nullable(),
  // GH #761: creation-only provenance — "site" for the client routes.
  source: RecordSourceSchema,
  created_at: z.string(),
  updated_at: z.string(),
  visits: z.array(VisitResponseSchema),
});

export type RecordResponse = z.infer<typeof RecordResponseSchema>;

// ─── RecordViewResponse (GH #213: composite read endpoint /records/view) ───
// Inherits all RecordResponse fields + denormalized display fields from the
// backend joins (§4 of the records-view design spec). Display fields are
// nullable except is_private (INNER-joined Activity) and paid (COALESCE sum,
// 0 when no payments). activity_start is byte-compatible with
// ActivityResponseSchema.start.

export const RecordViewResponseSchema = RecordResponseSchema.extend({
  client_name: z.string().nullable(),
  activity_start: z.string().nullable(),
  service_title: z.string().nullable(),
  master_name: z.string().nullable(),
  location_name: z.string().nullable(),
  master_color: z.string().nullable(),
  is_private: z.boolean(),
  paid: z.number().int(),
});
export type RecordView = z.infer<typeof RecordViewResponseSchema>;

// ─── #809: master-narrow read schemas (/api/v1/my/master data contract) ────
// A different contract is a different endpoint — deliberately NOT the admin
// ActivityResponse/RecordResponse surfaces. The activity = what the schedule
// card and the read-only modal render; the record summary = what the records
// card renders, with the client phone ONLY in the masked shape (the master
// serialization's new field — masked server-side). activity_start is
// byte-compatible with ActivityResponseSchema.start (same parse path).

export const MyMasterActivitySchema = z.object({
  id: z.string(),
  master_id: z.string(),
  service_id: z.string(),
  service_title: z.string().nullable(),
  service_min_age: z.number().nullable(),
  service_max_age: z.number().nullable(),
  location_id: z.string(),
  start: z.string(), // floating local time, byte-parity with ActivityResponse.start
  duration: z.number(),
  capacity: z.number(),
  occupied: z.number(),
  is_private: z.boolean(),
  comment: z.string().nullable(),
  record_info: z.string().nullable(),
});
export type MyMasterActivity = z.infer<typeof MyMasterActivitySchema>;

/** One visit of a master's record — names resolve server-side (the master
 * contract never requires admin dictionary reads); tariff_title is filled
 * only on the detail rows. visitor_id/tariff_id ride along so the read-only
 * blocks (visits-table row mapping + the service-dictionary tariff lookup)
 * consume the rows without a second master contract. */
export const MyMasterVisitRowSchema = z.object({
  id: z.string(),
  visitor_id: z.string().nullable(),
  visitor_name: z.string().nullable(),
  status: VisitStatusSchema,
  price: z.number(),
  custom_price: z.number().nullable(),
  tariff_id: z.string().nullable(),
  tariff_title: z.string().nullable(),
});
export type MyMasterVisitRow = z.infer<typeof MyMasterVisitRowSchema>;

export const MyMasterRecordSummarySchema = z.object({
  id: z.string(),
  activity_id: z.string(),
  client_name: z.string().nullable(),
  /** MASKED server-side — the full number never leaves the master contract. */
  client_phone: z.string().nullable(),
  activity_start: z.string().nullable(),
  service_title: z.string().nullable(),
  location_name: z.string().nullable(),
  status: VisitStatusSchema,
  seats: z.number(),
  /** Σ(visit.custom_price ?? price) — the «Мест»/cost canon. */
  total: z.number(),
  /** COALESCE'd payments sum. */
  paid: z.number(),
  comment: z.string().nullable(),
  visits: z.array(MyMasterVisitRowSchema),
});
export type MyMasterRecordSummary = z.infer<typeof MyMasterRecordSummarySchema>;

export const MyMasterPaymentRowSchema = z.object({
  id: z.string(),
  amount: z.number(),
  // #850: the cashbox label pair rides alongside the legacy `method`
  // bridge (both nullable — a legacy payment without a cashbox renders
  // «Касса не указана»). The master sees ONLY the label: no commission
  // and no balance ever reach this contract (the MyPaymentItem idiom).
  cashbox_id: z.string().nullable(),
  cashbox_name: z.string().nullable(),
  method: z.string().nullable(),
  created_at: z.string().nullable(),
});
export type MyMasterPaymentRow = z.infer<typeof MyMasterPaymentRowSchema>;

/** By-id detail: summary + the payments table (online-only — the by-id
 * responses are outside the #809 offline persistence set). */
export const MyMasterRecordDetailSchema = MyMasterRecordSummarySchema.extend({
  payments: z.array(MyMasterPaymentRowSchema),
});
export type MyMasterRecordDetail = z.infer<typeof MyMasterRecordDetailSchema>;

// ─── ClientResponse ────────────────────────────────────────────────────────

export const ClientResponseSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  channel: z.string().nullable(),
  notification_enabled: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
  archived: z.boolean(), // inverted: archived = true means the client is in the archive (#207)
});

export type ClientResponse = z.infer<typeof ClientResponseSchema>;

// ─── ClientCreate (request body) ──────────────────────────────────────────

export const ClientCreateSchema = z.object({
  name: z.string().optional(),
  phone: z.string().optional(),
  email: z.string().optional(),
  channel: z.string().optional(),
});

export type ClientCreate = z.infer<typeof ClientCreateSchema>;

// ─── ClientUpdate (request body, GH #201 — canonical full-replace PUT) ────
// All keys required: 4 required-nullable personal fields (explicit null =
// deliberate clear). Intentionally NOT Create.extend() — Create is lenient
// (booking auto-create), Update is the strict contract. is_active is NOT
// accepted (#207): archive/restore is via POST endpoints; .strict() mirrors
// backend extra="forbid" so a stray is_active is rejected (422).

export const ClientUpdateSchema = z.object({
  name: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  channel: ChannelSchema.nullable(),
}).strict();

export type ClientUpdate = z.infer<typeof ClientUpdateSchema>;

// ─── ClientWithStats ────────────────────────────────────────────────────────

export const ClientWithStatsSchema = ClientResponseSchema.extend({
  records_count: z.number(),
  last_record: z.string().nullable(),
  total_paid: z.number(),
  missed_records: z.number(),
});

export type ClientWithStats = z.infer<typeof ClientWithStatsSchema>;

// ─── PaymentResponse ───────────────────────────────────────────────────────

export const PaymentResponseSchema = z.object({
  id: z.string(),
  record_id: z.string(),
  amount: z.number(),
  // strict (#480 §3.3, mirror fix): backend PaymentResponse inherits
  // PaymentBase.method: PaymentMethod | None — the client was looser than
  // the contract. #850: `method` is the READ-side bridge only — the built-in
  // cashbox's legacy_code (null for a custom cashbox or no cashbox).
  method: PaymentMethodSchema.nullable(),
  // #850: the assigned cashbox — both null on a legacy payment. The backend
  // serializes the None defaults ALWAYS (no exclude_none), so an absent key
  // is a contract violation, not an optional legacy marker (#817 lesson).
  cashbox_id: z.string().uuid().nullable(),
  cashbox_name: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

export type PaymentResponse = z.infer<typeof PaymentResponseSchema>;

export const PaymentTotalsResponseSchema = z.object({
  totals: z.record(z.string(), z.number()),
});

export type PaymentTotalsResponse = z.infer<typeof PaymentTotalsResponseSchema>;

// ─── RecordCreate / RecordUpdate (request bodies) ────────────────────────

// Nested visit payload within a record create/update (backend VisitItem).
// Two modes: name-based (web) — name (+ optional age) find-or-creates a
// Visitor by client; id-based (admin) — visitor_id links an existing one.
// price stays required (server-side tariff pricing is #499). Backend
// VisitItem is a plain model (extra keys ignored) — no .strict() at this
// nesting level; the record-level schemas below carry the extra="forbid"
// parity.
const VisitItemSchema = z.object({
  name: z.string().optional(),
  age: z.number().nullable().optional(),
  visitor_id: z.string().optional(),
  tariff_id: z.string().nullable().optional(),
  price: z.number(),
  custom_price: z.number().nullable().optional(),
  // #480 §3.2: nested visit status is rewired to the named contract enum
  // (was an inline z.enum literal).
  status: VisitStatusSchema.optional(),
});

// .strict() mirrors backend RecordCreate extra="forbid": NO record-level
// status (derived from visit statuses server-side) and NO seats (= len(visits),
// recomputed by the backend) — a stray key fails loudly here instead of
// 422-ing at the server. phone = phone-based client resolution (web);
// client_id = id-based link (admin). visits is required, as on the backend.
export const RecordCreateSchema = z.object({
  activity_id: z.string(),
  phone: z.string().optional(),
  client_id: z.string().optional(),
  comment: z.string().nullable().optional(),
  custom_price: z.number().nullable().optional(),
  /** GH #482: «отправить оповещение» — optional mirror of the backend's
   * `notify: bool = False`; fixed at creation, read by the dispatcher. */
  notify: z.boolean().optional(),
  notification_channel: z.literal("max").optional(),
  visits: z.array(VisitItemSchema),
}).strict();

export type RecordCreate = z.infer<typeof RecordCreateSchema>;

export const QuickRecordCreateSchema = z.strictObject({
  activity_id: z.string(),
  status: z.enum(['visited', 'waiting']).optional(),
  tariffs: z.array(z.strictObject({
    tariff_id: z.string().nullable(),
    quantity: z.number().int().min(1).max(99),
  })).min(1).max(99).refine((rows) => rows.reduce((sum, row) => sum + row.quantity, 0) <= 99),
  payments: z.array(z.strictObject({
    cashbox_id: z.string().uuid(),
    amount: z.number().int().positive(),
  })).max(99).optional(),
});

export type QuickRecordCreate = z.infer<typeof QuickRecordCreateSchema>;

// PUT /records/{id} — own shape, deliberately NOT RecordCreateSchema.partial():
// the backend RecordUpdate is a separate full-replacement contract
// (activity_id required, visits replaced wholesale; NO phone — phone-based
// client resolution is create-only). .strict() mirrors backend
// extra="forbid": status/seats are rejected here exactly as the server
// rejects them (422).
export const RecordUpdateSchema = z.object({
  activity_id: z.string(),
  client_id: z.string().optional(),
  comment: z.string().nullable().optional(),
  custom_price: z.number().nullable().optional(),
  visits: z.array(VisitItemSchema),
}).strict();
export type RecordUpdate = z.infer<typeof RecordUpdateSchema>;

// ─── PaymentCreate / PaymentUpdate (request bodies) ──────────────────────

// Shared body (mirrors backend PaymentBase, #850): exactly ONE income source
// rides the wire — `cashbox_id` (a directory UUID) or the legacy `method`
// (resolved server-side into the built-in cashbox by legacy_code; NEVER
// persisted). Explicit nulls count as absent — the backend's exclusivity
// check counts only non-null values. created_at is the optional client
// timestamp (ISO 8601) — omitted → backend defaults to now.
const PaymentBaseSchema = z.object({
  record_id: z.string(),
  amount: z.number(),
  cashbox_id: z.string().uuid().nullable().optional(),
  method: PaymentMethodSchema.nullable().optional(),
  created_at: z.string().optional(),
});

export const PaymentCreateSchema = PaymentBaseSchema.superRefine((data, ctx) => {
  // «Ровно одно из cashbox_id/method» (#850 spec «API и безопасность»):
  // neither → 422 CASHBOX_REQUIRED server-side; both → a validation 422.
  // A legacy-shaped body (no cashbox at all) is not valid for POST.
  const chosen = [data.cashbox_id, data.method].filter((v) => v !== null && v !== undefined);
  if (chosen.length === 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['cashbox_id'],
      message: 'choose exactly one of cashbox_id / method',
    });
  } else if (chosen.length > 1) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['cashbox_id'],
      message: 'cashbox_id and method are mutually exclusive — pass exactly one',
    });
  }
});
export type PaymentCreate = z.infer<typeof PaymentCreateSchema>;

// PUT full-replacement body (#850): both sources MAY be absent — an absent
// pair leaves the cashbox unchanged — but never BOTH together (422).
export const PaymentUpdateSchema = PaymentBaseSchema.partial().superRefine((data, ctx) => {
  const chosen = [data.cashbox_id, data.method].filter((v) => v !== null && v !== undefined);
  if (chosen.length > 1) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['cashbox_id'],
      message: 'cashbox_id and method are mutually exclusive — pass at most one',
    });
  }
});
export type PaymentUpdate = z.infer<typeof PaymentUpdateSchema>;

// ─── Cashboxes directory & operation ledger (#850 — mirrors backend
// src/schemas/cashbox.py) ──────────────────────────────────────────────────
// The commission-rate ceiling (#850 spec «Данные и инварианты»): basis
// points are hundredths of a percent — 10000 = 100% of the payment,
// nothing above is a valid share. Exported so UI form validators share the
// one number (backend MAX_BASIS_POINTS single-source idiom).
export const CASHBOX_MAX_BASIS_POINTS = 10000;

export const CashboxCommissionKindSchema = z.enum(['percent', 'fixed']);
export type CashboxCommissionKind = z.infer<typeof CashboxCommissionKindSchema>;

// Ledger row kind: a payment's receipt/commission posting, a reversal row of
// any payment mutation, or a manual cashbox movement (backend
// CashboxOperationType order).
export const CashboxOperationTypeSchema = z.enum([
  'payment',
  'commission',
  'reversal',
  'withdrawal',
  'adjustment',
]);
export type CashboxOperationType = z.infer<typeof CashboxOperationTypeSchema>;

// Directory row (read shape): `balance_kopecks`/`operations_count` are the
// ledger aggregates (SUM(amount_kopecks) and the row count — computed by the
// repository, not columns). .strict() pins the contract — a stray key fails
// loudly instead of being dropped (the #817 NotificationDelivery precedent
// for a brand-new vertical).
export const CashboxSchema = z.object({
  id: z.string(),
  name: z.string(),
  commission_kind: CashboxCommissionKindSchema,
  commission_basis_points: z.number().int(),
  commission_fixed_kopecks: z.number().int().nullable(), // null = percent rule
  is_active: z.boolean(),
  balance_kopecks: z.number().int(),
  operations_count: z.number().int(),
  created_at: z.string(), // ISO datetime string
  updated_at: z.string(), // ISO datetime string
}).strict();
export type Cashbox = z.infer<typeof CashboxSchema>;
export const CashboxListResponseSchema = paginatedSchema(CashboxSchema).strict();
export type CashboxListResponse = z.infer<typeof CashboxListResponseSchema>;

// POST /api/v1/cashboxes body. `commission_kind` picks the meaningful rate
// column: percent → commission_basis_points (absent → backend default 0 =
// no commission); fixed → commission_fixed_kopecks REQUIRED (a fixed rule
// without an amount is an incomplete rule, not a zero one). The inactive
// rate field must stay ABSENT — an explicit null is a validation error
// (no "blank the rate" intent exists; .optional() without .nullable()
// rejects null at the field level, extra="forbid" parity via .strict()).
export const CashboxCreateSchema = z
  .object({
    // The raw typed string; the server normalizes (trim + whitespace
    // collapse + NFC) BEFORE the length check (NormalizedTitle) — the
    // MyClientNameUpdate precedent: client sends raw, bounds mirror the
    // post-normalization ceiling.
    name: z.string().min(1).max(100),
    commission_kind: CashboxCommissionKindSchema,
    commission_basis_points: z.number().int().min(0).max(CASHBOX_MAX_BASIS_POINTS).optional(),
    commission_fixed_kopecks: z.number().int().min(0).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.commission_kind === 'fixed') {
      if (data.commission_fixed_kopecks === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['commission_fixed_kopecks'],
          message: 'a fixed cashbox requires commission_fixed_kopecks',
        });
      }
      if (data.commission_basis_points !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['commission_basis_points'],
          message: 'a fixed cashbox must not carry commission_basis_points',
        });
      }
    } else if (data.commission_fixed_kopecks !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['commission_fixed_kopecks'],
        message: 'a percent cashbox must not carry commission_fixed_kopecks',
      });
    }
  });
export type CashboxCreate = z.input<typeof CashboxCreateSchema>;

// PATCH /api/v1/cashboxes/{id} body — every field optional (absent = keep);
// an explicit null on a rate field is a VALIDATION error (the generic PATCH
// "null means don't change" idiom is narrowed: a rate is 0-or-greater, never
// absent), while name/commission_kind keep the null = keep semantics the
// backend strips service-side. Status and balance have NO fields here —
// they move only through archive/restore and the ledger.
export const CashboxPatchSchema = z
  .object({
    name: z.string().min(1).max(100).nullable().optional(),
    commission_kind: CashboxCommissionKindSchema.nullable().optional(),
    commission_basis_points: z.number().int().min(0).max(CASHBOX_MAX_BASIS_POINTS).optional(),
    commission_fixed_kopecks: z.number().int().min(0).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    // One request may touch at most ONE rate field, and it must match the
    // SENT kind. A rate field may travel alone (the kind stays unchanged —
    // the backend compares against the sent value only, so an unsent kind
    // does not constrain the rate field).
    const bp = data.commission_basis_points !== undefined;
    const fx = data.commission_fixed_kopecks !== undefined;
    if (bp && fx) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['commission_basis_points'],
        message: 'send only the one rate field matching commission_kind',
      });
    }
    if (bp && data.commission_kind === 'fixed') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['commission_basis_points'],
        message: 'a fixed cashbox takes commission_fixed_kopecks, not basis points',
      });
    }
    if (fx && data.commission_kind === 'percent') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['commission_fixed_kopecks'],
        message: 'a percent cashbox takes commission_basis_points, not the fixed amount',
      });
    }
  });
export type CashboxPatch = z.input<typeof CashboxPatchSchema>;

// GET /api/v1/cashboxes query — the PaginationParams brick (page/per_page,
// per_page ≤ 100; the ?id= set filter, GH #232) + the archive-status filter
// (ACTIVE default — the directory page opens on live cashboxes). NO sort_by:
// the order is fixed by contract (name ASC, id ASC).
export const CashboxListParamsSchema = z.object({
  page: z.number().int().min(1).optional().default(1),
  per_page: z.number().int().min(1).max(100).optional().default(20),
  id: z.array(z.string().uuid()).max(100).optional(),
  status: ArchiveStatusSchema.optional().default('active'),
});
export type CashboxListParams = z.input<typeof CashboxListParamsSchema>;

// GET /active row — id/name ONLY: masters pick a cashbox on the payment form
// and must not see balances or commission rules (#850 spec «API и
// безопасность»). Bare array — no envelope, no params.
export const CashboxActiveItemSchema = z.object({
  id: z.string(),
  name: z.string(),
}).strict();
export type CashboxActiveItem = z.infer<typeof CashboxActiveItemSchema>;
export const CashboxActiveListResponseSchema = z.array(CashboxActiveItemSchema);
export type CashboxActiveListResponse = z.infer<typeof CashboxActiveListResponseSchema>;

// The originating-payment link of a ledger row — exposed ONLY while the
// payment still exists (null when it was hard-deleted; the row itself
// always stays). record_id is the admin-UI link target.
export const CashboxOperationPaymentLinkSchema = z.object({
  id: z.string(),
  record_id: z.string(),
}).strict();
export type CashboxOperationPaymentLink = z.infer<typeof CashboxOperationPaymentLinkSchema>;

// One row of GET /api/v1/cashboxes/{id}/operations (and the POST answer).
// amount_kopecks is SIGNED (receipts positive; commission / reversal /
// withdrawal / negative adjustment rows negative); balance_after_kopecks is
// the server-computed running balance. Service and cashbox-name fields are
// POSTING-TIME snapshots (renames/archives/deletes never rewrite history);
// reason belongs to manual rows (null elsewhere); actor_id null reads as
// «Система (миграция)» in the UI.
export const CashboxOperationSchema = z.object({
  id: z.string(),
  posted_at: z.string(), // ISO datetime string
  operation_type: CashboxOperationTypeSchema,
  amount_kopecks: z.number().int(),
  balance_after_kopecks: z.number().int(),
  service_id: z.string().nullable(),
  service_name: z.string().nullable(),
  cashbox_name: z.string().nullable(),
  reason: z.string().nullable(),
  actor_id: z.string().nullable(),
  payment: CashboxOperationPaymentLinkSchema.nullable(),
  sale_id: z.string().nullable().optional(),
}).strict();
export type CashboxOperation = z.infer<typeof CashboxOperationSchema>;
export const CashboxOperationListResponseSchema = paginatedSchema(CashboxOperationSchema).strict();
export type CashboxOperationListResponse = z.infer<typeof CashboxOperationListResponseSchema>;

// POST /api/v1/cashboxes/{id}/operations body — a discriminated union on
// `kind` (a missing/unknown kind fails discrimination, 422 parity; the
// shapes are strict — a withdrawal carrying an adjustment field is a
// validation error, not a silent ignore).
// `operation_id` is the client-supplied UUID that becomes the ledger row's
// primary key — the idempotency key of the whole operation: a repeat with
// the same UUID + body returns the ORIGINAL operation, a divergent body →
// 409 CASHBOX_OPERATION_CONFLICT.
// `reason` is edge-trimmed and must survive the trim (a blank reason is a
// validation error before any DB round-trip).
const CashboxManualOperationSchema = z.object({
  operation_id: z.string().uuid(),
  reason: z.string().trim().min(1),
}).strict();

// kind="withdrawal" — take money OUT: amount_kopecks is the POSITIVE amount
// (the server writes the NEGATIVE ledger row); a zero withdrawal is not a
// movement, fractional kopecks are not money.
export const CashboxWithdrawalCreateSchema = CashboxManualOperationSchema.extend({
  kind: z.literal('withdrawal'),
  amount_kopecks: z.number().int().positive(),
}).strict();
export type CashboxWithdrawalCreate = z.infer<typeof CashboxWithdrawalCreateSchema>;

// kind="adjustment" — reconcile the balance to a target:
// expected_balance_kopecks is what the form was opened with (any integer —
// the balance may legitimately be negative after a payment cancellation;
// inequality → 409 CASHBOX_STALE); target_balance_kopecks is non-negative
// (a manual operation never lands below zero; a zero difference → 422
// CASHBOX_NO_CHANGE).
export const CashboxAdjustmentCreateSchema = CashboxManualOperationSchema.extend({
  kind: z.literal('adjustment'),
  expected_balance_kopecks: z.number().int(),
  target_balance_kopecks: z.number().int().min(0),
}).strict();
export type CashboxAdjustmentCreate = z.infer<typeof CashboxAdjustmentCreateSchema>;

export const CashboxOperationCreateSchema = z.discriminatedUnion('kind', [
  CashboxWithdrawalCreateSchema,
  CashboxAdjustmentCreateSchema,
]);
export type CashboxOperationCreate = z.infer<typeof CashboxOperationCreateSchema>;

// ─── VisitorCreate (request body) ────────────────────────────────────────

export const VisitorCreateSchema = z.object({
  client_id: z.string(),
  name: z.string(),
  age: z.number().optional(),
});

export type VisitorCreate = z.infer<typeof VisitorCreateSchema>;

export const VisitorUpdateSchema = VisitorCreateSchema.partial();
export type VisitorUpdate = z.infer<typeof VisitorUpdateSchema>;

// ─── TariffCreate (request body) ─────────────────────────────────────────

export const TariffCreateSchema = z.object({
  // GH #357: diff key on service update — known id → row updated in place,
  // no id → new row. Absent on pure create.
  id: z.string().optional(),
  title: z.string(),
  description: z.string().optional().default(''),
  price: z.number().min(0),
  // GH #284: absent → "all" (mirrors backend TariffBase). Carrying audience on
  // the write shape is what keeps marks alive across the PUT re-create.
  audience: TariffAudienceSchema.optional().default('all'),
  // #676: absent → "group" (mirrors backend TariffBase). Same PUT re-create
  // rationale as audience: the explicit canonical value rides on every write.
  tariff_type: TariffTypeSchema.optional().default('group'),
  show_in_web: z.boolean().optional(),
});

export type TariffCreate = z.infer<typeof TariffCreateSchema>;

// ─── ServiceCreate (request body) ────────────────────────────────────────

export const ServiceCreateSchema = z.object({
  title: z.string().min(1).max(200),
  use_online_title: z.boolean().optional().default(false),
  online_title: z.string().trim().max(200).nullable().transform((value) => value || null).optional().default(null),
  print_age_label: z.string().trim().max(120).nullable().optional(),
  description: z.string().optional().default(''),
  image_url: z.string().optional().default(''),
  // GH #599: the direction is a dictionary REFERENCE — required, no default
  // (unknown id → 422 server-side, the materials #223 pattern). The display
  // title string is read-only on the response.
  specialty_id: z.string(),
  min_age: z.number().min(0).max(18).default(0),
  max_age: z.number().min(0).max(18).default(18),
  duration: z.number().min(15).max(480),
  record_info: z.string().optional().default(''),
  tariffs: z.array(TariffCreateSchema).default([]),
  tag_ids: z.array(z.string()).default([]),
  materials: z.array(ServiceMaterialLinkSchema).default([]),
  // GH #606: web visibility — absent → true (visible). Mirrors backend
  // ServiceBase default; Update (.strict() below) carries the full PUT
  // contract, patchService uses Partial<ServiceUpdate>.
  is_public: z.boolean().optional().default(true),
});

export type ServiceCreate = z.input<typeof ServiceCreateSchema>;

// is_active is NOT accepted (#207): archive/restore is via POST endpoints.
// .strict() mirrors backend extra="forbid" — a stray is_active is rejected (422).
export const ServiceUpdateSchema = ServiceCreateSchema.strict();
export type ServiceUpdate = z.input<typeof ServiceUpdateSchema>;

// ─── LocationCreate (request body) ───────────────────────────────────────

export const LocationCreateSchema = z.object({
  title: z.string().min(1).max(200),
  kind: z.enum(['studio', 'art_point']).optional().default('studio'),
  // GH #708: short_title is the ?locations= link key — client mirror of the
  // server rule (strip → empty is «не задано»; else ^[A-Za-z0-9-]{1,50}$).
  // Required-when-visible is a cross-field rule — enforced by the admin form
  // and the server (422), not expressible in a single field schema.
  short_title: z.string().trim().regex(/^[A-Za-z0-9-]*$/).max(50).optional().default(''),
  address: z.string().optional().default(''),
  description: z.string().optional().default(''),
  // GH #854: payment-terms text for notification templates; never shown
  // on the public site (LocationUpdateSchema inherits via .strict() below).
  payment: z.string().optional().default(''),
  payment_redirect_url: z.string().nullish(),
  quick_record_cashbox_ids: z.array(z.string()).optional(),
  // GH #551 rev.3: write bounds 0–99 (server 422 parity; 0 = «вместимость не
  // задана»). LocationUpdateSchema inherits via .strict(); response schema
  // stays unbounded — legacy rows above 99 keep parsing.
  capacity: z.number().min(0).max(99),
  yandex_map_url: z.string().optional().default(''),
  review_url: z.string().optional().default(''),
  record_info: z.string().optional().default(''),
  image_url: z.string().optional().default(''),
  location_hint: z.string().optional().default(''),
  // GH #601: web visibility — absent → true (visible). Mirrors backend
  // LocationBase default; Update (.strict() below) carries the full PUT
  // contract, patchLocation uses Partial<LocationUpdate>.
  is_public: z.boolean().optional().default(true),
  tag_ids: z.array(z.string()).default([]),
});

export type LocationCreate = z.input<typeof LocationCreateSchema>;

// is_active is NOT accepted (#207): archive/restore is via POST endpoints.
// .strict() mirrors backend extra="forbid" — a stray is_active is rejected (422).
export const LocationUpdateSchema = LocationCreateSchema.omit({ tag_ids: true }).extend({
  print_template: PrintTemplateSelectionSchema.nullish(),
}).strict();
export type LocationUpdate = z.input<typeof LocationUpdateSchema>;

// ─── MaterialResponse ───────────────────────────────────────────────────

export const MaterialResponseSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  archived: z.boolean(), // inverted: archived = true means the material is in the archive (#207)
  // GH #223 §6: number of NON-ARCHIVED services linked to the material —
  // one canonical definition regardless of the request's status param.
  // Backend always sends it (default 0); .default() keeps older cached
  // payloads and hand-built test fixtures parsing.
  used_in_services_count: z.number().int().default(0),
  created_at: z.string(),
  updated_at: z.string(),
});
export type MaterialResponse = z.infer<typeof MaterialResponseSchema>;

// ─── MaterialCreate (request body) ──────────────────────────────────────

export const MaterialCreateSchema = z.object({
  title: z.string().min(1).max(200),
  description: z.string().optional().default(''),
});
export type MaterialCreate = z.infer<typeof MaterialCreateSchema>;

// is_active is NOT accepted (#207): archive/restore is via POST endpoints.
// .strict() mirrors backend extra="forbid" — a stray is_active is rejected (422).
export const MaterialUpdateSchema = MaterialCreateSchema.strict();
export type MaterialUpdate = z.infer<typeof MaterialUpdateSchema>;

// ─── UserSettingsResponse ───────────────────────────────────────────────

export const UserSettingsResponseSchema = z.object({
  id: z.string(),
  user_id: z.string(),
  theme: z.string(),
  language: z.string(),
  // GH #266 T8 Gap C: renamed column_order_masters → column_order_staff
  // (backend src/schemas/user_settings.py already serializes the new key).
  column_order_staff: z.array(z.string()),
  column_order_locations: z.array(z.string()),
  // GH #267: archived visibility toggles (mirror masters/locations is_active).
  show_archived_masters: z.boolean(),
  show_archived_locations: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
});

export type UserSettingsResponse = z.infer<typeof UserSettingsResponseSchema>;

// user_id is optional (GH #247 §3.8): the server derives the session user —
// the client no longer fabricates one. Still accepted when known.
export const UserSettingsCreateSchema = z.object({
  user_id: z.string().optional(),
  theme: z.string().optional().default('light'),
  language: z.string().optional().default('ru'),
  column_order_staff: z.array(z.string()).optional().default([]),
  column_order_locations: z.array(z.string()).optional().default([]),
  // GH #267 defaults match the backend: masters visible, locations hidden.
  show_archived_masters: z.boolean().optional().default(true),
  show_archived_locations: z.boolean().optional().default(false),
});

export type UserSettingsCreate = z.infer<typeof UserSettingsCreateSchema>;

export const UserSettingsUpdateSchema = UserSettingsCreateSchema.partial().omit({ user_id: true });
export type UserSettingsUpdate = z.infer<typeof UserSettingsUpdateSchema>;

// ─── Auth (GH #247 spec §3.6) ─────────────────────────────────────────────
// Mirrors backend src/schemas/auth.py. `user.id` is the users.id UUID string
// (feeds user-settings); `master` is the linked master profile snapshot when
// master_id is set, else absent/null — the sidebar falls back to the phone.

export const AuthUserSchema = z.object({
  id: z.string(),
  phone: z.string(),
  // strict (#480 §3.3) — auth path is fail-closed. #611: the backend refuses
  // role-NULL users at password login and password setup (src/auth/service.py,
  // usecases/password_setup.py), so null can never reach this shape.
  role: UserRoleSchema,
  master_id: z.string().nullable(),
  email: z.string().nullable(),
});
export type AuthUser = z.infer<typeof AuthUserSchema>;

export const AuthMeSchema = z.object({
  user: AuthUserSchema,
  permissions: z.array(z.string()),
});
export type AuthMe = z.infer<typeof AuthMeSchema>;
// #584 §4.5: /auth/me is deleted — this shape now parses ONLY the login
// response (#845: no card snapshot; identity comes from /my/{branch}).
// The guest bootstrap is the whoami chain (MyWhoamiSchema →
// MyStaffProfileSchema).

// The staff branch literal union (#584 §4.3): the staff surface mounts under
// STATIC prefixes /api/v1/my/{master|admin} — the branch is an audience
// address over the same account/rows, never a dynamic path segment.
export type StaffBranch = 'master' | 'admin';

// ─── «Кто я» (GH #584 spec §4.1 — GET /api/v1/my) ─────────────────────────
// Mirrors backend MyWhoamiResponse: account data of the PRIMARY identity
// plus every resolved role. A role enters the list only via a valid cookie
// of its own audience (client/master/admin); order is not guaranteed.
// Client accounts carry no email → null. No password/lock fields.

export const MyWhoamiSchema = z.object({
  id: z.string(),
  phone: z.string(),
  email: z.string().nullable(),
  // Strict enum (fail-closed, #480 §3.3) — the frontend branches on
  // membership ("master" ∈ roles), so an unknown role must fail loudly.
  // MyRoleSchema, NOT UserRoleSchema (#611): the frozen /my contract keeps
  // the literal 'client' as the client-session audience marker, while
  // User.role itself is staff-only (admin|master|NULL).
  roles: z.array(MyRoleSchema),
});
export type MyWhoami = z.infer<typeof MyWhoamiSchema>;

// ─── My profile (GH #262 spec §4 — mirrors backend src/schemas/my.py) ─────
// One flat shape for GET and PUT. PUT semantics (domain-rules/profile.md):
// an omitted key KEEPS its value; an explicit null CLEARS it (nullable
// columns only — first_name/last_name reject null server-side). The names
// and avatar_url write the linked STAFF CARD; specialties is read-only here
// (the admin owns the master section, #266 D5).
// #584 §4.3: the bare GET/PUT /my moved under the staff branches — this is
// now the base of MyStaffProfileSchema, not a standalone response.

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

export const MyProfileSchema = z.object({
  // strict (#480 §3.3) — served only under the /my/{master|admin} branch
  // guards (require_admin_branch / require_master_branch): a role-NULL
  // user never passes admission, so #611's null cannot reach this shape.
  role: UserRoleSchema,
  has_staff: z.boolean(),
  has_master: z.boolean(),
  // Public half — the linked staff card / master section; null when
  // has_staff/has_master is false.
  first_name: z.string().nullable(),
  last_name: z.string().nullable(),
  avatar_url: z.string().nullable(),
  specialties: z.array(z.string()).nullable(),
  // #845: card position titles, read-only. Missing key (an old backend)
  // parses to null, so the interface sees one shape.
  positions: z.array(z.string()).nullable().default(null),
  // Private half — the owner-only user_profiles columns.
  patronymic: z.string().nullable(),
  birth_date: isoDate.nullable(),
  residence_address: z.string().nullable(),
  birth_place: z.string().nullable(),
  passport_series_number: z.string().nullable(),
  passport_issued_date: isoDate.nullable(),
  passport_issued_by: z.string().nullable(),
  registration_address: z.string().nullable(),
});
export type MyProfile = z.infer<typeof MyProfileSchema>;

// PUT body — every key optional (omitted = keep, null = clear a nullable
// field). Mirrors backend extra="forbid" via strict(). first_name/last_name
// are non-nullable when present (the card columns are NOT NULL — a null is
// a 422 server-side, so the type itself forbids it).
export const MyProfileUpdateSchema = z.strictObject({
  first_name: z.string().min(1).max(100),
  last_name: z.string().min(1).max(100),
  avatar_url: z.string().max(2048).nullable(),
  // Read-only — accepted for round-tripping, ignored by the server.
  specialties: z.array(z.string()).nullable(),
  patronymic: z.string().max(100).nullable(),
  birth_date: isoDate.nullable(),
  residence_address: z.string().max(255).nullable(),
  birth_place: z.string().max(255).nullable(),
  passport_series_number: z.string().max(30).nullable(),
  passport_issued_date: isoDate.nullable(),
  passport_issued_by: z.string().max(255).nullable(),
  registration_address: z.string().max(255).nullable(),
}).partial();
export type MyProfileUpdate = z.input<typeof MyProfileUpdateSchema>;

// ─── Staff branch profile (GH #584 spec §4.3 — GET/PUT /api/v1/my/{branch})
// Mirrors backend MyStaffProfileResponse: the flat profile PLUS the account
// half that moved here from /auth/me (user_id, phone, email, permissions).
// The master-branch-only additions are ALWAYS on the wire — null in the
// admin branch (backend serializes the None defaults; no exclude_none).

// Minimal display view of the ACTIVE masters section — the master branch
// fills it; an archived/absent section is simply null.
export const MyMasterSectionSchema = z.object({
  specialties: z.array(z.string()),
  color: z.string(),
});
export type MyMasterSection = z.infer<typeof MyMasterSectionSchema>;

export const MyStaffProfileSchema = MyProfileSchema.extend({
  user_id: z.string(),
  phone: z.string(),
  email: z.string().nullable(),
  permissions: z.array(z.string()),
  master_section: MyMasterSectionSchema.nullable(),
});
export type MyStaffProfile = z.infer<typeof MyStaffProfileSchema>;

// POST /my/{branch}/avatar success body (GH #262 Task 2; the /portrait →
// /avatar rename, #584 decision 2026-11-13 — upload contract unchanged).
export const AvatarResponseSchema = z.object({
  avatar_url: z.string(),
});
export type AvatarResponse = z.infer<typeof AvatarResponseSchema>;

// POST /auth/change-password body (GH #262 spec §4) — mirrors backend
// ChangePasswordRequest: wrong current → 401, policy breach → 422.
export const ChangePasswordSchema = z.object({
  current_password: z.string().min(1),
  new_password: z.string().min(1),
});
export type ChangePassword = z.input<typeof ChangePasswordSchema>;

// ─── Web-client auth & booking (GH #499 spec §4.2/§4.3/§5 — mirrors backend
// src/schemas/auth.py + my.py). The client branch rides the SAME transport
// (credentials included); its session cookie is memo_client_session.

// POST /auth/otp/request body — strictly {phone}; the phone rule belongs to
// the shared domain validator server-side (a blank phone answers the
// domain 422 PHONE_INVALID, not a schema error — the PasswordSetupRequest
// precedent), so no bounds here either.
export const OtpRequestSchema = z.strictObject({
  phone: z.string(),
});
export type OtpRequest = z.infer<typeof OtpRequestSchema>;

// 202 body of a code request — `{}` on the wire; `dev_code` surfaces ONLY
// via the dev transport (exact ENV == development, spec §4.2) and is
// ABSENT in every other shape (the endpoint serializes exclude_none) —
// optional, never null.
export const OtpRequestResponseSchema = z.object({
  dev_code: z.string().optional(),
});
export type OtpRequestResponse = z.infer<typeof OtpRequestResponseSchema>;

// POST /auth/otp/verify body — `code` needs ≥1 char at the schema level:
// a present-but-wrong code is the unified 401, a missing/empty one is a
// malformed request.
export const OtpVerifySchema = z.strictObject({
  phone: z.string(),
  code: z.string().min(1),
});
export type OtpVerify = z.infer<typeof OtpVerifySchema>;

// GET /my/client and the OTP verify 200 body (the same shape, spec §4.2/§4.3):
// `phone` is the confirmed account phone; `name` comes from the linked
// client card — null for a cardless account or a nameless card.
export const MyClientSchema = z.object({
  phone: z.string(),
  name: z.string().nullable(),
});
export type MyClient = z.infer<typeof MyClientSchema>;

// PUT /my/client body (#759) — the self-reported name as a STANDALONE
// request after phone confirmation; the booking wire carries no name.
// Strict (extra="forbid"): one field, 1..200 (the server normalizes edge
// trim + inner whitespace collapse BEFORE the length check, so the client
// sends the raw typed string; the empty string is rejected server-side —
// the web helper skips empty input and never sends it).
export const MyClientNameUpdateSchema = z.strictObject({
  name: z.string().min(1).max(200),
});
export type MyClientNameUpdate = z.infer<typeof MyClientNameUpdateSchema>;

// ─── Client auth method registry & callcheck (GH #593 spec §Эндпоинты) ──────

// One GET /auth/methods entry: `available` = the method's transport RESOLVER
// returned an object (honest availability) — an unavailable method is never
// offered by the picker. Future methods (Telegram/Max) join the enum with
// their own resolvers.
export const AuthMethodSchema = z.object({
  id: z.enum(['sms_otp', 'call']),
  available: z.boolean(),
});
export type AuthMethod = z.infer<typeof AuthMethodSchema>;

export const AuthMethodListSchema = z.array(AuthMethodSchema);
export type AuthMethodList = z.infer<typeof AuthMethodListSchema>;

// 202 body of POST /auth/call/initiate. The silent staff skip answers the
// EMPTY object (exclude_none — the OtpRequestResponse parity), so both
// `handle` and `call` are optional, never null.
export const AuthCallInfoSchema = z.object({
  /** The number the CLIENT calls — strictly `+7XXXXXXXXXX` (RFC 3966 tel:). */
  phone: z.string(),
  /** Display form for the call screen (`+7 999 555-22-55`). */
  pretty: z.string(),
  /** Window deadline (ISO datetime; the add moment + the client constant). */
  expires_at: z.string(),
});
export type AuthCallInfo = z.infer<typeof AuthCallInfoSchema>;

export const AuthCallInitiateResponseSchema = z.object({
  /** Raw one-time status handle (uuid4-hex) — present only in the response. */
  handle: z.string().optional(),
  call: AuthCallInfoSchema.optional(),
});
export type AuthCallInitiateResponse = z.infer<typeof AuthCallInitiateResponseSchema>;

// POST /auth/call/status 200 body: `confirmed` sets the client-session
// cookie on the SAME response; an invalid/consumed handle answers 404.
export const AuthCallStatusResponseSchema = z.object({
  status: z.enum(['waiting', 'confirmed', 'expired']),
});
export type AuthCallStatusResponse = z.infer<typeof AuthCallStatusResponseSchema>;

// POST /my/client/records body (spec §5; #584 §4.2) — the strict booking wire. From the wire
// there is deliberately NO client_id/visitor_id/price/custom_price/notify/
// status: the owner comes ONLY from the client session, prices are computed
// server-side from tariff_id, notifications are never opted into here.
export const MY_RECORD_MAX_VISITS = 20;

export const MyVisitCreateSchema = z.strictObject({
  // Absent name → an anonymous visit (the existing semantics).
  name: z.string().nullable().optional(),
  age: z.number().nullable().optional(),
  tariff_id: z.string().nullable().optional(),
});
export type MyVisitCreate = z.infer<typeof MyVisitCreateSchema>;

export const MyRecordCreateSchema = z.strictObject({
  activity_id: z.string(),
  // The record's contact phone — domain validation server-side (422
  // PHONE_INVALID), never a client lookup key.
  phone: z.string(),
  comment: z.string().nullable().optional(),
  visits: z.array(MyVisitCreateSchema).min(1).max(MY_RECORD_MAX_VISITS),
});
export type MyRecordCreate = z.infer<typeof MyRecordCreateSchema>;

// 201 body of the booking (spec §5): `start` is the activity's datetime
// exactly as ActivityResponse.start serializes it; visits carry NO
// record_id/timestamps/statuses — the minimum the success screen renders.
export const MyVisitResponseSchema = z.object({
  name: z.string().nullable(),
  age: z.number().nullable(),
  tariff_id: z.string().nullable(),
  price: z.number(), // server-computed from the tariff (0 = tariff-less service)
});
export type MyVisitResponse = z.infer<typeof MyVisitResponseSchema>;

export const MyRecordResponseSchema = z.object({
  id: z.string(),
  activity_id: z.string(),
  start: z.string(),
  comment: z.string().nullable(),
  visits: z.array(MyVisitResponseSchema),
});
export type MyRecordResponse = z.infer<typeof MyRecordResponseSchema>;

// ─── GH #761: individual booking from the site ──────────────────────────────

/** One service the site individual booking form may offer. */
export const IndividualBookingServiceSchema = z.object({
  service_id: z.string(),
  title: z.string(),
  duration_minutes: z.number().int().positive(),
  tariff: z.object({ id: z.string(), price: z.number().int().nonnegative() }),
  // GH #832: the group tariffs the ADDITIONAL guests pay — null when the
  // service has no active group tariff of that audience (the form hides
  // that counter). `.default(null)` rides out a stale cached payload.
  adult_tariff: z
    .object({ id: z.string(), price: z.number().int().nonnegative() })
    .nullable()
    .default(null),
  kid_tariff: z
    .object({ id: z.string(), price: z.number().int().nonnegative() })
    .nullable()
    .default(null),
});
export type IndividualBookingService = z.infer<typeof IndividualBookingServiceSchema>;

/** GH #832: a studio's guest ceiling — capacity deliberately does not ride
 * the public locations dictionary (ADR-015), so the booking's own read
 * model carries it. */
export const IndividualBookingLocationSchema = z.object({
  id: z.string(),
  capacity: z.number().int().positive(),
});
export type IndividualBookingLocation = z.infer<typeof IndividualBookingLocationSchema>;

/** The schedule rules as the site consumes them (the SITE_BOOKING_* settings). */
export const IndividualBookingScheduleSchema = z.object({
  work_start: z.string(),
  work_end: z.string(),
  slot_minutes: z.number().int().positive(),
  lead_minutes: z.number().int().nonnegative(),
});
export type IndividualBookingSchedule = z.infer<typeof IndividualBookingScheduleSchema>;

/** `GET /api/v1/public/individual-booking-options`. */
export const IndividualBookingOptionsResponseSchema = z.object({
  services: z.array(IndividualBookingServiceSchema),
  locations: z.array(IndividualBookingLocationSchema).default([]),
  schedule: IndividualBookingScheduleSchema,
});
export type IndividualBookingOptionsResponse = z.infer<
  typeof IndividualBookingOptionsResponseSchema
>;

/** `POST /api/v1/my/client/individual-bookings` body — the strict wire. */
export const MyIndividualBookingCreateSchema = z.strictObject({
  service_id: z.string(),
  location_id: z.string(),
  // Naive studio wall-clock time, "YYYY-MM-DDTHH:MM:00" (the activities.start canon).
  start: z.string(),
  // GH #832: the additional guests — the first guest pays the individual
  // tariff, each extra one pays a group tariff (adult/kid).
  additional_adults: z.number().int().nonnegative().default(0),
  additional_kids: z.number().int().nonnegative().default(0),
  comment: z.string().nullable().optional(),
});
export type MyIndividualBookingCreate = z.infer<typeof MyIndividualBookingCreateSchema>;

/** 201 of the individual booking. */
export const MyIndividualBookingResponseSchema = z.object({
  record_id: z.string(),
  activity_id: z.string(),
  service_id: z.string(),
  location_id: z.string(),
  start: z.string(),
  duration_minutes: z.number().int().positive(),
  price: z.number().int().nonnegative(),
  comment: z.string().nullable(),
});
export type MyIndividualBookingResponse = z.infer<typeof MyIndividualBookingResponseSchema>;

// ─── Client cabinet read (GH #513 — mirrors backend src/schemas/my.py item
// shapes). The three /my lists are OWN-scoped (the memo_client_session cookie
// decides the owner — no client_id anywhere on the wire) and carry NO own
// filters: the query is the bare pagination brick, see endpoints.ts.

// GET /my/client/records items[] visit — per-endpoint shape, deliberately NOT
// VisitResponse: no tariff_id/visitor_id/record_id/custom_price/timestamps
// (the spec's «не входят» list). `visitor_name` is the linked Visitor's
// name (null = anonymous seat, legal per domain); `price` is the
// creation-time SNAPSHOT — never derived from the tariff on read (#357);
// `status` reuses the VisitStatus union (#480 — there is no RecordStatus).
export const MyVisitItemSchema = z.object({
  id: z.string(),
  visitor_name: z.string().nullable(),
  status: VisitStatusSchema,
  price: z.number(),
});
export type MyVisitItem = z.infer<typeof MyVisitItemSchema>;

// GET /my/client/records items[] record. activity_date/start/end are computed
// server-side from the activity (the model stores only start + duration;
// end = start + duration, time-of-day after a midnight rollover, date
// always the start's date) — all three always present. No service fields:
// client_id/activity_id/seats/record status/custom_price stay out — the
// client sees per-visit status/price only.
export const MyRecordItemSchema = z.object({
  id: z.string(),
  activity_date: z.string(), // date
  activity_start: z.string(), // time
  activity_end: z.string(), // time
  // FK-enforced join keeps the title always present — plain string.
  service_title: z.string(),
  comment: z.string().nullable(),
  paid: z.number().int().optional(),
  visits: z.array(MyVisitItemSchema),
});
export type MyRecordItem = z.infer<typeof MyRecordItemSchema>;

// GET /my/client/photos items[] — per-endpoint shape, deliberately NOT
// PhotoResponse: no client_id/client_name (the requester IS the client),
// no service_id/activity_id/location_id owner slots, no updated_at.
// `tags` are resolved server-side to tag NAMES (string[]) — tag objects
// with ids stay in the admin contract. All the client's photos, regardless
// of publicity (is_public is a display badge, not a filter here).
export const MyPhotoItemSchema = z.object({
  id: z.string(),
  filename: z.string(), // same identifier the public gallery renders by
  preview_url: z.string().nullish(),
  large_url: z.string().nullish(),
  is_public: z.boolean(),
  tags: z.array(z.string()),
  created_at: z.string(), // datetime
});
export type MyPhotoItem = z.infer<typeof MyPhotoItemSchema>;

// GET /my/client/payments items[] record context — ALWAYS present (record_id is a
// mandatory FK and payments are deleted with the record, so no null
// branch) and exactly these three fields: full record data stays out.
export const MyPaymentRecordContextSchema = z.object({
  id: z.string(),
  activity_date: z.string(), // date
  service_title: z.string(),
});
export type MyPaymentRecordContext = z.infer<typeof MyPaymentRecordContextSchema>;

// `method` is nullable by model (null → «Способ не указан» on the screen);
// the union itself is the shared PaymentMethod dictionary (#480).
// #850: the cashbox label pair rides alongside `method` (both nullable — a
// legacy payment without a cashbox shows the same label; the cabinet sees
// ONLY the label, never commission or balance).
export const MyPaymentItemSchema = z.object({
  id: z.string(),
  amount: z.number(),
  cashbox_id: z.string().nullable(),
  cashbox_name: z.string().nullable(),
  method: PaymentMethodSchema.nullable(),
  created_at: z.string(), // datetime
  record: MyPaymentRecordContextSchema,
});
export type MyPaymentItem = z.infer<typeof MyPaymentItemSchema>;

// ─── Users vertical (#348 spec §5 — admin-side account operations) ─────────
// Mirrors backend src/schemas/user.py. Errors: 404 USER_NOT_FOUND; the phone
// edit answers domain codes PHONE_TAKEN / PHONE_INVALID; link issue refuses a
// deactivated account with ACCOUNT_DEACTIVATED (all 422).

// PATCH /api/v1/users/{id} body — strictly {phone}; extra keys → 422
// (backend extra="forbid" parity).
export const UserPhonePatchSchema = z
  .object({
    phone: z.string(),
  })
  .strict();
export type UserPhonePatch = z.input<typeof UserPhonePatchSchema>;

// PATCH /api/v1/users/{id} 200 body — the account projection.
export const UserResponseSchema = z.object({
  id: z.string(),
  phone: z.string(),
  // #611: a card-linked client-only user has role NULL (users.role mirrors
  // AS-IS); non-null values stay strict (#480 §3.3).
  role: UserRoleSchema.nullable(),
  staff_id: z.string().nullable(), // null = a pure admin (no card)
  password_is_set: z.boolean(), // false = passwordless (#348)
  is_active: z.boolean(),
});
export type UserResponse = z.infer<typeof UserResponseSchema>;

// POST /api/v1/users/{id}/password-link 200 body — the RAW token surfaces
// exactly once, here (#348 spec §5); only its SHA-256 digest is stored, so
// no later response can carry it. The frontend assembles the handover URL
// from the page origin ({origin}/password-setup#token=…).
export const PasswordLinkResponseSchema = z.object({
  token: z.string(),
  expires_at: z.string(), // ISO datetime
});
export type PasswordLinkResponse = z.infer<typeof PasswordLinkResponseSchema>;

// ─── Public password setup (#348 spec §5/§6 — the link token is the
// authority; both endpoints are anonymous) ───────────────────────────────────
// Mirrors backend src/schemas/auth.py. The token rides in the URL fragment
// (#token=…), never in server logs / Referer. Error contract: the single
// 422 PASSWORD_LINK_INVALID (one answer for unknown / expired / used /
// inactive — no state enumeration); a weak password answers 422
// PASSWORD_POLICY (the shared single-source hint string).

// POST /auth/password-setup/validate 200 body — the screen chooser: ok=true
// → the password form; the 422 above → «Ссылка недействительна или истекла».
export const PasswordSetupValidateResponseSchema = z.object({
  ok: z.boolean(),
});
export type PasswordSetupValidateResponse = z.infer<typeof PasswordSetupValidateResponseSchema>;

// ─── Delete dry-run dependency tree (§5 — GH #207) ───────────────────────────
// 409 Conflict body of the unified DELETE (no-body dry-run). Counters + sums only,
// never individual rows. Mirrors backend `DependencyNode` (src/domain/deletion.py).

export interface DependencyNode {
  entity: string;
  relation: string;
  count: number;
  allowed_actions: string[]; // [] = blocked (delete impossible — archive instead)
  // rev8 (GH #285): mirrors the matrix's FKDependency.auto — the backend
  // flags server-resolved deps (no user choice) and serializes the field
  // ALWAYS (bool survives exclude_none). The client filters on it (#286).
  auto: boolean;
  message?: string | null;
  cascade_preview?: Record<string, number> | null;
  // Record nodes only (GH #285): id + one-line label of individual rows —
  // `expected` id-sets are snapshotted from these for the execute call.
  items?: { id: string; label: string }[];
}

// ─── Audit log reading API (GH #344, spec §6) ──────────────────────────────
// Read-only shapes mirroring backend src/schemas/audit_log.py: rows are
// written exclusively by the backend accumulator — these describe ONLY the
// two admin GET endpoints. `changes` is the row's canonical
// `{field: [before, after]}` snapshot: string scalars (phone/email already
// masked server-side), bools/numbers/nulls/lists — `unknown` keeps every
// JSON kind the canonical serializer can emit.

export const AuditLogUserRefSchema = z.object({
  id: z.string().nullable(),
  label: z.string().nullable(),
});
export type AuditLogUserRef = z.infer<typeof AuditLogUserRefSchema>;

export const AuditLogResponseSchema = z.object({
  id: z.string(),
  created_at: z.string(), // ISO datetime string
  user: AuditLogUserRefSchema.nullable(),
  // ROLE SNAPSHOT from the journal row — the role at the moment of the
  // action, never the live users.role.
  user_role: z.string(),
  action: z.string(),
  entity: z.string(),
  entity_id: z.string().nullable(),
  entity_label: z.string(),
  changes: z.record(z.string(), z.unknown()).nullable(),
});
export type AuditLogResponse = z.infer<typeof AuditLogResponseSchema>;

export const AuditLogListResponseSchema = paginatedSchema(AuditLogResponseSchema);

export const AuditLogAuthorResponseSchema = z.object({
  user_id: z.string(),
  label: z.string().nullable(),
});
export type AuditLogAuthorResponse = z.infer<typeof AuditLogAuthorResponseSchema>;

// #486 — administrator-only notification delivery journal.
export const NotificationDeliveryStateSchema = z.enum(['sent', 'not_sent', 'unknown', 'in_flight', 'skipped']);
export type NotificationDeliveryState = z.infer<typeof NotificationDeliveryStateSchema>;
// #817 — WHO the delivery is for: `client` rows carry the client's name,
// `master`/`admin` rows the staff card's name (empty when the card is absent).
export const NotificationDeliveryRecipientTypeSchema = z.enum(['client', 'master', 'admin']);
export type NotificationDeliveryRecipientType = z.infer<typeof NotificationDeliveryRecipientTypeSchema>;
export const NotificationDeliveryRecipientSchema = z.object({
  type: NotificationDeliveryRecipientTypeSchema,
  name: z.string(),
}).strict();
export type NotificationDeliveryRecipient = z.infer<typeof NotificationDeliveryRecipientSchema>;
export const NotificationDeliverySchema = z.object({
  id: z.string().uuid(),
  created_at: z.string(),
  event: z.object({ type: z.string(), occurred_at: z.string() }).strict(),
  client: z.object({ id: z.string().uuid(), name: z.string().nullable(), phone: z.string().nullable() }).strict().nullable(),
  recipient: NotificationDeliveryRecipientSchema,
  address: z.string().nullable(),
  channels: z.array(z.string()),
  state: NotificationDeliveryStateSchema,
  skip_reason: z.string().nullable(),
  last_error: z.string().nullable(),
  recipient_status: z.string().nullable(),
  recipient_status_supported: z.boolean(),
  status_observed_at: z.string().nullable(),
  status_source: z.string().nullable(),
  is_legacy: z.boolean(),
}).strict();
export type NotificationDelivery = z.infer<typeof NotificationDeliverySchema>;
export const NotificationDeliveryListSchema = paginatedSchema(NotificationDeliverySchema).strict();
const NotificationAttemptSchema = z.object({
  channel: z.string(), stage: z.string(), outcome: z.string().nullable(),
  error: z.string().nullable(), text: z.string().nullable(), occurred_at: z.string(),
}).strict();
const NotificationChainTaskSchema = z.object({
  id: z.string().uuid(), channel: z.string().nullable(), status: z.string(), created_at: z.string(),
  last_error: z.string().nullable(),
  attempts: z.array(NotificationAttemptSchema),
}).strict();
const NotificationMessageSchema = z.object({
  channel: z.string(), source: z.string(), sent_at: z.string(),
  recipient_status: z.string().nullable(), recipient_status_supported: z.boolean(),
  supported_receipts: z.array(z.string()), status_observed_at: z.string().nullable(),
  status_source: z.string().nullable(),
}).strict();
export const NotificationDeliveryDetailSchema = NotificationDeliverySchema.extend({
  text: z.string().nullable(),
  chain: z.array(NotificationChainTaskSchema),
  messages: z.array(NotificationMessageSchema),
}).strict();
export type NotificationDeliveryDetail = z.infer<typeof NotificationDeliveryDetailSchema>;
export const NotificationResendResponseSchema = z.object({ id: z.string().uuid() }).strict();

// #818 — stop-crane settings: the pause flag AND the queue counter N (the
// «Очистить очередь (N)» button's unit) in one payload; the PATCH answer
// reads the state from the write result (never a re-GET).
export const NotificationSettingsSchema = z.object({
  sending_paused: z.boolean(),
  queue_length: z.number().int().min(0),
}).strict();
export type NotificationSettings = z.infer<typeof NotificationSettingsSchema>;
export const NotificationSettingsWriteBodySchema = z.object({
  sending_paused: z.boolean(),
}).strict();
export type NotificationSettingsWriteBody = z.input<typeof NotificationSettingsWriteBodySchema>;
// #818 — the POST queue-clear answer: the number of deleted stream records.
export const NotificationQueueClearResultSchema = z.object({
  cleared: z.number().int().min(0),
}).strict();
export type NotificationQueueClearResult = z.infer<typeof NotificationQueueClearResultSchema>;

// #817 — template event codes: the legacy shared code plus one per recipient
// role; mirrors backend TemplateEventCode order.
export const NotificationTemplateEventSchema = z.enum(['new_record', 'new_record_client', 'new_record_master', 'new_record_admin']);
export type NotificationTemplateEvent = z.infer<typeof NotificationTemplateEventSchema>;
export const NotificationTemplateSchema = z.object({
  id: z.string().uuid(),
  event_type: NotificationTemplateEventSchema,
  channel: z.literal('telegram').nullable(),
  title: z.string(),
  body: z.string(),
  is_default: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
}).strict();
export type NotificationTemplate = z.infer<typeof NotificationTemplateSchema>;
export const NotificationTemplateListSchema = paginatedSchema(NotificationTemplateSchema).strict();
export const NotificationTemplateInputSchema = z.object({
  event_type: NotificationTemplateEventSchema,
  channel: z.literal('telegram').nullable(),
  title: z.string().min(1).max(255),
  body: z.string().min(1).max(16384),
}).strict();
export type NotificationTemplateInput = z.input<typeof NotificationTemplateInputSchema>;
export const NotificationTemplatePreviewInputSchema = NotificationTemplateInputSchema.omit({ title: true });
export type NotificationTemplatePreviewInput = z.input<typeof NotificationTemplatePreviewInputSchema>;
export const NotificationTemplatePreviewSchema = z.object({ samples: z.array(z.object({
  render_mode: z.enum(['none', 'html']), rendered_text: z.string(),
}).strict()) }).strict();
export type NotificationTemplatePreview = z.infer<typeof NotificationTemplatePreviewSchema>;

// ─── Paginated list envelopes ────────────────────────────────────────────────

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  per_page: number;
}

export function paginatedSchema<T extends z.ZodType>(itemSchema: T) {
  return z.object({
    items: z.array(itemSchema),
    total: z.number(),
    page: z.number(),
    per_page: z.number(),
  });
}

export const StaffListResponseSchema = paginatedSchema(StaffResponseSchema);
export const PositionListResponseSchema = paginatedSchema(PositionResponseSchema);
export const SpecialtyListResponseSchema = paginatedSchema(SpecialtyResponseSchema);
export const MasterViewListResponseSchema = paginatedSchema(MasterViewResponseSchema);
export const LocationListResponseSchema = paginatedSchema(LocationResponseSchema);
export const TagListResponseSchema = paginatedSchema(TagResponseSchema);
export const MaterialListResponseSchema = paginatedSchema(MaterialResponseSchema);
export const ServiceListResponseSchema = paginatedSchema(ServiceResponseSchema);
export const ActivityListResponseSchema = paginatedSchema(ActivityResponseSchema);

export const ActivityPublicListResponseSchema = paginatedSchema(ActivityPublicResponseSchema);
export type ActivityPublicListResponse = z.infer<typeof ActivityPublicListResponseSchema>;
export const PaymentListResponseSchema = paginatedSchema(PaymentResponseSchema);
export const RecordListResponseSchema = paginatedSchema(RecordResponseSchema);
export const RecordViewListResponseSchema = paginatedSchema(RecordViewResponseSchema);
// GH #809: the master data contract lists (see the master-narrow schemas
// above) — paginated by the shared brick.
export const MyMasterActivityListSchema = paginatedSchema(MyMasterActivitySchema);
export type MyMasterActivityList = z.infer<typeof MyMasterActivityListSchema>;
export const MyMasterRecordListSchema = paginatedSchema(MyMasterRecordSummarySchema);
export type MyMasterRecordList = z.infer<typeof MyMasterRecordListSchema>;
export const VisitorListResponseSchema = paginatedSchema(VisitorResponseSchema);
export const ClientListResponseSchema = paginatedSchema(ClientWithStatsSchema);
export const PhotoListResponseSchema = paginatedSchema(PhotoResponseSchema);
export type PhotoListResponse = z.infer<typeof PhotoListResponseSchema>;

export const PhotoPublicListResponseSchema = paginatedSchema(PhotoPublicResponseSchema);
export type PhotoPublicListResponse = z.infer<typeof PhotoPublicListResponseSchema>;

// #601: public location dictionary — BARE array (no envelope, no params).
export const LocationPublicListResponseSchema = z.array(LocationPublicResponseSchema);
export type LocationPublicListResponse = z.infer<typeof LocationPublicListResponseSchema>;

// #606: public masters dictionary — BARE array (no envelope, no params).
export const MasterPublicListResponseSchema = z.array(MasterPublicResponseSchema);
export type MasterPublicListResponse = z.infer<typeof MasterPublicListResponseSchema>;

// #606: public services dictionary — BARE array (no envelope, no params).
export const ServicePublicListResponseSchema = z.array(ServicePublicResponseSchema);
export type ServicePublicListResponse = z.infer<typeof ServicePublicListResponseSchema>;

// GH #513 — the three client-cabinet /my lists (same {items, total, page,
// per_page} envelope; per-endpoint item shapes above).
export const MyRecordListResponseSchema = paginatedSchema(MyRecordItemSchema);
export const MyPhotoListResponseSchema = paginatedSchema(MyPhotoItemSchema);
export const MyPaymentListResponseSchema = paginatedSchema(MyPaymentItemSchema);

// ─── Bare-array /all dictionary responses (GH #205) ─────────────────────────

export const StaffAllResponseSchema = z.array(StaffResponseSchema);
export const PositionAllResponseSchema = z.array(PositionResponseSchema);
export const SpecialtyAllResponseSchema = z.array(SpecialtyResponseSchema);
export const MasterViewAllResponseSchema = z.array(MasterViewResponseSchema);
export const LocationAllResponseSchema = z.array(LocationResponseSchema);
export const ServiceAllResponseSchema = z.array(ServiceResponseSchema);
export const TagAllResponseSchema = z.array(TagResponseSchema);
export const MaterialAllResponseSchema = z.array(MaterialResponseSchema);
