// Upsert a single Firestore doc into its Airtable table by firestoreId.
// Safe to call fire-and-forget: never throws (logs instead) so it can never
// block or fail a Firestore write.

import { getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { airtableConfigured, findRecords, createRecords, updateRecords } from './client';
import { TABLE_BY_KEY } from './schema';
import { mapToAirtable } from './mappers';

/** Escape a value for an Airtable filterByFormula string literal. */
function esc(v: string): string {
  return v.replace(/'/g, "\\'");
}

// userId -> display name, cached for the life of the (warm) serverless
// instance. Designers/moderators are a tiny, rarely-changing set, so the
// reconcile cron resolving 150 tasks/run costs at most a handful of reads.
const userNameCache = new Map<string, string>();

async function resolveUserName(
  db: FirebaseFirestore.Firestore,
  userId: string,
): Promise<string | undefined> {
  if (userNameCache.has(userId)) return userNameCache.get(userId) || undefined;
  try {
    const snap = await db.collection('users').doc(userId).get();
    const name = snap.exists ? String(snap.data()?.name || '') : '';
    if (name) userNameCache.set(userId, name);
    return name || undefined;
  } catch {
    return undefined;
  }
}

// Tasks store designerId/moderatorId only; the Airtable mapper expects
// designerName/moderatorName. Resolve them from the users collection so the
// names land in Airtable for every write path (UI, webhook) and for the
// reconcile cron that backfills existing tasks. Requires firebase-admin to
// already be initialized by the caller (all server callers do).
async function enrichTaskNames(doc: Record<string, unknown>): Promise<Record<string, unknown>> {
  const d = doc as { designerId?: string; designerName?: string; moderatorId?: string; moderatorName?: string };
  const needsDesigner = !d.designerName && !!d.designerId;
  const needsModerator = !d.moderatorName && !!d.moderatorId;
  if (!needsDesigner && !needsModerator) return doc;
  if (getApps().length === 0) return doc;

  const db = getFirestore();
  const out = { ...doc } as Record<string, unknown>;
  if (needsDesigner) {
    const name = await resolveUserName(db, d.designerId!);
    if (name) out.designerName = name;
  }
  if (needsModerator) {
    const name = await resolveUserName(db, d.moderatorId!);
    if (name) out.moderatorName = name;
  }
  return out;
}

export async function syncToAirtable(
  tableKey: string,
  firestoreId: string,
  doc: Record<string, unknown>,
): Promise<{ ok: boolean; action?: 'created' | 'updated'; error?: string }> {
  try {
    if (!airtableConfigured()) return { ok: false, error: 'airtable_not_configured' };
    const def = TABLE_BY_KEY[tableKey];
    if (!def) return { ok: false, error: `unknown_table:${tableKey}` };

    const enriched = tableKey === 'tasks' ? await enrichTaskNames(doc) : doc;
    const fields = mapToAirtable(tableKey, firestoreId, enriched);
    const existing = await findRecords(
      def.table,
      `{firestoreId} = '${esc(firestoreId)}'`,
      1,
    );

    if (existing.length > 0) {
      await updateRecords(def.table, [{ id: existing[0].id, fields }]);
      return { ok: true, action: 'updated' };
    }
    await createRecords(def.table, [{ fields }]);
    return { ok: true, action: 'created' };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.error(`[airtable-sync] ${tableKey}/${firestoreId} failed:`, error);
    return { ok: false, error };
  }
}
