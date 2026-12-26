import { test, expect } from './fixtures/test';
import { createTestClient, createTestLocation, createTestService, cleanupRecord, CASHBOX_CARD_ID } from './fixtures/factories';
import { resolveBackendUrl } from './lib/backend-url';

const BACKEND = resolveBackendUrl();

test('#865 US-7 art-point-admin-anonymous-accounting: анонимный визит, тариф, visited и оплата', async ({ request }) => {
  const location = await createTestLocation(request, { title: `865 арт ${Date.now()}`, kind: 'art_point', capacity: 0 });
  const service = await createTestService(request, {
    title: `865 вечер ${Date.now()}`, duration: 240,
    tariffs: [{ title: 'Взрослый', price: 2500, audience: 'all', tariff_type: 'group' }],
  });
  const mastersResponse = await request.get(`${BACKEND}/api/v1/masters`);
  const mastersPayload = await mastersResponse.json();
  const masters = mastersPayload.items ?? mastersPayload;
  const activityResponse = await request.post(`${BACKEND}/api/v1/activities`, { data: {
    master_id: masters[0].id, service_id: service.id, location_id: location.id,
    start: '2030-06-15T20:00:00', duration: 240, capacity: 0, is_private: false,
  } });
  expect(activityResponse.ok()).toBeTruthy();
  const activity = await activityResponse.json();
  const client = await createTestClient(request);
  let recordId = '';
  try {
    const recordResponse = await request.post(`${BACKEND}/api/v1/records`, { data: {
      activity_id: activity.id, client_id: client.id, visits: [{ price: 2500 }],
    } });
    expect(recordResponse.ok()).toBeTruthy();
    const record = await recordResponse.json(); recordId = record.id;
    const recordRead = await request.get(`${BACKEND}/api/v1/records/${recordId}`);
    let details = await recordRead.json();
    expect(details.visits[0].visitor_id).toBeNull();
    const tariff = service.tariffs?.[0];
    expect(tariff?.id).toBeTruthy();
    const visitId = details.visits[0].id;
    const edit = await request.patch(`${BACKEND}/api/v1/visits/${visitId}`, {
      data: { tariff_id: tariff.id, price: tariff.price, status: 'visited' },
    });
    expect(edit.ok()).toBeTruthy();
    details = await (await request.get(`${BACKEND}/api/v1/records/${recordId}`)).json();
    expect(details.visits[0]).toMatchObject({ visitor_id: null, tariff_id: tariff.id, price: 2500, status: 'visited' });
    const paymentResponse = await request.post(`${BACKEND}/api/v1/payments`, { data: {
      record_id: recordId, amount: 2500, cashbox_id: CASHBOX_CARD_ID,
    } });
    expect(paymentResponse.status()).toBe(201);
    expect((await paymentResponse.json()).amount).toBe(2500);
  } finally {
    if (recordId) await cleanupRecord(request, recordId);
    await request.delete(`${BACKEND}/api/v1/clients/${client.id}?dry_run=true`).catch(() => undefined);
    await request.delete(`${BACKEND}/api/v1/activities/${activity.id}?dry_run=true`).catch(() => undefined);
    await request.delete(`${BACKEND}/api/v1/services/${service.id}?dry_run=true`).catch(() => undefined);
    await request.delete(`${BACKEND}/api/v1/locations/${location.id}?dry_run=true`).catch(() => undefined);
  }
});
