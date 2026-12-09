import { CHANNELS, getChannelById } from '../channel-config';
import { conversationBrand } from '../whatsapp/brand-access';
import { isVisible, type Viewer } from './conversation-access';
import { notesCollection } from './notes-config';
type Row = Record<string, any>;
export interface Customer360Data {
  identity: { available: boolean; name: string; phone: string; brand: string; channel: string; firstContactAt: string | null; source: string | null; campaignName?: string | null; qcScore?: number | null; clientId?: string | null; leadId?: string | null; linkedTaskId?: string | null; vip?: boolean };
  purchases: { available: boolean; reason?: string; totalPaid: number; totalCount: number; items: Array<{ id: string; type: 'task' | 'order' | 'sanad'; date: string | null; title: string; total: number; paid: number; status: string; moderatorName: string; moderatorUid?: string }> };
  history: { available: boolean; reason?: string; conversations: Array<{ id: string; channel: string; phone: string; lastMessageAt: string | null; assignedModeratorName: string }> };
  moderators: { available: boolean; currentOwner: string; count: number; list: string[]; truncated?: boolean };
  notes: { available: boolean; totalCount: number; truncated?: boolean; recent: Array<{ id: string; text: string; author: string; createdAt: string }> };
}
export function iso(v: any): string | null {
  if (!v) return null;
  const d = v.toDate ? v.toDate() : new Date(v.seconds != null || v._seconds != null ? (v.seconds ?? v._seconds) * 1000 : v);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}
// Task services are objects ({ type: Arabic service name, language, … }); legacy rows may hold plain strings.
export function serviceTitle(services: unknown): string {
  const list = Array.isArray(services) ? services : services ? [services] : [];
  return list.map(s => typeof s === 'string' ? s : [(s as Row)?.type, (s as Row)?.language].filter(Boolean).join(' · ')).filter(Boolean).join('، ');
}
export function mergePurchases(tasks: Row[], orders: Row[], sales: Row[] = []): Customer360Data['purchases'] {
  const items = [
    ...tasks.map(t => ({ id: t.id, type: 'task' as const, date: iso(t.createdAt), title: serviceTitle(t.services) || 'مهمة', total: Number(t.financialTotal) || 0, paid: Number(t.financialPaid) || 0, status: t.status || '-', moderatorName: t.moderatorName || t.assignedModeratorName || '-', moderatorUid: t.moderatorId ? String(t.moderatorId) : undefined })),
    ...orders.map(o => ({ id: o.id, type: 'order' as const, date: iso(o.createdAt), title: o.items?.map((i: Row) => i.name || i.title).join(', ') || 'طلب', total: Number(o.total) || 0, paid: (o.payments || []).filter((p: Row) => p.verified).reduce((s: number, p: Row) => s + (Number(p.amount) || 0), 0), status: o.status || '-', moderatorName: o.closerName || '-', moderatorUid: undefined as string | undefined })),
    ...sales.filter(s => Object.hasOwn(s, 'sanad')).map(s => ({ id: s.id, type: 'sanad' as const, date: iso(s.createdAt),
      title: s.packageName || 'اشتراك سند', total: s.paymentStatus === 'paid' ? Number(s.finalAmount) || 0 : 0,
      paid: s.paymentStatus === 'paid' ? Number(s.finalAmount) || 0 : 0, status: s.paymentStatus || '-',
      moderatorName: s.createdByName || '-', moderatorUid: s.createdBy ? String(s.createdBy) : undefined })),
  ].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const unique = items.filter((v, i) => items.findIndex(x => x.id === v.id && x.type === v.type) === i);
  const active = unique.filter(v => v.status !== 'cancelled');
  return { available: true, items: unique, totalPaid: active.reduce((s, v) => s + v.paid, 0), totalCount: active.length };
}
export function humanModerators(messages: Row[]) {
  const names = new Map<string, string>();
  for (const m of messages) {
    const uid = String(m.sentBy || '').trim();
    if (m.direction !== 'outbound' || m.automated || !uid || /^(ai($|[-_])|system$|bot$|auto$|funnel$|campaign$|follow$|customer$|client$|phone$)/i.test(uid)) continue;
    names.set(uid, m.sentByName || m.senderName || names.get(uid) || '');
  }
  return names;
}
export function extractDistinctModerators(messages: Row[], currentOwner: string): Customer360Data['moderators'] {
  const names = humanModerators(messages);
  return { available: true, currentOwner, count: names.size, list: [...names].map(([uid, name]) => name || uid).sort() };
}
export interface QueryDb { collection(name: string): any; getAll(...refs: any[]): Promise<any[]> }
export function phoneQuery(db: QueryDb, collection: string, field: string, variants: string[], cap: 3 | 20) {
  return db.collection(collection).where(field, 'in', variants.slice(0, 10)).limit(cap);
}
export function messageQuery(db: QueryDb, collection: string, id: string, cap: number) {
  return db.collection(collection).where('conversationId', '==', id).orderBy('timestamp', 'desc').limit(Math.max(1, Math.min(60, cap)));
}
export function noteQuery(db: QueryDb, channel: string, id: string, cap: number) {
  return db.collection(notesCollection(channel) + '/' + id + '/notes').orderBy('createdAt', 'desc').limit(Math.max(1, Math.min(50, cap)));
}
export async function buildCustomer360(db: QueryDb, conv: Row, op: Viewer, variants: string[]): Promise<Customer360Data> {
  // Includes auth user and conversation. Failed queries reserve their full allocation.
  let reads = 2;
  const rows = (s: any): Row[] => s.docs.map((d: any) => ({ ...d.data(), id: d.id }));
  const sources = Object.values(CHANNELS);
  const jobs = [conv.clientId ? db.collection('clients').doc(conv.clientId).get() : Promise.resolve(null),
    variants.length ? phoneQuery(db, 'tasks', 'clientPhone', variants, 20).get() : Promise.resolve(null),
    variants.length ? phoneQuery(db, 'orders', 'customer.phone', variants, 20).get() : Promise.resolve(null),
    db.collection('sales').where('conversationId', '==', conv.id).limit(10).get(),
    ...sources.map(cfg => variants.length ? phoneQuery(db, cfg.conversationsCollection, 'clientPhone', variants, 3).get() : Promise.resolve(null))];
  const results = await Promise.allSettled(jobs);
  results.forEach((r, i) => {
    if (i === 0) { if (conv.clientId) reads++; }
    else if (i === 3 || variants.length) reads += r.status === 'fulfilled' ? Math.max(1, r.value.docs.length) : i === 3 ? 10 : i < 3 ? 20 : 3;
  });
  const value = (i: number) => results[i].status === 'fulfilled' ? (results[i] as PromiseFulfilledResult<any>).value : null;
  const client = value(0)?.exists ? value(0).data() : {};
  const purchases = mergePurchases(value(1) ? rows(value(1)) : [], value(2) ? rows(value(2)) : [], value(3) ? rows(value(3)) : []);
  purchases.available = results.slice(1, 4).every(r => r.status === 'fulfilled');
  const history: Customer360Data['history'] = { available: results.slice(4).every(r => r.status === 'fulfilled'), conversations: [] };
  sources.forEach((cfg, i) => { if (value(i + 4)) history.conversations.push(...rows(value(i + 4)).filter(c => !(c.id === conv.id && cfg.id === conv.channel) && isVisible(c, op, cfg.id)).map(c => ({ id: c.id, channel: cfg.id, phone: c.clientPhone || '', lastMessageAt: iso(c.lastMessageAt), assignedModeratorName: c.assignedModeratorName || '-' }))); });
  history.conversations.sort((a, b) => (b.lastMessageAt || '').localeCompare(a.lastMessageAt || ''));
  if (!variants.length) history.reason = 'no_phone';
  const notes: Customer360Data['notes'] = { available: false, totalCount: 0, recent: [] };
  const noteCap = Math.max(1, Math.min(50, 79 - reads - 20));
  try {
    const s = await noteQuery(db, conv.channel, conv.id, noteCap).get(); reads += Math.max(1, s.docs.length);
    const all = rows(s).filter(n => !n.deletedAt);
    notes.available = true; notes.totalCount = all.length; notes.truncated = s.docs.length >= noteCap;
    notes.recent = all.slice(0, 3).map(n => ({ id: n.id, text: n.text || '', author: n.createdByName || '-', createdAt: iso(n.createdAt) || '' }));
  } catch { reads += noteCap; }
  let moderators: Customer360Data['moderators'] = { available: false, currentOwner: conv.assignedModeratorName || 'غير معين', count: 0, list: [] };
  const messageCap = Math.max(1, Math.min(60, 79 - reads - 10));
  try {
    const s = await messageQuery(db, getChannelById(conv.channel)!.messagesCollection, conv.id, messageCap).get();
    const names = humanModerators(rows(s));
    // One capped users read resolves both the repliers without a name and the sellers of the listed tasks.
    const sellers = purchases.items.filter(i => i.moderatorUid && i.moderatorName === '-').map(i => i.moderatorUid!);
    const missing = [...new Set([...[...names].filter(([, n]) => !n).map(([uid]) => uid), ...sellers])].slice(0, 10);
    const resolved = new Map<string, string>();
    try { if (missing.length) (await db.getAll(...missing.map(uid => db.collection('users').doc(uid)))).forEach((d, i) => { if (d.exists) resolved.set(missing[i], d.data().name || d.data().displayName || ''); }); } catch { /* Fall back to uid. */ }
    for (const [uid, n] of resolved) if (n && names.has(uid) && !names.get(uid)) names.set(uid, n);
    for (const item of purchases.items) if (item.moderatorUid && item.moderatorName === '-' && resolved.get(item.moderatorUid)) item.moderatorName = resolved.get(item.moderatorUid)!;
    moderators = { available: true, currentOwner: moderators.currentOwner, count: names.size, list: [...names].map(([uid, n]) => n || uid).sort(), truncated: s.docs.length >= messageCap };
  } catch { /* Section unavailable. */ }
  return { identity: { available: results[0].status === 'fulfilled', name: client.name || conv.clientName || 'عميل', phone: conv.clientPhone || '', brand: conversationBrand(conv.channel, conv.brandId), channel: conv.channel, firstContactAt: iso(conv.createdAt), source: conv.source || null, campaignName: conv.campaignName || null, qcScore: conv.qcScore ?? null, clientId: conv.clientId || null, leadId: conv.id, linkedTaskId: conv.linkedTaskId || purchases.items.find(i => i.type === 'task')?.id || null, vip: Boolean(client.isVip || conv.isVip) }, purchases, history, moderators, notes };
}
export function createCustomer360Cache(now = Date.now) {
  const entries = new Map<string, { expires: number; data: Customer360Data }>();
  return {
    get(key: string) { const v = entries.get(key); if (!v) return undefined; if (v.expires <= now()) { entries.delete(key); return undefined; } return v.data; },
    set(key: string, data: Customer360Data) { entries.delete(key); entries.set(key, { expires: now() + 60_000, data }); if (entries.size > 300) entries.delete(entries.keys().next().value!); },
  };
}
