/** Isolated public/studio + art-point data for issue #865 E2E. */
import { randomUUID } from 'node:crypto';
import { queryDB, queryDBRow } from './db-query';

const esc = (s: string) => s.replace(/'/g, "''");
export const ART_POINT_TITLE = '865-E2E-Арт-поинт';
export const ART_SERVICE_TITLE = '865-E2E-Рисование';
export const ART_ONLINE_TITLE = '865-E2E-Билет на арт-вечер';
export const STUDIO_TITLE = '865-E2E-Студия';

export interface ArtPointsSeed {
  artLocationId: string; studioLocationId: string; hiddenLocationId: string; artServiceId: string;
  studioServiceId: string; artActivityId: string; studioActivityId: string; hiddenActivityId: string;
  groupTariffId: string; individualTariffId: string; date: string;
}

export function seedArtPoints(): ArtPointsSeed {
  const donor = queryDBRow('SELECT master_id FROM activities WHERE is_private = 0 LIMIT 1');
  const specialty = queryDBRow("SELECT id FROM specialties WHERE lower(title) = 'живопись' LIMIT 1")
    ?? queryDBRow('SELECT id FROM specialties LIMIT 1');
  if (!donor || !specialty) throw new Error('[art-points] seed DB lacks activity or specialty');
  const ids = Array.from({ length: 10 }, () => randomUUID());
  const [artLocationId, studioLocationId, hiddenLocationId, artServiceId, studioServiceId, artActivityId, studioActivityId, hiddenActivityId, groupTariffId, individualTariffId] = ids;
  const date = new Date(Date.now() + 24 * 3600_000).toISOString().slice(0, 10);
  const artStamp = `${date} 21:00:00`;
  const studioStamp = `${date} 22:00:00`;
  const now = "datetime('now')";
  for (const [id, title, kind, key, isPublic] of [[artLocationId, ART_POINT_TITLE, 'art_point', 'e2e-865-art', 1], [studioLocationId, STUDIO_TITLE, 'studio', 'e2e-865-studio', 1], [hiddenLocationId, '865-E2E-Марриотт', 'art_point', 'e2e-865-marriott', 0]] as const) {
    queryDB(`INSERT INTO locations (id,title,kind,short_title,address,location_hint,capacity,sort_order,is_active,is_public,created_at,updated_at) VALUES ('${id}','${title}','${kind}','${key}','E2E address','Вход со двора',20,0,1,${isPublic},${now},${now})`);
  }
  for (const [id, title, online] of [[artServiceId, ART_SERVICE_TITLE, ART_ONLINE_TITLE], [studioServiceId, '865-E2E-Студийный урок', '']] as const) {
    queryDB(`INSERT INTO services (id,title,use_online_title,online_title,description,image_url,specialty_id,min_age,max_age,duration,record_info,is_active,is_public,created_at,updated_at) VALUES ('${id}','${title}',${online ? 1 : 0},${online ? `'${online}'` : 'NULL'},'Подробное описание события','/images/card-watercolor.jpg','${esc(String(specialty.id))}',6,NULL,360,'',1,1,${now},${now})`);
  }
  queryDB(`INSERT INTO tariffs (id,service_id,title,description,price,audience,tariff_type,is_active,created_at,updated_at) VALUES ('${groupTariffId}','${artServiceId}','Взрослый длинный тариф на вечер','',2500,'all','group',1,${now},${now}),('${individualTariffId}','${artServiceId}','Индивидуальный', '',9000,'all','individual',1,${now},${now})`);
  for (let n = 2; n <= 8; n++) {
    const id = randomUUID();
    queryDB(`INSERT INTO tariffs (id,service_id,title,description,price,audience,tariff_type,is_active,created_at,updated_at) VALUES ('${id}','${artServiceId}','Формат ${n}: длинное название тарифа для проверки переноса строки на узком мобильном экране','Описание формата',${2500 + n * 100},'all','group',1,${now},${now})`);
  }
  const masterId = esc(String(donor.master_id));
  queryDB(`INSERT INTO activities (id,master_id,service_id,location_id,start,duration,capacity,is_private,created_at,updated_at) VALUES ('${artActivityId}','${masterId}','${artServiceId}','${artLocationId}','${artStamp}',360,0,0,${now},${now}),('${studioActivityId}','${masterId}','${studioServiceId}','${studioLocationId}','${studioStamp}',90,8,0,${now},${now}),('${hiddenActivityId}','${masterId}','${artServiceId}','${hiddenLocationId}','${artStamp}',360,0,0,${now},${now})`);
  return { artLocationId, studioLocationId, hiddenLocationId, artServiceId, studioServiceId, artActivityId, studioActivityId, hiddenActivityId, groupTariffId, individualTariffId, date };
}

export function cleanupArtPoints(s: ArtPointsSeed): void {
  queryDB(`DELETE FROM visits WHERE record_id IN (SELECT id FROM records WHERE activity_id IN ('${s.artActivityId}','${s.studioActivityId}','${s.hiddenActivityId}'))`);
  queryDB(`DELETE FROM records WHERE activity_id IN ('${s.artActivityId}','${s.studioActivityId}','${s.hiddenActivityId}')`);
  queryDB(`DELETE FROM activities WHERE id IN ('${s.artActivityId}','${s.studioActivityId}','${s.hiddenActivityId}')`);
  queryDB(`DELETE FROM tariffs WHERE service_id='${s.artServiceId}'`);
  queryDB(`DELETE FROM services WHERE id IN ('${s.artServiceId}','${s.studioServiceId}')`);
  queryDB(`DELETE FROM locations WHERE id IN ('${s.artLocationId}','${s.studioLocationId}','${s.hiddenLocationId}')`);
}
