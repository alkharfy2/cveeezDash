import type { Firestore } from 'firebase-admin/firestore';
import { normalizeBrandAds } from './ads-config';

const GRAPH = 'https://graph.facebook.com/v24.0';
export interface SpendTotals { spend: number; impressions: number; clicks: number; accountIds: string[]; daily?: { date: string; spend: number }[] }

/**
 * Every ad account saved in the brands' settings, each with that brand's own token (owner decision Oct-12 2026: the
 * accounting, daily-profit and payment pages use the accounts set per brand — the old env account showed 0 since
 * August while the real accounts spent). An account listed under two brands is counted once.
 */
export async function brandAdAccounts(db: Firestore): Promise<{ accountId: string; token: string }[]> {
  const [brands, secrets] = await Promise.all([db.collection('gateway_brands').get(), db.collection('brand_secrets').get()]);
  const tokens = new Map(secrets.docs.map(d => [d.id, d.data().metaAccessToken]));
  const seen = new Map<string, string>();
  for (const b of brands.docs) {
    const token = tokens.get(b.id);
    if (typeof token !== 'string' || !token) continue;
    for (const id of normalizeBrandAds(b.data().ads).meta.adAccountIds) if (!seen.has(id)) seen.set(id, token);
  }
  return [...seen].map(([accountId, token]) => ({ accountId, token }));
}

/** Sums Meta insights over the accounts. Any account failing fails the whole sum — a partial total must never be saved as the month's cost. */
export async function sumAdSpend(accounts: { accountId: string; token: string }[], range: { since: string; until: string } | null, daily: boolean, fetchImpl: typeof fetch = fetch): Promise<SpendTotals> {
  const totals: SpendTotals = { spend: 0, impressions: 0, clicks: 0, accountIds: accounts.map(a => a.accountId) };
  const byDay = new Map<string, number>();
  await Promise.all(accounts.map(async ({ accountId, token }) => {
    const url = new URL(`${GRAPH}/act_${accountId}/insights`);
    url.searchParams.set('fields', 'spend,impressions,clicks,date_start');
    url.searchParams.set('access_token', token);
    if (range) url.searchParams.set('time_range', JSON.stringify(range)); else url.searchParams.set('date_preset', 'today');
    if (daily) url.searchParams.set('time_increment', '1');
    url.searchParams.set('limit', '400');
    const res = await fetchImpl(url.toString(), { signal: AbortSignal.timeout(20_000) });
    const body = await res.json().catch(() => ({})) as { data?: { spend?: string; impressions?: string; clicks?: string; date_start?: string }[]; error?: { message?: string } };
    if (!res.ok || body.error) throw new Error(`حساب ${accountId}: ` + String(body.error?.message || 'HTTP ' + res.status).replaceAll(token, '***').slice(0, 200));
    for (const row of body.data ?? []) {
      const spend = parseFloat(row.spend ?? '') || 0;
      totals.spend += spend;
      totals.impressions += parseInt(row.impressions ?? '') || 0;
      totals.clicks += parseInt(row.clicks ?? '') || 0;
      if (daily && row.date_start) byDay.set(row.date_start, (byDay.get(row.date_start) ?? 0) + spend);
    }
  }));
  totals.spend = Math.round(totals.spend * 100) / 100;
  if (daily) totals.daily = [...byDay].sort(([a], [b]) => a.localeCompare(b)).map(([date, spend]) => ({ date, spend: Math.round(spend * 100) / 100 }));
  return totals;
}
