import { z } from 'zod';

// ─── Master ───────────────────────────────────────────────────────────────

export const MasterSchema = z.object({
  id: z.string(),
  name: z.string(),
  shortName: z.string(),
  color: z.string(),
  specialty: z.string().optional(),
  sortOrder: z.number().optional(),
});

export type Master = z.infer<typeof MasterSchema>;

// ─── Studio / Location ────────────────────────────────────────────────────

export const LocationSchema = z.object({
  id: z.string(),
  title: z.string(),
  kind: z.enum(['studio', 'art_point']).optional(),
  shortTitle: z.string().optional(),
  address: z.string().optional(),
  emoji: z.string().optional(),
  defaultCapacity: z.number().optional(),
  sortOrder: z.number().optional(),
});

export type Location = z.infer<typeof LocationSchema>;

// ─── Tariff ───────────────────────────────────────────────────────────────
// Subset of api-client TariffResponse items (service_id FK dropped deliberately).
export const TariffSchema = z.object({
  id: z.string(),
  title: z.string(),
  price: z.number(),
  description: z.string().nullable(),
  // GH #284: audience marker must survive the edit→PUT round-trip (the backend
  // re-creates tariffs on service update — dropping it silently resets marks).
  audience: z.enum(['kid', 'adult', 'all']),
});
export type Tariff = z.infer<typeof TariffSchema>;

// ─── Service ──────────────────────────────────────────────────────────────

export const ServiceSchema = z.object({
  id: z.string(),
  name: z.string(),
  durationMinutes: z.number().int().min(0),
  minAge: z.string(),
  maxAge: z.string().optional(),
  tariffs: z.array(TariffSchema),
  defaultAdultPrice: z.number().optional(),
  defaultChildPrice: z.number().optional(),
  defaultIndividualPrice: z.number().optional(),
  adultPrice: z.number().optional(),
  childPrice: z.number().optional(),
  individualPrice: z.number().optional(),
  description: z.string().optional(),
});

export type Service = z.infer<typeof ServiceSchema>;

// ─── Client ───────────────────────────────────────────────────────────────

export const ClientSchema = z.object({
  id: z.string(),
  name: z.string(),
  phone: z.string(),
  createdAt: z.string(),
});

export type Client = z.infer<typeof ClientSchema>;

// ─── Visitor ──────────────────────────────────────────────────────────────

export const VisitorSchema = z.object({
  id: z.string(),
  clientId: z.string(),
  name: z.string(),
  age: z.number().optional(),
  isAdult: z.boolean(),
});

export type Visitor = z.infer<typeof VisitorSchema>;

// ─── Visit ────────────────────────────────────────────────────────────────

export const VisitSchema = z.object({
  id: z.string(),
  recordId: z.string(),
  visitorId: z.string(),
  isPrimary: z.boolean(),
  priceCharged: z.number(),
  visited: z.boolean(),
});

export type Visit = z.infer<typeof VisitSchema>;

// ─── StampState ───────────────────────────────────────────────────────────

export const StampStateSchema = z.object({
  masterId: z.string().nullable(),
  serviceId: z.string().nullable(),
  locations: z.set(z.string()),
  ready: z.boolean(),
});

export type StampState = z.infer<typeof StampStateSchema>;

// ─── Filters ──────────────────────────────────────────────────────────────

export const FiltersSchema = z.object({
  locationId: z.string(),
  serviceId: z.string(),
  masterId: z.string(),
  weekStart: z.string(),
});

export type Filters = z.infer<typeof FiltersSchema>;

// ─── Conflict ─────────────────────────────────────────────────────────────

export const ConflictSchema = z.object({
  activityId1: z.string(),
  activityId2: z.string(),
  masterId: z.string(),
  message: z.string(),
});

export type Conflict = z.infer<typeof ConflictSchema>;

// ─── FormatPainterState ───────────────────────────────────────────────────

export const FormatPainterModeSchema = z.enum(['inactive', 'selectSource', 'selectTarget', 'delete']);
export type FormatPainterMode = z.infer<typeof FormatPainterModeSchema>;

export const FormatPainterStateSchema = z.object({
  mode: FormatPainterModeSchema,
  sourceId: z.string().nullable(),
});

export type FormatPainterState = z.infer<typeof FormatPainterStateSchema>;

// ─── ViewMode ─────────────────────────────────────────────────────────────

export const ViewModeSchema = z.enum(['week', 'month', 'day', 'list']);
export type ViewMode = z.infer<typeof ViewModeSchema>;

// ─── Chat Types ───────────────────────────────────────────────────────────

export const ChatMessageSchema = z.object({
  id: z.string(),
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  timestamp: z.string(),
});

export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const ServiceRecommendationSchema = z.object({
  serviceId: z.string(),
  serviceName: z.string(),
  confidence: z.number(),
  reason: z.string(),
});

export type ServiceRecommendation = z.infer<typeof ServiceRecommendationSchema>;

// ─── Booking Context Types ────────────────────────────────────────────────

export const BookingVisitorSchema = z.object({
  tempId: z.string(),
  name: z.string(),
  age: z.union([z.number(), z.literal('')]),
  isAdult: z.boolean(),
  isPrimary: z.boolean(),
  visitorId: z.string().nullable(),
  priceCharged: z.number(),
});

export type BookingVisitor = z.infer<typeof BookingVisitorSchema>;

export const BookingStepSchema = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]);
export type BookingStep = z.infer<typeof BookingStepSchema>;

// ─── Schedule DTOs ─────────────────────────────────────────────────────────

export type { ScheduleDTO, ScheduleAdminDTO } from './schedule';

// ─── Schedule Index ────────────────────────────────────────────────────────

export type { ScheduleIndex } from './schedule-index';
export { buildSchedule, resolveById } from './schedule-index';

// ─── Visit Status (single source of truth) ─────────────────────────────────

export type { VisitStatus, VisitItem } from './visit_status';
export { computeRecordStatus } from './visit_status';
