'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useRef } from 'react';
import {
  ApiError,
  createRecord,
  createClient,
  createVisitor,
  getClientsPaged,
  patchRecord,
  patchActivity,
  createPayment,
  patchPayment as apiPatchPayment,
  deletePayment as apiDeletePayment,
  deleteVisitor as apiDeleteVisitor,
  updateVisitStatus as apiUpdateVisitStatus,
  createVisit,
  patchVisit as apiPatchVisit,
  deleteVisit as apiDeleteVisit,
} from '@memo/api-client';
import type {
  RecordResponse,
  PaymentResponse,
  TariffAudience,
  VisitPatch,
  VisitResponse,
} from '@memo/api-client';
import {
  projectVisitPatch,
  removePayment,
  removeVisit,
  upsertPayment,
  upsertVisit,
} from '@/lib/cache/recordCacheSync';
import { usePendingActions } from '@/contexts/PendingActionsContext';
import { UNDO_WINDOW_MS } from '@/lib/constants';
import { invalidateEntities } from '@/lib/invalidate';
import { qk } from '@/lib/queryKeys';
import { resolveDefaultTariff } from '@/lib/tariff-resolver';
// National-digit phone reduction (spec #221 §3 / #414 §Единая редукция цифр)
// moved to its single TS home — imported here for the save-time check below.
import { toNationalDigits } from '@memo/phone';

interface VisitData {
  visitor_id?: string | null;
  tariff_id?: string | null;
  price: number;
  custom_price?: number | null;
  status?: string;
}

/** Data type accepted by patchRecord — status, comment, custom_price, visits. */
export type RecordPatchData = Partial<
  Pick<RecordResponse, 'status' | 'comment' | 'custom_price'> & {
    visits?: Array<{ visitor_id?: string | null; tariff_id?: string | null; name?: string; age?: number; price: number; custom_price?: number | null; status?: string }>;
  }
>;

/**
 * One issued visit edit (#359, spec §Технические изменения п.2): the request's
 * monotonic per-visit sequence number and its serialized field set.
 */
interface VisitEditRecord {
  seq: number;
  fields: string[];
}

/** Shared non-client fields of a booking submit (GH #221). */
interface CreateRecordBase {
  notify: boolean;
  channel: string;
  seats: number;
  /** #834: the record note typed in the creation form — the backend
   *  RecordCreate has always carried `comment`; normalized (trimmed,
   *  empty → null) in the create body. */
  comment?: string;
  visitors: Array<{ visitor_id?: string; name: string; age?: string; tariffId: string }>;
}

/**
 * Booking submit payload (GH #221, re-based onto the compact by GH #414) —
 * the pick-XOR-phone invariant, encoded:
 * - `kind: 'picked'` — a typeahead suggestion was chosen; `client_id` binds
 *   the record to that client and resolve-or-create is skipped entirely.
 * - `kind: 'unpicked'` — a typed number with NO suggestion picked; `phone`
 *   is the COMPACT «+<код><нац. цифры>» lifted by PhoneInput (GH #414 —
 *   the old #221 visible formatted string no longer reaches the hook) and
 *   `name` names the possibly-created client. The save path resolves by a
 *   fresh full-digits fetch (spec §Поиск и привязка клиента): reduction
 *   equality `toNationalDigits(compact) === toNationalDigits(client.phone)`
 *   binds the existing client, no match creates one WITH THE COMPACT, fetch
 *   failure blocks the save (fail closed — never a silent unchecked create).
 */
export type CreateRecordInput =
  | ({ kind: 'picked'; client_id: string } & CreateRecordBase)
  | ({ kind: 'unpicked'; phone: string; name: string; client_id: null } & CreateRecordBase);

export function useRecordMutations(activityId: string, recordId: string = '') {
  const queryClient = useQueryClient();
  const { enqueuePendingAction } = usePendingActions();

  // ── Targeted invalidations ─────────────────────────────────────────────
  // Per #127 Task 4: do NOT use a 5-key blanket hammer on fine-grained ops.
  // Each invalidate below is paired with a comment naming its reader.

  /** Reader: RecordModal (['record', id]) + ScheduleActivityCard (['records', df, dt]). */
  const invalidateRecordAndLists = useCallback(() => {
    if (recordId) {
      queryClient.invalidateQueries({ queryKey: qk.record(recordId) });
    }
    invalidateEntities(queryClient, ['records']);
  }, [queryClient, recordId]);

  /** Lighter invalidation for ops that only change a single record's canonical store. */
  const invalidateRecord = useCallback(() => {
    if (recordId) {
      queryClient.invalidateQueries({ queryKey: qk.record(recordId) });
    }
  }, [queryClient, recordId]);

  // ── #359 visit edit ledger (spec §Технические изменения п.2) ────────────
  // Per-visit MONOTONIC edit counter. Every outgoing visit PATCH / status
  // request registers its sequence number and its serialized field set
  // BEFORE the API call; a successful response may only project the fields
  // no LATER issued request for the same visit carries — «побеждает
  // последний выпущенный запрос, а не последний прибывший ответ». Projection
  // runs on success only — the error path (toasts/rollback, the anon-row
  // verification GET) is unchanged. The ledger lives per hook instance:
  // every edit surface routes its requests through one instance;
  // cross-instance overlap is an accepted residual window (spec
  // §Допущения и риски) — no extra machinery.
  const visitEdits = useRef(new Map<string, VisitEditRecord[]>());

  /** Register an issued request: next monotonic seq for the visit + its field set. */
  const registerVisitEdit = useCallback((visitId: string, fields: string[]) => {
    const log = visitEdits.current.get(visitId) ?? [];
    const entry = { seq: log.length + 1, fields };
    log.push(entry);
    visitEdits.current.set(visitId, log);
    return entry;
  }, []);

  /**
   * Project a successful response through the recordCacheSync helper,
   * restricted to the fields NOT overridden by a later issued request.
   * The filtered set may be empty — the helper still applies the implicit
   * `updated_at` (spec п.1(б)).
   */
  const projectVisitResponse = useCallback(
    (visitId: string, edit: VisitEditRecord, patch: VisitPatch, response: VisitResponse) => {
      const laterFields = (visitEdits.current.get(visitId) ?? [])
        .filter((e) => e.seq > edit.seq)
        .flatMap((e) => e.fields);
      const guarded: Record<string, unknown> = {};
      for (const field of edit.fields) {
        if (!laterFields.includes(field)) {
          guarded[field] = (patch as Record<string, unknown>)[field];
        }
      }
      projectVisitPatch(queryClient, recordId, visitId, guarded as VisitPatch, response);
    },
    [queryClient, recordId],
  );

  // ── Record-level mutations ─────────────────────────────────────────────

  const createRecordMutation = useCallback(
    async (
      input: CreateRecordInput,
      serviceTariffs: Array<{ id: string; price: number; audience?: TariffAudience }>,
    ) => {
      // 1. Resolve or create client.
      //    GH #221: a picked client binds by id — no lookup, no create.
      //    The unpicked path resolves by a FRESH full-digits fetch (spec
      //    #414 §Поиск и привязка клиента): the reduction of the entered
      //    COMPACT (lifted by PhoneInput) is queried with ?phone=, the
      //    first row whose reduction equals it binds (first-match parity
      //    with the old first-or-404); no match → the client is created
      //    WITH THE COMPACT (storage contract: a changed number saves as
      //    «+<код><нац.>»). A fetch failure propagates — the save is
      //    blocked (fail closed), never a silent create of an unchecked
      //    client.
      let clientId: string;
      const selectedIds = input.visitors.flatMap((v) => v.visitor_id ? [v.visitor_id] : []);
      if (new Set(selectedIds).size !== selectedIds.length) {
        throw new ApiError(0, 'Посетитель уже добавлен в эту запись');
      }
      let createdClientId: string | null = null;
      if (input.kind === 'picked') {
        clientId = input.client_id;
      } else {
        // Defensive String(20) guard (spec #414 §Форматирование, хранение):
        // a compact of a valid list-country number is ≤16 chars, so a value
        // past the clients.phone column limit can only be debris a skipped
        // completeness validator let through — block BEFORE any fetch or
        // create. ApiError carries the message through the standard
        // parseApiError toast pipeline (client-side status 0 — StaffTable
        // precedent).
        if (input.phone.length > 20) {
          throw new ApiError(0, 'Слишком длинный номер телефона — проверьте код страны');
        }
        const national = toNationalDigits(input.phone);
        let clientIdResolved: string | null = null;
        if (national) {
          const { items } = await getClientsPaged({ phone: national, per_page: 10 });
          const exact = items.find((c) => toNationalDigits(c.phone) === national);
          if (exact) clientIdResolved = exact.id;
        }
        if (clientIdResolved !== null) {
          clientId = clientIdResolved;
        } else {
          const created = await createClient({
            name: input.name,
            phone: input.phone,
            channel: input.channel,
          });
          clientId = created.id;
          createdClientId = created.id;
        }
      }

      // Link selected visitors before falling back to creating named visitors.
      const visitData: Array<{ visitorId: string; tariffId?: string }> = [];
      for (const v of input.visitors) {
        if (v.visitor_id) {
          visitData.push({ visitorId: v.visitor_id, tariffId: v.tariffId || undefined });
        } else if (v.name.trim()) {
          const visitor = await createVisitor({
            client_id: clientId,
            name: v.name,
            age: v.age ? Number(v.age) : undefined,
          });
          visitData.push({ visitorId: visitor.id, tariffId: v.tariffId || undefined });
        }
      }

      // 4. Create record — #257 unified visitors model: the unfilled tail is
      //    appended to `visits` as ANONYMOUS visit elements (no visitor_id);
      //    default tariff/price via the single resolver (GH #284 — same rule
      //    as the draft row, the booking form and the stepper). seats =
      //    len(visits) — derived on the backend; no separate counter field.
      //    «Мест» is the TOTAL: named visitors OCCUPY seats, only the
      //    remainder is appended as anonymous guests (owner fix 18.12 —
      //    before, a named visitor + «Мест 1» produced a record of two).
      const seatsDefault = resolveDefaultTariff(serviceTariffs, null);
      const anonymousSeats = Math.max(0, input.seats - visitData.length);
      await createRecord({
        activity_id: activityId,
        client_id: clientId,
        // GH #482 (§3.3): the «отправить оповещение» checkbox state
        // must reach the backend — before, the flag died here (spec §5);
        // RecordCreate declares it, so it belongs in the body verbatim.
        notify: input.notify,
        ...(input.notify && input.channel === 'max' ? { notification_channel: 'max' as const } : {}),
        // #834: the creation-form note — same normalization as the edit
        // path (saveRecord): a trimmed string or null, never ''.
        comment: input.comment?.trim() || null,
        visits: [
          ...visitData.map((vd) => {
            // Lookup tariff price by id; fall back to the resolver default
            const tariff = vd.tariffId
              ? serviceTariffs.find((t) => t.id === vd.tariffId)
              : seatsDefault;
            return {
              visitor_id: vd.visitorId,
              tariff_id: vd.tariffId || undefined,
              price: tariff?.price ?? 0,
            };
          }),
          ...Array.from({ length: anonymousSeats }, () => ({
            // Незаполненный хвост — анонимные визиты: visitor_id отсутствует,
            // тариф/цена дефолтные через резолвер (GH #284); бэкенд резолвит
            // отсутствие как anonymous.
            tariff_id: seatsDefault?.id || undefined,
            price: seatsDefault?.price ?? 0,
          })),
        ],
      });

      // 5. Invalidate readers of the new record
      // Reader: ScheduleActivityCard (['records',df,dt]) + RecordModal (['record',id])
      invalidateRecordAndLists();

      // 6. Staleness fix (#140): if this quick-add CREATED a new client, the
      //    ['clients'] list is now stale — the new client would be invisible in
      //    /clients until the next refetch (≤30s). Invalidate so it appears
      //    immediately. Awaited: the mutation stays pending until the refetch
      //    lands. Skipped on the existing-client reuse path (no new client).
      //    Reader: ClientsPage (['clients'])
      //    JUSTIFIED raw-call deviation from the #239 invalidation map (see
      //    FAMILY RULES header in lib/invalidate.ts): conditional per-hook
      //    extra + needs await (invalidateEntities is void; the awaitable
      //    map variant, invalidateEntitiesAsync, would redundantly refetch
      //    the whole ['records'] family on top of step 5 above).
      if (createdClientId !== null) {
        await queryClient.invalidateQueries({ queryKey: qk.clients });
      }
    },
    [activityId, invalidateRecordAndLists, queryClient],
  );

  const saveRecord = useCallback(
    async (data: {
      activityId?: string;
      activityStart?: string;
      activityServiceId?: string;
      customPrice?: string;
      comment?: string;
      visits: VisitData[];
    }) => {
      if (data.activityId && data.activityStart && data.activityServiceId) {
        await patchActivity(data.activityId, {
          start: data.activityStart,
          service_id: data.activityServiceId,
        });
      }
      await patchRecord(recordId, {
        custom_price: data.customPrice?.trim() ? Number(data.customPrice) : null,
        comment: data.comment || null,
        visits: data.visits,
      });
      // Reader: RecordModal (['record',id]) + ScheduleActivityCard (['records',df,dt])
      invalidateRecordAndLists();
    },
    [recordId, invalidateRecordAndLists],
  );

  const updateRecord = useCallback(
    async (id: string, updates: RecordPatchData): Promise<void> => {
      await patchRecord(id, updates);
      // Reader: RecordModal (['record',id]) + ScheduleActivityCard (['records',df,dt])
      invalidateRecordAndLists();
    },
    [invalidateRecordAndLists],
  );

  const addVisitor = useCallback(
    async (data: { client_id: string; name: string; age?: number }) => {
      return await createVisitor(data);
    },
    [],
  );

  // #324 Task 8: the instant deleteVisitor is REMOVED — visitor deletes go
  // through the entity-level deferred conveyor (hooks/useVisitorsMutations.ts
  // → useDeleteVisitor): dry-run → 409 dialog «Посещения: N будут удалены»
  // → ring; undo = item-level snapshot; invalidation ['records','clients'].
  // The visits-array rewrite below silently cascade-deleted the visits
  // WITHOUT the record recompute — the conveyor's executor now owns that.

  // ── Payment mutations (fine-grained — use cacheSync helpers) ─────────

  const addPayment = useCallback(
    async (amount: number, cashboxId: string, date?: string) => {
      const payment = await createPayment({
        record_id: recordId,
        amount,
        // #850: a payment points at an ACTIVE cashbox — the form's select is
        // the single income source (the legacy `method` is never sent; the
        // contract's «ровно одно из cashbox_id/method» is satisfied by
        // cashbox_id alone).
        cashbox_id: cashboxId,
        ...(date ? { created_at: date } : {}),
      });
      // Optimistic cache update — writes BOTH per-record and global ['payments'].
      // Reader: RecordModal (['payments', recordId]) + future global payments reader (['payments'])
      upsertPayment(queryClient, recordId, payment);
      // Targeted invalidation for the record's visit/visit-cell UI.
      invalidateRecord();
      // R4 (US-4): RecordsTable reads `paid` from the view row — prefix
      // ['records'] invalidation catches all pages/filters so the badge refreshes.
      invalidateEntities(queryClient, ['records']);
      return payment;
    },
    [recordId, queryClient, invalidateRecord],
  );

  /**
   * #850 «Сбои и восстановление»: unknown-outcome recovery refetch. When a
   * payment POST dies at the transport level (timeout / connection loss) the
   * server outcome is unknown — the record's payment list (upsertPayment's
   * reader) is invalidated + refetched (active observers refresh at once) so
   * the UI can offer verification instead of a blind POST repeat.
   */
  const refreshPayments = useCallback(async () => {
    if (recordId) {
      await queryClient.invalidateQueries({ queryKey: qk.recordPayments(recordId) });
    }
  }, [queryClient, recordId]);

  // ── Record-level visit / visitor mutations (non fine-grained) ─────────

  const addVisitorToRecord = useCallback(
    async (data: { name: string; age?: number; price: number }) => {
      const record = await queryClient.fetchQuery({
        queryKey: qk.record(recordId),
        queryFn: () => import('@memo/api-client').then((m) => m.getRecord(recordId)),
      });
      const clientId = record.client_id;
      if (!clientId) throw new Error('Record has no client');

      const visitor = await createVisitor({
        client_id: clientId,
        name: data.name,
        age: data.age,
      });

      const newVisit: VisitData = {
        visitor_id: visitor.id,
        price: data.price,
      };

      await patchRecord(recordId, {
        visits: [...(record.visits as unknown as VisitData[]), newVisit],
      });
      // Reader: RecordModal (['record',id]) + ScheduleActivityCard (['records',df,dt])
      invalidateRecordAndLists();
    },
    [recordId, queryClient, invalidateRecordAndLists],
  );

  const updateVisitStatus = useCallback(
    async (visitId: string, status: string) => {
      // #359: the status mutation registers in the same per-visit ledger as
      // field PATCHes — its serialized body carries exactly one field.
      const edit = registerVisitEdit(visitId, ['status']);
      const visit = await apiUpdateVisitStatus(visitId, status);
      // The mutation's own field, projected from the response, ON TOP of the
      // retained invalidation — the refetch is still needed for the PARENT
      // record's status badge (spec п.2). The body value is nominal: the
      // helper copies VALUES from the response, using only field NAMES here.
      projectVisitResponse(visitId, edit, { status: visit.status } as VisitPatch, visit);
      // Reader: ScheduleActivityCard (['records',df,dt]) + RecordModal (['record',id])
      invalidateRecordAndLists();
    },
    [invalidateRecordAndLists, projectVisitResponse, registerVisitEdit],
  );

  // ── Fine-grained visit mutations (use cacheSync helpers) ─────────────

  const patchVisit = useCallback(
    async (visitId: string, data: VisitPatch) => {
      // #359: fields = keys of the SERIALIZED body — an undefined-valued key
      // never reaches JSON and is not a field (spec п.1(д)).
      const fields = (Object.keys(data) as (keyof VisitPatch)[]).filter(
        (key) => data[key] !== undefined,
      );
      const edit = registerVisitEdit(visitId, fields);
      const visit = await apiPatchVisit(visitId, data);
      // Projection instead of the whole-row overwrite (#359): a concurrent
      // edit of OTHER fields of the same row is never clobbered, and a
      // stale out-of-order response cannot regress a field a later issued
      // request already wrote.
      projectVisitResponse(visitId, edit, data, visit);
      return visit;
    },
    [registerVisitEdit, projectVisitResponse],
  );

  // ── #257 unified visitors model: anonymous seats are visits with visitor_id = null ──

  /**
   * Stepper +1 (US2): append ONE anonymous visit (visitor_id = null) with the
   * service's default tariff (resolved by the caller via resolveDefaultTariff —
   * GH #284, the same rule as the draft row and the booking form). Capacity is
   * enforced by the backend VisitService.
   * Cache shape mirrors `addVisit` minus the createVisitor step.
   */
  const addAnonymousVisit = useCallback(
    async (defaultTariff?: { id: string; price: number }) => {
      const visit = await createVisit({
        record_id: recordId,
        visitor_id: null,
        tariff_id: defaultTariff?.id || undefined,
        price: defaultTariff?.price ?? 0,
      });
      // Optimistic cache update — helper syncs canonical ['record',id] + every ['records',...] list.
      // Reader: ScheduleActivityCard (['records',df,dt]) + RecordModal (['record',id])
      upsertVisit(queryClient, recordId, visit);
      invalidateRecordAndLists();
      return visit;
    },
    [recordId, queryClient, invalidateRecordAndLists],
  );

  /**
   * Stepper conversion (D7/US2): bind an anonymous visit to a NEW visitor via a
   * single point PATCH /visits/{id} {visitor_id} — never a visits-array rewrite
   * (D7: no 409 even at full capacity). Visitor creation mirrors
   * `addVisitorToRecord` (fetchQuery record + client_id guard). On PATCH
   * failure the rollback re-fetches the record first: if the PATCH landed
   * server-side the bound visitor is KEPT (a blind delete would cascade-destroy
   * the visit); otherwise the fresh visitor is deleted (best-effort — never
   * masking the original error).
   */
  const convertAnonymousVisit = useCallback(
    async (
      visitId: string,
      name: string,
      age: number | null,
      // #828: optional tariff/price carried by the add-visitor form — applied
      // in the SAME single point PATCH (one request, one rollback story).
      // Omitted → the body stays { visitor_id } only (existing callers).
      extras?: { tariff_id?: string | null; price?: number; custom_price?: number | null },
    ) => {
      const record = await queryClient.fetchQuery({
        queryKey: qk.record(recordId),
        queryFn: () => import('@memo/api-client').then((m) => m.getRecord(recordId)),
      });
      const clientId = record.client_id;
      if (!clientId) throw new Error('Record has no client');

      const visitor = await createVisitor({ client_id: clientId, name, age: age ?? undefined });
      try {
        const visit = await patchVisit(visitId, {
          visitor_id: visitor.id,
          tariff_id: extras?.tariff_id,
          price: extras?.price,
          ...(extras?.custom_price !== undefined ? { custom_price: extras.custom_price } : {}),
        });
        // Reader: ClientInfoTab visitors list (['visitors', clientId]) — pattern of addVisit.
        queryClient.invalidateQueries({ queryKey: qk.visitors(clientId) });
        return visit;
      } catch (e) {
        // Reconcile before rollback (review fix): a transport error may hide a
        // COMMITTED PATCH — a blind visitor deletion would then trigger the
        // backend cascade (VisitorService._delete_cascade) and destroy the
        // now-linked anonymous visit. The rollback is best-effort: its failure
        // must never mask the original PATCH error, and ['visitors'] must be
        // invalidated either way.
        try {
          const fresh = await queryClient.fetchQuery({
            queryKey: qk.record(recordId),
            queryFn: () => import('@memo/api-client').then((m) => m.getRecord(recordId)),
          });
          const freshVisit = fresh.visits.find((v) => v.id === visitId);
          if (freshVisit && freshVisit.visitor_id === visitor.id) {
            // The PATCH actually landed → conversion succeeded; return the
            // reconciled visit (simplest caller contract: success = bound visit).
            // Reader: ClientInfoTab visitors list — pattern of addVisit.
            queryClient.invalidateQueries({ queryKey: qk.visitors(clientId) });
            return freshVisit;
          }
          // Visit still anonymous (or gone) → the visitor is a safe orphan.
          // #324 family contract: the rollback DELETE carries the mandatory
          // {expected} body — the just-created visitor is visit-less (a
          // leaf), so the body is the leaf-clean snapshot.
          await apiDeleteVisitor(visitor.id, { expected: {} });
        } catch {
          // Swallow rollback failures — the original error below is what the
          // caller must see.
        }
        // Reader: ClientInfoTab visitors list — changed either way (created;
        // possibly deleted by the rollback).
        queryClient.invalidateQueries({ queryKey: qk.visitors(clientId) });
        throw e;
      }
    },
    [recordId, queryClient, patchVisit],
  );

  /**
   * Two-step flow: create the Visitor, then create the Visit referencing it.
   * Returns the saved VisitResponse for replace-in-place UI updates (no blink).
   *
   * #828: a named visitor first FILLS an existing anonymous seat of this
   * record (one point PATCH {visitor_id} — the booked place gets its name,
   * seats do not grow). Only a record with NO anonymous seats grows by one
   * visit. Without this, booking 1 anonymous seat and then naming the
   * visitor produced 2 seats: «именной посетитель и аноним».
   */
  const linkingVisitorIds = useRef(new Set<string>());
  const addVisit = useCallback(
    async (data: { client_id: string; visitor_id?: string; name: string; age?: number; tariff_id?: string | null; price: number; custom_price?: number | null }) => {
      const record = queryClient.getQueryData<RecordResponse>(qk.record(recordId));
      const anonymousVisit = record?.visits.find((v) => !v.visitor_id);
      if (linkingVisitorIds.current.size && !linkingVisitorIds.current.has(data.visitor_id ?? '')) {
        throw new ApiError(0, 'Дождитесь сохранения посетителя и повторите');
      }
      if (data.visitor_id) {
        const visitorId = data.visitor_id;
        const pending = linkingVisitorIds.current;
        if (pending.has(visitorId) || record?.visits.some((visit) => visit.visitor_id === visitorId)) {
          throw new ApiError(0, 'Посетитель уже добавлен в эту запись');
        }
        pending.add(visitorId);
        try {
          const fields = { visitor_id: visitorId, tariff_id: data.tariff_id ?? null, price: data.price, ...(data.custom_price !== undefined ? { custom_price: data.custom_price } : {}) };
          const visit = anonymousVisit
            ? await patchVisit(anonymousVisit.id, fields)
            : await createVisit({ record_id: recordId, ...fields });
          if (!anonymousVisit) upsertVisit(queryClient, recordId, visit);
          invalidateRecordAndLists();
          return visit;
        } finally {
          pending.delete(visitorId);
        }
      }
      if (anonymousVisit) {
        const visit = await convertAnonymousVisit(
          anonymousVisit.id,
          data.name,
          data.age ?? null,
          { tariff_id: data.tariff_id ?? null, price: data.price, ...(data.custom_price !== undefined ? { custom_price: data.custom_price } : {}) },
        );
        // Reader: ScheduleActivityCard (['records',df,dt]) + RecordModal (['record',id])
        // — deterministic refresh alongside the SSE push (the #829 family:
        // the counter must not depend on the push channel alone).
        invalidateRecordAndLists();
        return visit;
      }
      const visitor = await createVisitor({ client_id: data.client_id, name: data.name, age: data.age });
      const visit = await createVisit({
        record_id: recordId,
        visitor_id: visitor.id,
        tariff_id: data.tariff_id ?? null,
        price: data.price,
        ...(data.custom_price !== undefined ? { custom_price: data.custom_price } : {}),
      });
      // Optimistic cache update — helper syncs canonical ['record',id] + every ['records',...] list.
      // Reader: ScheduleActivityCard (['records',df,dt]) + RecordModal (['record',id])
      upsertVisit(queryClient, recordId, visit);
      // Regression fix: invalidate visitors cache using direct client_id
      // Reader: ClientInfoTab visitors list (['visitors', clientId])
      queryClient.invalidateQueries({ queryKey: qk.visitors(data.client_id) });
      // Seats grew server-side — same #829-family refresh as delete below.
      invalidateRecordAndLists();
      return visit;
    },
    [recordId, queryClient, patchVisit, convertAnonymousVisit, invalidateRecordAndLists],
  );

  const patchPayment = useCallback(
    async (paymentId: string, data: { amount?: number; cashbox_id?: string }) => {
      const payment = await apiPatchPayment(paymentId, data);
      // Optimistic cache update via helper — writes BOTH per-record and global ['payments'].
      // Reader: RecordModal (['payments', recordId]) + future global payments reader
      upsertPayment(queryClient, recordId, payment);
      // R4 (US-4): RecordsTable reads `paid` from the view row — prefix
      // ['records'] invalidation catches all pages/filters so the badge refreshes.
      invalidateEntities(queryClient, ['records']);
      return payment;
    },
    [recordId, queryClient],
  );

  // ── Deferred delete with undo (delegate to PendingActions provider) ───

  const deleteVisitDeferred = useCallback(
    async (visitId: string) => {
      // 1. Snapshot the visit from the canonical cache BEFORE removing.
      //    The helper guards `old == null` so we still pass through safely.
      //    #243 S5: the snapshot ALSO captures the row's original index — the
      //    undo must re-insert it at its old position, not at the end.
      const record = queryClient.getQueryData<RecordResponse>(qk.record(recordId));
      const savedVisitIndex = record?.visits.findIndex((v) => v.id === visitId) ?? -1;
      const savedVisit = savedVisitIndex === -1 ? undefined : record?.visits[savedVisitIndex];

      // 2. Optimistically remove from canonical + list caches via helper.
      removeVisit(queryClient, recordId, visitId);

      // 3. Delegate timer+toast to the provider. The provider:
      //    - shows the toast with the undo callback,
      //    - schedules the commit() after 5s,
      //    - cancels both if undo runs first.
      // Bug #2 fix: the action survives modal close because the provider
      // lives at app level.
      enqueuePendingAction({
        id: `delete-visit-${visitId}`,
        kind: 'delete',
        message: 'Удалено. Отменить',
        delayMs: UNDO_WINDOW_MS,
        // Undo: write the snapshotted visit back via the helper — at its
        // ORIGINAL index (#243 S5; negative index → helper appends, add-path
        // semantics). The helper guards `old == null` (spec §7) — if the
        // canonical record was removed, we silently no-op.
        undo: () => {
          if (savedVisit) {
            upsertVisit(queryClient, recordId, savedVisit, {
              atIndex: savedVisitIndex,
            });
          }
        },
        // Commit: call the real API and reconcile (canonical + lists).
        // The provider restores the optimistically removed visit on rejection.
        // #324 family contract: the DELETE carries the mandatory {expected}
        // body; visits are leaves → the clean snapshot {expected: {}}.
        commit: async () => {
          await apiDeleteVisit(visitId, { expected: {} });
          // Targeted reconcile: a failed optimistic remove or stale cache
          // would be re-aligned by re-running the helper.
          removeVisit(queryClient, recordId, visitId);
          // #829: seats shrank server-side — refresh the record AND the
          // schedule counter deterministically (['records'] → ['activities']
          // family). The SSE push stays as the second layer, not the only
          // one: with the push channel down the counter used to freeze.
          invalidateRecordAndLists();
        },
      });
    },
    [recordId, queryClient, enqueuePendingAction, invalidateRecordAndLists],
  );

  const deletePaymentDeferred = useCallback(
    async (paymentId: string) => {
      // 1. Snapshot the payment from BOTH caches BEFORE removing.
      //    #243 S5: per-record and global lists have independent orderings —
      //    each index is captured separately so the undo restores the row in
      //    place in both.
      const savedPayments = queryClient.getQueryData<PaymentResponse[]>(qk.recordPayments(recordId));
      const savedPaymentIndex = savedPayments?.findIndex((p) => p.id === paymentId) ?? -1;
      const savedPayment = savedPaymentIndex === -1 ? undefined : savedPayments?.[savedPaymentIndex];
      const savedGlobalPayments = queryClient.getQueryData<PaymentResponse[]>(['payments']);
      const savedGlobalIndex = savedGlobalPayments?.findIndex((p) => p.id === paymentId) ?? -1;

      // 2. Optimistically remove from BOTH per-record and global ['payments'] via helper.
      removePayment(queryClient, recordId, paymentId);

      // 3. Delegate timer+toast to the provider.
      enqueuePendingAction({
        id: `delete-payment-${paymentId}`,
        kind: 'delete',
        message: 'Удалено. Отменить',
        delayMs: UNDO_WINDOW_MS,
        // Undo: restore the snapshotted payment into BOTH keys at their
        // original positions (#243 S5; negative index → helper appends).
        undo: () => {
          if (savedPayment) {
            upsertPayment(queryClient, recordId, savedPayment, {
              atIndex: savedPaymentIndex,
              globalAtIndex: savedGlobalIndex,
            });
          }
        },
        // Commit: API delete + targeted reconcile of per-record + global ['payments'].
        // Absorbs #130 Bug 2 — old code did not reconcile ['payments'] after API success.
        // #324 family contract: the DELETE carries the mandatory {expected}
        // body; payments are leaves → the clean snapshot {expected: {}}.
        commit: async () => {
          await apiDeletePayment(paymentId, { expected: {} });
          // Targeted reconcile: ensure both caches reflect the deletion even if
          // an external mutation or a stale optimistic state drifted.
          removePayment(queryClient, recordId, paymentId);
          // R4 (US-4): RecordsTable reads `paid` from the view row — invalidate on
          // COMMIT (not on defer) so the badge refreshes once the delete is final.
          invalidateEntities(queryClient, ['records']);
        },
      });
    },
    [recordId, queryClient, enqueuePendingAction],
  );

  return {
    createRecord: createRecordMutation,
    saveRecord,
    updateRecord,
    addVisitor,
    addPayment,
    refreshPayments,
    addVisitorToRecord,
    updateVisitStatus,
    addVisit,
    patchVisit,
    addAnonymousVisit,
    convertAnonymousVisit,
    patchPayment,
    deleteVisitDeferred,
    deletePaymentDeferred,
  };
}
