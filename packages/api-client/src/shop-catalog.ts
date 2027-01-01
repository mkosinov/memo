import { z } from 'zod';
import { api } from './client';

const adminOfferSchema = z.object({
  id: z.string(),
  kind: z.enum(['painting', 'certificate']),
  price_rub: z.number(),
  nominal_rub: z.number().nullable(),
  published: z.boolean(),
  revision: z.number(),
  title: z.string().nullable(),
  materials: z.string().nullable(),
  width_cm: z.string().nullable(),
  height_cm: z.string().nullable(),
  sold: z.boolean().nullable(),
  sale_author_id: z.string().nullable().optional(),
  studio_id: z.string().nullable(),
  studio_title: z.string().nullable(),
  photo_ids: z.array(z.string()),
  exclusion_reason: z.string().nullable(),
});

const paintingSchema = z.object({
  id: z.string(),
  kind: z.literal('painting'),
  price_rub: z.number(),
  details: z.object({
    title: z.string(),
    materials: z.string(),
    width_cm: z.string(),
    height_cm: z.string(),
    sold: z.boolean(),
    studio: z.object({ id: z.string(), title: z.string(), address: z.string().nullable() }),
    photo_urls: z.array(z.string()),
  }),
});

const pageSchema = <T extends z.ZodTypeAny>(item: T) => z.object({
  items: z.array(item), total: z.number(), page: z.number(), per_page: z.number(),
});

export type AdminShopOffer = z.infer<typeof adminOfferSchema>;
export type PaintingOffer = z.infer<typeof paintingSchema>;
export type PaintingPage = z.infer<ReturnType<typeof pageSchema<typeof paintingSchema>>>;
const adminPath = '/api/v1/shop/offers';

export function listAdminShopOffers(page: number, id?: string, signal?: AbortSignal) {
  const params = new URLSearchParams({ page: String(page) });
  if (id) params.set('id', id);
  return api(`${adminPath}?${params}`, pageSchema(adminOfferSchema), { signal, cache: 'no-store' });
}

export function createAdminShopOffer(data: object) {
  return api(adminPath, adminOfferSchema, { method: 'POST', body: JSON.stringify(data) });
}

export function updateAdminShopOffer(id: string, data: object) {
  return api(`${adminPath}/${id}`, adminOfferSchema, { method: 'PATCH', body: JSON.stringify(data) });
}

export function listShopPaintings(materials: string, page: number, signal: AbortSignal) {
  const params = new URLSearchParams({ page: String(page) });
  if (materials) params.set('materials', materials);
  return api(`/api/v1/public/shop/paintings?${params}`, pageSchema(paintingSchema), { signal, cache: 'no-store' });
}
