import { z } from 'zod';
import { api } from './client';

const NumberSchema = z.string().regex(/^[A-Za-z0-9]{6}$/);
const PositiveRubles = z.number().int().positive();
const CertificateSchema = z.object({
  id: z.string(),
  number: NumberSchema,
  nominal_rub: PositiveRubles,
  balance_rub: z.number().int().nonnegative(),
  issued_at: z.string(),
  expires_at: z.string(),
  status: z.enum(['active', 'expired', 'spent']),
});
const OperationSchema = z.object({
  id: z.number().int(),
  kind: z.enum(['issue', 'debit', 'refund']),
  amount_rub: z.number().int(),
  balance_after_rub: z.number().int(),
  operation_at: z.string(),
  actor_id: z.string().nullable(),
  actor_name: z.string().nullish(),
  target_kind: z.string().nullable(),
  target_id: z.string().nullable(),
  record_exists: z.boolean(),
  reversal_of_id: z.number().int().nullable(),
  reversal_page: z.number().int().nullish(),
});
const OfferSchema = z.object({
  id: z.string(),
  nominal_rub: PositiveRubles,
  price_rub: PositiveRubles,
  published: z.boolean(),
});
const SettingsSchema = z.object({
  validity_days: PositiveRubles.nullable(),
  offers: z.array(OfferSchema),
});
const CertificatePaymentSchema = z.object({
  debit_id: z.number().int(),
  amount_rub: PositiveRubles,
  operation_at: z.string(),
  reversed: z.boolean(),
  can_reverse: z.boolean().optional(),
  certificate_id: z.string().optional(),
  certificate_number: NumberSchema.optional(),
});
const PaymentResultSchema = z.object({
  operation_id: z.number().int(),
  balance_rub: z.number().int().nonnegative(),
});
const ManualIssueSchema = z.object({
  request_id: z.string().uuid(),
  number: NumberSchema,
  nominal_rub: PositiveRubles,
  expires_at: z.string(),
  inscription: z.string().optional(),
});
const DebitSchema = z.object({
  request_id: z.string().uuid(),
  certificate_number: NumberSchema,
  amount_rub: PositiveRubles,
});

const envelope = { page: z.number(), per_page: z.number(), total: z.number() };
const base = '/api/v1/certificates';
const recordPaymentsPath = (id: string) => `/api/v1/records/${encodeURIComponent(id)}/certificate-payments`;
const body = (method: 'POST' | 'PATCH', data: unknown) => ({ method, body: JSON.stringify(data) });

export type CertificateCard = z.infer<typeof CertificateSchema>;
export type CertificatePayment = z.infer<typeof CertificatePaymentSchema>;
export type CertificateManualIssue = z.infer<typeof ManualIssueSchema>;

export function listCertificates(number = '', page = 1) {
  const params = new URLSearchParams({ page: String(page) });
  if (number) params.set('number', NumberSchema.parse(number));
  return api(`${base}?${params}`, z.object({ ...envelope, items: z.array(CertificateSchema) }));
}

export function getCertificate(id: string) {
  return api(`${base}/${encodeURIComponent(id)}`, CertificateSchema);
}

export function listCertificateOperations(id: string, page = 1) {
  return api(
    `${base}/${encodeURIComponent(id)}/operations?page=${page}`,
    z.object({ ...envelope, items: z.array(OperationSchema) }),
  );
}

export function suggestCertificateNumber() {
  return api(`${base}/generate-number`, z.object({ number: NumberSchema }), { method: 'POST' });
}

export function issueCertificate(data: CertificateManualIssue) {
  return api(base, CertificateSchema, body('POST', ManualIssueSchema.parse(data)));
}

export function getCertificateSettings() {
  return api(`${base}/settings`, SettingsSchema);
}

export function updateCertificateSettings(validity_days: number | null) {
  return api(`${base}/settings`, SettingsSchema, body('PATCH', { validity_days }));
}

export function publishCertificateOffer(id: string, published: boolean) {
  return api(`${base}/settings/offers/${encodeURIComponent(id)}`, OfferSchema, body('PATCH', { published }));
}

export function getRecordCertificatePayments(id: string) {
  return api(recordPaymentsPath(id), z.array(CertificatePaymentSchema));
}

export function debitRecordCertificate(id: string, data: z.infer<typeof DebitSchema>) {
  return api(recordPaymentsPath(id), PaymentResultSchema, body('POST', DebitSchema.parse(data)));
}

export function reverseRecordCertificate(id: string, debitId: number, request_id: string) {
  return api(`${recordPaymentsPath(id)}/${debitId}/reverse`, PaymentResultSchema, body('POST', { request_id }));
}
