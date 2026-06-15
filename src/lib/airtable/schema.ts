// Airtable table + field definitions for the Cveeez backup base.
//
// Design: every table carries `firestoreId` (upsert key) + `Raw JSON`
// (full Firestore doc, so the backup is lossless even for fields we don't
// model) + a set of TYPED columns so Airtable's native filtering / views
// work. Tasks is modeled richly (the operational table); the rest carry the
// key business fields plus the raw payload.

export interface FieldDef {
  name: string;
  type: string;
  options?: Record<string, unknown>;
}

export interface TableDef {
  /** Logical key used by the sync layer + migration script. */
  key: string;
  /** Firestore collection name. */
  collection: string;
  /** Airtable table name. */
  table: string;
  fields: FieldDef[];
  /** Filtered grid views to create (name + Airtable filter spec). */
  views?: { name: string; where?: Record<string, unknown> }[];
}

const sel = (choices: string[]) => ({ choices: choices.map(name => ({ name })) });
const isoDate = { dateFormat: { name: 'iso' } };
const RAW: FieldDef = { name: 'Raw JSON', type: 'multilineText' };
const FID: FieldDef = { name: 'firestoreId', type: 'singleLineText' };

export const TABLES: TableDef[] = [
  {
    key: 'tasks',
    collection: 'tasks',
    // Curated/ordered table. Temp name "Tasks ✦" until the user deletes the
    // old xlsx "Tasks" + "Tasks (Cveeez)" tables, then rename this to "Tasks"
    // and update this string.
    table: 'Tasks ✦',
    fields: [
      FID,
      { name: 'taskId', type: 'singleLineText' },
      { name: 'clientName', type: 'singleLineText' },
      { name: 'clientPhone', type: 'singleLineText' },
      { name: 'clientEmail', type: 'singleLineText' },
      { name: 'clientJobTitle', type: 'singleLineText' },
      { name: 'status', type: 'singleSelect', options: sel(['new', 'in_progress', 'submitted', 'to_review', 'done', 'cancelled']) },
      { name: 'priority', type: 'singleSelect', options: sel(['low', 'medium', 'high', 'urgent']) },
      { name: 'paymentStatus', type: 'singleSelect', options: sel(['unpaid', 'partial', 'paid']) },
      { name: 'designerName', type: 'singleLineText' },
      { name: 'moderatorName', type: 'singleLineText' },
      { name: 'designerId', type: 'singleLineText' },
      { name: 'moderatorId', type: 'singleLineText' },
      { name: 'financialTotal', type: 'number', options: { precision: 2 } },
      { name: 'financialPaid', type: 'number', options: { precision: 2 } },
      { name: 'financialRemaining', type: 'number', options: { precision: 2 } },
      { name: 'financialCurrency', type: 'singleLineText' },
      { name: 'paymentMethod', type: 'singleLineText' },
      { name: 'whatsappSource', type: 'singleLineText' },
      { name: 'createdAt', type: 'date', options: isoDate },
      { name: 'dueDate', type: 'date', options: isoDate },
      { name: 'completedAt', type: 'date', options: isoDate },
      { name: 'updatedAt', type: 'date', options: isoDate },
      { name: 'notes', type: 'multilineText' },
      { name: 'deliveryLink', type: 'singleLineText' },
      { name: 'createdBy', type: 'singleLineText' },
      { name: 'clientId', type: 'singleLineText' },
      { name: 'Delivery Files', type: 'multipleAttachments' },
      { name: 'Delivery Link', type: 'url' },
      { name: 'Payment Proof 1', type: 'multipleAttachments' },
      { name: 'Payment Proof 2', type: 'multipleAttachments' },
      { name: 'paymentVerified', type: 'checkbox', options: { icon: 'check', color: 'greenBright' } },
      { name: 'paymentVerificationStatus', type: 'singleLineText' },
      { name: 'paymentVerifiedAt', type: 'date', options: isoDate },
      { name: 'Ad Set', type: 'singleLineText' },
      { name: 'Ad', type: 'singleLineText' },
      RAW,
    ],
    views: [
      { name: 'All Tasks' },
      { name: 'New', where: { status: 'new' } },
      { name: 'In Progress', where: { status: 'in_progress' } },
      { name: 'To Review', where: { status: 'to_review' } },
      { name: 'Done', where: { status: 'done' } },
      { name: 'Cancelled', where: { status: 'cancelled' } },
      { name: 'Urgent', where: { priority: 'urgent' } },
      { name: 'Unpaid', where: { paymentStatus: 'unpaid' } },
      { name: 'Partially Paid', where: { paymentStatus: 'partial' } },
    ],
  },
  {
    key: 'clients',
    collection: 'clients',
    table: 'Clients',
    fields: [
      FID,
      { name: 'name', type: 'singleLineText' },
      { name: 'phone', type: 'singleLineText' },
      { name: 'email', type: 'singleLineText' },
      { name: 'jobTitle', type: 'singleLineText' },
      { name: 'totalSpent', type: 'number', options: { precision: 2 } },
      { name: 'tasksCount', type: 'number', options: { precision: 0 } },
      { name: 'createdAt', type: 'date', options: isoDate },
      { name: 'Ad Set', type: 'singleLineText' },
      { name: 'Ad', type: 'singleLineText' },
      RAW,
    ],
    views: [{ name: 'All Clients' }],
  },
  {
    key: 'leads',
    collection: 'leads',
    table: 'Leads',
    fields: [
      FID,
      { name: 'name', type: 'singleLineText' },
      { name: 'phone', type: 'singleLineText' },
      { name: 'status', type: 'singleSelect', options: sel(['new', 'contacted', 'qualified', 'converted', 'lost']) },
      { name: 'source', type: 'singleLineText' },
      { name: 'createdAt', type: 'date', options: isoDate },
      RAW,
    ],
    views: [{ name: 'All Leads' }],
  },
  {
    key: 'sms_payments',
    collection: 'sms_payments',
    table: 'SMS Payments',
    fields: [
      FID,
      { name: 'amount', type: 'number', options: { precision: 2 } },
      { name: 'senderName', type: 'singleLineText' },
      { name: 'phone', type: 'singleLineText' },
      { name: 'status', type: 'singleLineText' },
      { name: 'matched', type: 'checkbox', options: { icon: 'check', color: 'greenBright' } },
      { name: 'createdAt', type: 'date', options: isoDate },
      RAW,
    ],
    views: [{ name: 'All Payments' }],
  },
  {
    key: 'invoices',
    collection: 'invoices',
    table: 'Invoices',
    fields: [
      FID,
      { name: 'invoiceNumber', type: 'singleLineText' },
      { name: 'clientName', type: 'singleLineText' },
      { name: 'amount', type: 'number', options: { precision: 2 } },
      { name: 'status', type: 'singleLineText' },
      { name: 'createdAt', type: 'date', options: isoDate },
      RAW,
    ],
    views: [{ name: 'All Invoices' }],
  },
  {
    key: 'escalations',
    collection: 'escalations',
    table: 'Escalations',
    fields: [
      FID,
      { name: 'conversationId', type: 'singleLineText' },
      { name: 'reason', type: 'singleLineText' },
      { name: 'status', type: 'singleLineText' },
      { name: 'priority', type: 'singleLineText' },
      { name: 'createdAt', type: 'date', options: isoDate },
      RAW,
    ],
    views: [{ name: 'All Escalations' }],
  },
  {
    key: 'timeEntries',
    collection: 'timeEntries',
    table: 'TimeEntries',
    fields: [
      FID,
      { name: 'userId', type: 'singleLineText' },
      { name: 'userName', type: 'singleLineText' },
      { name: 'date', type: 'singleLineText' },
      { name: 'hours', type: 'number', options: { precision: 2 } },
      { name: 'createdAt', type: 'date', options: isoDate },
      RAW,
    ],
    views: [{ name: 'All Time Entries' }],
  },
];

export const TABLE_BY_KEY: Record<string, TableDef> = Object.fromEntries(
  TABLES.map(t => [t.key, t]),
);
