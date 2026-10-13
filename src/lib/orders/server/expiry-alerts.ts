// Morning digest of stock whose expiry is near or past (owner decision 13-Oct: «ويجيلك تنبيه قبل
// الانتهاء بكام يوم»). One bell + push per brand per Cairo day, to admins; the link opens the inventory
// page filtered to those rows. Reads: the templates (one per brand that saved one) plus, per brand with
// an expiry property, the stock rows whose nearest expiry is inside its window — a single-field range
// on `nextExpiry`, so no composite index is needed.
import { Timestamp } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { getAdminUserIds, sendPushToUsers } from '@/lib/push-fcm';
import { businessYmd } from '@/lib/tz';
import { getBrandRegistry } from '../../brands/server';
import { brandAttributesSchema, expiryAttribute } from '../attributes';

const addDays = (ymd: string, days: number) => new Date(Date.parse(ymd + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);

export function expiryDigest(rows: { itemName?: string; itemId: string; options?: { label: string; value: string }[]; nextExpiry: string }[], today: string, days: number) {
  const expired = rows.filter(r => r.nextExpiry < today).length;
  const names = rows.slice(0, 5).map(r => (r.itemName || r.itemId) + (r.options?.length ? ' (' + r.options.map(o => o.value).join(' / ') + ')' : '')).join('، ');
  return `${rows.length} صنف صلاحيته بتخلص خلال ${days} يوم${expired ? ` — منهم ${expired} خلصت فعلاً` : ''}: ${names}${rows.length > 5 ? '…' : ''}`;
}

export async function runInventoryExpiryAlerts(now = Date.now()) {
  const db = getAdminDb();
  const today = businessYmd(now);
  const templates = await db.collection('brand_attributes').get();
  const registry = await getBrandRegistry();
  let alerted = 0, rowsFound = 0;
  for (const doc of templates.docs) {
    const parsed = brandAttributesSchema.safeParse(doc.data());
    if (!parsed.success || !expiryAttribute(parsed.data) || doc.get('lastExpiryAlertYmd') === today) continue;
    const days = parsed.data.expiryAlertDays;
    const snap = await db.collection('inventory').where('nextExpiry', '<=', addDays(today, days)).get();
    const rows = snap.docs.map(d => d.data() as Parameters<typeof expiryDigest>[0][number] & { brandId: string; qty: number }).filter(r => r.brandId === doc.id && r.qty > 0);
    if (!rows.length) continue;
    rows.sort((a, b) => a.nextExpiry.localeCompare(b.nextExpiry));
    rowsFound += rows.length;
    const title = 'صلاحية المخزون — ' + (registry.find(b => b.id === doc.id)?.label || doc.id);
    const body = expiryDigest(rows, today, days);
    const link = `/dashboard/brands/inventory?brand=${encodeURIComponent(doc.id)}&expiring=1`;
    const admins = await getAdminUserIds();
    const at = Timestamp.now();
    await Promise.all([
      ...admins.map(uid => db.collection('notifications').add({ userId: uid, title, message: body, type: 'system', link, isRead: false, createdAt: at })),
      sendPushToUsers({ userIds: [], includeAdmins: true, title, body, link }).catch(e => console.error('[inventory-expiry] push failed', e)),
    ]);
    await doc.ref.update({ lastExpiryAlertYmd: today });
    alerted++;
  }
  return { templates: templates.size, alerted, rows: rowsFound, today };
}
