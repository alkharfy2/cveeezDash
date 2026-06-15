// Firestore document -> Airtable field mappers, one per table key.
// Each mapper returns the typed columns; the sync layer adds `firestoreId`
// and `Raw JSON` (full lossless payload) automatically.

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Firestore Timestamp | Date | ISO string | seconds-object -> ISO string | null */
function toIso(v: any): string | null {
  if (!v) return null;
  if (typeof v === 'string') return v;
  if (typeof v?.toDate === 'function') return v.toDate().toISOString();
  if (typeof v?._seconds === 'number') return new Date(v._seconds * 1000).toISOString();
  if (typeof v?.seconds === 'number') return new Date(v.seconds * 1000).toISOString();
  if (v instanceof Date) return v.toISOString();
  return null;
}

const num = (v: any): number | undefined => (typeof v === 'number' ? v : v ? Number(v) || 0 : undefined);
const str = (v: any): string | undefined => (v == null || v === '' ? undefined : String(v));
// URL array -> Airtable attachment value [{url}]; undefined when empty so the
// field is omitted (Airtable rejects an empty attachment array on write).
const attach = (v: any): { url: string }[] | undefined => {
  const arr = Array.isArray(v) ? v.filter((u) => typeof u === 'string' && /^https?:\/\//.test(u)) : [];
  return arr.length ? arr.map((url: string) => ({ url })) : undefined;
};

type Mapper = (d: any) => Record<string, unknown>;

const mappers: Record<string, Mapper> = {
  tasks: (d) => ({
    taskId: str(d.taskId),
    clientName: str(d.clientName),
    clientPhone: str(d.clientPhone),
    clientEmail: str(d.clientEmail),
    clientJobTitle: str(d.clientJobTitle),
    status: str(d.status) || 'new',
    priority: str(d.priority) || 'medium',
    paymentStatus: str(d.paymentStatus) || 'unpaid',
    designerName: str(d.designerName),
    moderatorName: str(d.moderatorName),
    designerId: str(d.designerId),
    moderatorId: str(d.moderatorId),
    financialTotal: num(d.financialTotal),
    financialPaid: num(d.financialPaid),
    financialRemaining: num(d.financialRemaining),
    financialCurrency: str(d.financialCurrency) || 'EGP',
    paymentMethod: str(d.paymentMethod),
    whatsappSource: str(d.whatsappSource),
    createdAt: toIso(d.createdAt),
    dueDate: toIso(d.dueDate),
    completedAt: toIso(d.completedAt),
    updatedAt: toIso(d.updatedAt),
    notes: str(d.notes),
    deliveryLink: str(d.deliveryLink),
    createdBy: str(d.createdBy),
    clientId: str(d.clientId),
    // Ad-campaign attribution (propagated from the CTWA conversation).
    Campaign: str(d.campaign?.campaignName),
    campaignId: str(d.campaign?.campaignId),
    'Ad Set': str(d.campaign?.adsetName),
    Ad: str(d.campaign?.adName),
    // Files: the final deliverable + payment proof as in-grid attachments,
    // plus the payment-verification trio.
    'Delivery Files': attach(d.deliveryUrls),
    'Delivery Link': str(d.deliveryLink),
    'Payment Proof 1': attach(d.payment1Urls),
    'Payment Proof 2': attach(d.payment2Urls),
    paymentVerified: typeof d.paymentVerified === 'boolean' ? d.paymentVerified : undefined,
    paymentVerificationStatus: str(d.paymentVerificationStatus),
    paymentVerifiedAt: toIso(d.paymentVerifiedAt),
  }),
  clients: (d) => ({
    name: str(d.name),
    phone: str(d.phone),
    email: str(d.email),
    jobTitle: str(d.jobTitle),
    totalSpent: num(d.totalSpent),
    tasksCount: num(d.tasksCount),
    createdAt: toIso(d.createdAt),
    // Ad-campaign attribution (from CTWA referral resolution).
    Campaign: str(d.campaign?.campaignName),
    campaignId: str(d.campaign?.campaignId),
    'Ad Set': str(d.campaign?.adsetName),
    Ad: str(d.campaign?.adName),
  }),
  leads: (d) => ({
    name: str(d.name),
    phone: str(d.phone),
    status: str(d.status),
    source: str(d.source),
    createdAt: toIso(d.createdAt),
  }),
  sms_payments: (d) => ({
    amount: num(d.amount),
    senderName: str(d.senderName),
    phone: str(d.phone),
    status: str(d.status),
    matched: Boolean(d.matched || d.matchedTaskId),
    createdAt: toIso(d.createdAt),
  }),
  invoices: (d) => ({
    invoiceNumber: str(d.invoiceNumber),
    clientName: str(d.clientName),
    amount: num(d.amount ?? d.total),
    status: str(d.status),
    createdAt: toIso(d.createdAt),
  }),
  escalations: (d) => ({
    conversationId: str(d.conversationId),
    reason: str(d.reason),
    status: str(d.status),
    priority: str(d.priority),
    createdAt: toIso(d.createdAt),
  }),
  timeEntries: (d) => ({
    userId: str(d.userId),
    userName: str(d.userName),
    date: str(d.date),
    hours: num(d.hours),
    createdAt: toIso(d.createdAt),
  }),
};

/** JSON-safe deep clone that turns Timestamps into ISO strings. */
function jsonSafe(v: any): any {
  if (v == null) return v;
  if (typeof v?.toDate === 'function') return v.toDate().toISOString();
  if (typeof v?._seconds === 'number') return new Date(v._seconds * 1000).toISOString();
  if (Array.isArray(v)) return v.map(jsonSafe);
  if (typeof v === 'object') {
    const o: any = {};
    for (const [k, val] of Object.entries(v)) o[k] = jsonSafe(val);
    return o;
  }
  return v;
}

/** Build the full Airtable field set for a doc: typed cols + id + raw JSON. */
export function mapToAirtable(tableKey: string, firestoreId: string, doc: any): Record<string, unknown> {
  const fn = mappers[tableKey];
  const typed = fn ? fn(doc) : {};
  // Strip undefined so Airtable doesn't reject empty values.
  const fields: Record<string, unknown> = { firestoreId };
  for (const [k, val] of Object.entries(typed)) {
    if (val !== undefined && val !== null) fields[k] = val;
  }
  fields['Raw JSON'] = JSON.stringify(jsonSafe(doc));
  return fields;
}
