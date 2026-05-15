// Upsert a single Firestore doc into its Airtable table by firestoreId.
// Safe to call fire-and-forget: never throws (logs instead) so it can never
// block or fail a Firestore write.

import { airtableConfigured, findRecords, createRecords, updateRecords } from './client';
import { TABLE_BY_KEY } from './schema';
import { mapToAirtable } from './mappers';

/** Escape a value for an Airtable filterByFormula string literal. */
function esc(v: string): string {
  return v.replace(/'/g, "\\'");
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

    const fields = mapToAirtable(tableKey, firestoreId, doc);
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
