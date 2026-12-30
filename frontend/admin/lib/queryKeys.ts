// Single source of truth for entity query keys (GH #140, spec §4).
// ORTHOGRAPHY-ONLY: key shapes, raw/domain key-sharing and prefix-invalidation
// semantics MUST NOT change — a different shape breaks dedupe/invalidation.
//
// Hook taxonomy (naming rules — canonical location, ARCHITECTURE.md links here):
//   use<Entity>           domain-selected lookup (archived dropped, domain types)
//   use<Entity>Raw        raw response (archived included), SAME key as lookup
//   use<Entity>Table      factory paged-list state (createPagedListContext)
//   use<Entity>Mutations  mutation family
//   point hooks (useClient, useActivity, …) — single-entity reads
//   useSchedule<Entity>   schedule grid build (GH #267): `* + 'schedule'` key,
//                         status=all response — the pair with the shared key is
//                         for reference consumers, the `+ 'schedule'` variant is
//                         for the grid (archived included).
// `useClients` is PERMANENTLY RESERVED-VACANT (list = useClientsTable).
//
// Raw/lookup hook pairs share a key ⇒ they MUST share staleTime
// (shared-key observers take the most pessimistic value).
// Dictionary staleTime = 1 hour: a load-reduction default only —
// external updates arrive via the SSE invalidation channel (#239),
// and family invalidation rules live in lib/invalidate.ts
// (INVALIDATION_MAP — single source for SSE + own mutations).

export const DICT_STALE_TIME = 60 * 60 * 1000;

export const qk = {
  certificates: ['certificates'] as const,
  certificateRegistry: (number: string, page: number) => ['certificates', 'registry', number, page] as const,
  certificate: (id: string) => ['certificates', 'card', id] as const,
  certificateOperations: (id: string, page: number) => ['certificates', 'operations', id, page] as const,
  certificateSettings: ['certificates', 'settings'] as const,
  recordCertificatePayments: (id: string) => ['payments', 'certificates', id] as const,
  // ── Point keys ──
  client: (id: string) => ['client', id] as const,
  clientRecords: (id: string) => ['records', 'client', id] as const,
  activityRecords: (id: string) => ['records', 'activity', id] as const,
  paymentTotals: (ids: string[]) => ['payments', 'totals', ids] as const,
  activitiesForRecords: (ids: string[]) => ['activities', 'for-records', ids] as const,
  activity: (id: string) => ['activity', id] as const,
  activityRange: (weekStart: string, weekEnd: string) => ['activities', weekStart, weekEnd] as const,
  // GH #809: the master's OWN schedule source — the SAME ['activities']
  // family prefix (SSE invalidation + own mutations reach it unchanged),
  // tagged 'my-master' so the offline persister can pick the MASTER's list
  // queries only (an admin session never persists its schedule).
  activityRangeMaster: (weekStart: string, weekEnd: string) =>
    ['activities', 'my-master', weekStart, weekEnd] as const,
  // #242: CopyLastWeekPopover's source-week fetch. OWN key — the grid's
  // activityRange cache holds plain rows (its queryFn maps the page to
  // items only), so a grid-populated entry would shadow the popup's fetch
  // and lose the capped `total` (spec §6 note). Nested under the
  // ['activities'] family prefix, so invalidation (own mutations + SSE map)
  // still reaches it.
  activityRangeCopySource: (weekStart: string, weekEnd: string) =>
    ['activities', weekStart, weekEnd, 'copy-source'] as const,
  visitors: (clientId: string) => ['visitors', clientId] as const,
  recordPayments: (recordId: string) => ['payments', recordId] as const,
  record: (id: string) => ['record', id] as const,
  // GH #267: schedule grid dictionaries — NESTED under the family prefix, so
  // prefix-invalidation (`['masters']` from lib/invalidate.ts, SSE map) reaches
  // both the reference pair and the schedule build without touching invalidate.ts.
  scheduleMasters: ['masters', 'schedule'] as const,
  scheduleServices: ['services', 'schedule'] as const,
  scheduleLocations: ['locations', 'schedule'] as const,
  // ── List prefixes (factory contexts + invalidation targets) ──
  clients: ['clients'] as const,
  records: ['records'] as const,
  masters: ['masters'] as const,
  // GH #266: the staff directory has its OWN paged-list family (StaffContext,
  // queryKeyPrefix 'staff'). Distinct from `masters` (the read-only acting-master
  // view the schedule filters consume). A staff write invalidates BOTH.
  staff: ['staff'] as const,
  // GH #266: positions dictionary prefix — shared by the /all lookup
  // (hooks/usePositions.ts: StaffModal checkboxes, StaffTable cells) and the
  // paged dictionary screen (contexts/PositionsContext.tsx, T9). NOT in the SSE
  // invalidate map (spec «SSE-сущности»: positions/staff_positions omitted —
  // the frontend mirror has no positions family); own mutations invalidate the
  // prefix directly (hooks/usePositionsMutations.ts).
  positions: ['positions'] as const,
  // GH #599: specialties dictionary prefix — shared by the paged table
  // (contexts/SpecialtiesContext.tsx, the «Направления» tab of /services) and
  // the future /all lookup consumers (Task 8.2/8.3 dropdowns). Same SSE-omission
  // rule as positions: not in the invalidate map, own mutations invalidate the
  // prefix directly (hooks/useSpecialtiesMutations.ts).
  specialties: ['specialties'] as const,
  services: ['services'] as const,
  locations: ['locations'] as const,
  materials: ['materials'] as const,
  tags: ['tags'] as const,
  photos: ['photos'] as const,
  // GH #850: the cashboxes directory family prefix. The paged table
  // (contexts/CashboxesContext.tsx) keys directly under it; the Task 8
  // per-cashbox history (getCashboxOperations) nests under the SAME prefix
  // via `cashboxOperations` below — one prefix invalidation from the own
  // mutations (hooks/useCashboxesMutations.ts) refreshes the directory AND
  // every open history. NOT in lib/invalidate.ts's INVALIDATION_MAP (the
  // positions/specialties SSE-omission rule — own mutations invalidate the
  // prefix directly).
  cashboxes: ['cashboxes'] as const,
  // GH #850 Task 8: the cashbox operation ledger (GET /cashboxes/{id}/operations)
  // — NESTED under the ['cashboxes'] family prefix (the scheduleMasters
  // precedent), so the archive/restore mutations' prefix invalidation keeps
  // the aggregate columns (balance, operations_count) and the open history
  // in sync without touching invalidate.ts.
  cashboxOperations: (id: string) => ['cashboxes', 'operations', id] as const,
  // GH #850 Task 8 dispatch 2: the history-page header source (CURRENT name +
  // live balance_kopecks + operations_count) — GET /cashboxes narrowed by the
  // ?id= set filter (there is no GET /cashboxes/{id} route) with status=all,
  // so archived cashboxes resolve too (their history stays reachable). NESTED
  // under the ['cashboxes'] prefix like cashboxOperations — the manual-ops
  // mutation invalidates the prefix once and refreshes the header, the
  // ledger AND the directory together.
  cashboxCurrent: (id: string) => ['cashboxes', 'current', id] as const,
  // GH #850 Task 9: the payment form's cashbox select source (GET
  // /cashboxes/active — id+name of ACTIVE cashboxes only, admin AND master).
  // NESTED under the ['cashboxes'] prefix like cashboxOperations — the
  // archive/restore mutations' prefix invalidation drops an archived cashbox
  // from the payment select without touching invalidate.ts.
  cashboxesActive: ['cashboxes', 'active'] as const,
  // GH #344 §7: the «Журнал» paged-list family prefix. The journal is
  // append-only and has no invalidation sources of its own (reads age out
  // via the standard staleTime) — own fetches key under this prefix only.
  auditLogs: ['audit-logs'] as const,
  // GH #344 §7: the authors dropdown of the journal filters — a distinct
  // lookup, NOT part of the paged family prefix (it must not be wiped by
  // the list's key dynamics).
  auditLogAuthors: ['audit-logs', 'authors'] as const,
  visitorsList: ['visitors'] as const, // prefix invalidation (useDeleteRecord)
} as const;
