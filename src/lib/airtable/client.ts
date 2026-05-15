// Low-level Airtable REST client (server-side only).
// Uses a Personal Access Token from AIRTABLE_PAT — never exposed to the browser.
// Handles the 5 req/sec/base rate limit with a simple serialized queue + retry
// on HTTP 429.

const PAT = process.env.AIRTABLE_PAT || '';
const BASE_ID = process.env.AIRTABLE_BASE_ID || '';
const API = 'https://api.airtable.com/v0';
const META = `${API}/meta/bases/${BASE_ID}`;

export function airtableConfigured(): boolean {
  return Boolean(PAT && BASE_ID);
}

// Serialize all calls and pace them at ≤5/sec to respect Airtable's per-base
// rate limit. A shared promise chain keeps concurrent callers in order.
let chain: Promise<unknown> = Promise.resolve();
const MIN_GAP_MS = 220; // ~4.5 req/sec, safely under the 5/sec cap
let lastAt = 0;

async function paced<T>(fn: () => Promise<T>): Promise<T> {
  const run = async (): Promise<T> => {
    const wait = Math.max(0, lastAt + MIN_GAP_MS - Date.now());
    if (wait) await new Promise(r => setTimeout(r, wait));
    lastAt = Date.now();
    return fn();
  };
  const next = chain.then(run, run);
  chain = next.catch(() => {});
  return next as Promise<T>;
}

async function request<T>(url: string, init: RequestInit, attempt = 0): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${PAT}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });
  if (res.status === 429 && attempt < 5) {
    await new Promise(r => setTimeout(r, 1000 * (attempt + 1)));
    return request<T>(url, init, attempt + 1);
  }
  const text = await res.text();
  const body = text ? JSON.parse(text) : {};
  if (!res.ok) {
    throw new Error(`Airtable ${res.status}: ${JSON.stringify(body.error || body)}`);
  }
  return body as T;
}

export interface AirtableRecord {
  id: string;
  fields: Record<string, unknown>;
}

/** List records matching a formula (used for upsert lookups). */
export async function findRecords(
  table: string,
  filterByFormula: string,
  maxRecords = 1,
): Promise<AirtableRecord[]> {
  const params = new URLSearchParams({ filterByFormula, maxRecords: String(maxRecords) });
  const data = await paced(() =>
    request<{ records: AirtableRecord[] }>(`${API}/${BASE_ID}/${encodeURIComponent(table)}?${params}`, { method: 'GET' }),
  );
  return data.records;
}

/** Create up to 10 records in one call (Airtable batch limit). */
export async function createRecords(
  table: string,
  records: { fields: Record<string, unknown> }[],
): Promise<AirtableRecord[]> {
  const out: AirtableRecord[] = [];
  for (let i = 0; i < records.length; i += 10) {
    const chunk = records.slice(i, i + 10);
    const data = await paced(() =>
      request<{ records: AirtableRecord[] }>(`${API}/${BASE_ID}/${encodeURIComponent(table)}`, {
        method: 'POST',
        body: JSON.stringify({ records: chunk, typecast: true }),
      }),
    );
    out.push(...data.records);
  }
  return out;
}

/** Update up to 10 records in one call. */
export async function updateRecords(
  table: string,
  records: { id: string; fields: Record<string, unknown> }[],
): Promise<AirtableRecord[]> {
  const out: AirtableRecord[] = [];
  for (let i = 0; i < records.length; i += 10) {
    const chunk = records.slice(i, i + 10);
    const data = await paced(() =>
      request<{ records: AirtableRecord[] }>(`${API}/${BASE_ID}/${encodeURIComponent(table)}`, {
        method: 'PATCH',
        body: JSON.stringify({ records: chunk, typecast: true }),
      }),
    );
    out.push(...data.records);
  }
  return out;
}

// ---- Metadata API (schema setup) ----

export interface MetaField {
  id: string;
  name: string;
  type: string;
}
export interface MetaTable {
  id: string;
  name: string;
  fields: MetaField[];
  views: { id: string; name: string }[];
}

export async function listTables(): Promise<MetaTable[]> {
  const data = await paced(() => request<{ tables: MetaTable[] }>(`${META}/tables`, { method: 'GET' }));
  return data.tables;
}

export async function createTable(
  name: string,
  fields: { name: string; type: string; options?: Record<string, unknown> }[],
): Promise<MetaTable> {
  return paced(() =>
    request<MetaTable>(`${META}/tables`, {
      method: 'POST',
      body: JSON.stringify({ name, fields }),
    }),
  );
}

export async function createField(
  tableId: string,
  field: { name: string; type: string; options?: Record<string, unknown> },
): Promise<MetaField> {
  return paced(() =>
    request<MetaField>(`${META}/tables/${tableId}/fields`, {
      method: 'POST',
      body: JSON.stringify(field),
    }),
  );
}
