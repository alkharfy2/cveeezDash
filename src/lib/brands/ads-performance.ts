import type { DocumentData, Firestore } from 'firebase-admin/firestore';
import { Timestamp } from 'firebase-admin/firestore';

/**
 * «أداء الإعلانات» per brand: which ad brought which conversations, how many bought, for how much — and, split by
 * moderator, whether a weak result is the ad's (every moderator converts badly on it) or a moderator's (one converts
 * badly on every ad). Sources: gateway threads carry `adContext.sourceId` (captured since Oct-11 2026), the official
 * line carries `campaign.adId`. Spend comes from Meta per ad when a token is available.
 */
export interface ModeratorCell { uid: string; name: string; conversations: number; buyers: number }
export interface AdRow {
  adId: string; title: string; conversations: number; buyers: number; revenue: number;
  spend: number | null; adName: string | null; campaignName: string | null; moderators: ModeratorCell[];
}
export interface AdsPerformance {
  brandId: string; from: number; to: number; ads: AdRow[]; moderators: ModeratorCell[];
  totals: { conversations: number; buyers: number; revenue: number; spend: number | null };
  spendError: string | null;
  /** Spend is counted from here: never before ad capture started, or cost per conversation would be inflated. */
  spendFrom: number;
}
/**
 * Gateway threads record their ad only since this moment (ad-context.ts went live). Spend before it has no
 * conversations to set against it — counted, it made the first week's cost per conversation look 5× too high.
 */
export const AD_CAPTURE_START = Date.parse('2026-10-11T05:27:00Z');
export type SpendLookup = (adIds: string[], from: number, to: number) => Promise<{ byAd: Map<string, { spend: number; adName?: string; campaignName?: string }>; error: string | null }>;

const ms = (v: unknown): number => typeof v === 'number' ? v
  : v && typeof (v as { toMillis?: unknown }).toMillis === 'function' ? (v as { toMillis(): number }).toMillis() : 0;
const SALE_TAGS = ['purchased', 'completed'];

function ownerOf(c: DocumentData): { uid: string; name: string } {
  const uid = String((c.ownerLocked && c.ownerModerator) || c.assignedModerator || '');
  if (!uid || uid === 'AI') return { uid: uid || 'none', name: uid === 'AI' ? 'الذكاء الاصطناعي' : 'من غير مودريتور' };
  return { uid, name: String((c.ownerLocked && c.ownerModeratorName) || c.assignedModeratorName || uid) };
}

export async function buildAdsPerformance(db: Firestore, brandId: string, from: number, to: number, spendFor?: SpendLookup): Promise<AdsPerformance> {
  const range = (q: FirebaseFirestore.Query, field: string) => q.where(field, '>=', Timestamp.fromMillis(from)).where(field, '<', Timestamp.fromMillis(to)).get();
  const threads: { id: string; adId: string; title: string; c: DocumentData }[] = [];
  const gw = await range(db.collection('gateway_conversations'), 'adContextAt');
  for (const d of gw.docs) {
    const c = d.data();
    const adId = c.adContext?.sourceId;
    if (c.brandId === brandId && adId) threads.push({ id: d.id, adId: String(adId), title: String(c.adContext?.title || ''), c });
  }
  if (brandId === 'cveeez') {
    const off = await range(db.collection('whatsapp_conversations'), 'firstMessageAt');
    for (const d of off.docs) {
      const c = d.data();
      if (c.campaign?.adId) threads.push({ id: d.id, adId: String(c.campaign.adId), title: String(c.campaign.adName || c.campaign.campaignName || ''), c });
    }
  }
  // Money from `sales` (registered sales only), counted from the ad window on.
  const revenue = new Map<string, number>();
  if (threads.length) {
    const ids = new Set(threads.map(t => t.id));
    const sales = await db.collection('sales').where('createdAt', '>=', Timestamp.fromMillis(from)).get();
    for (const s of sales.docs) {
      const x = s.data();
      if (ids.has(String(x.conversationId)) && Number(x.finalAmount) > 0) revenue.set(String(x.conversationId), (revenue.get(String(x.conversationId)) ?? 0) + Number(x.finalAmount));
    }
  }
  const ads = new Map<string, AdRow>();
  const team = new Map<string, ModeratorCell>();
  const cell = (list: Map<string, ModeratorCell>, o: { uid: string; name: string }) => {
    if (!list.has(o.uid)) list.set(o.uid, { ...o, conversations: 0, buyers: 0 });
    return list.get(o.uid)!;
  };
  const perAdTeam = new Map<string, Map<string, ModeratorCell>>();
  for (const t of threads) {
    const row = ads.get(t.adId) ?? { adId: t.adId, title: t.title, conversations: 0, buyers: 0, revenue: 0, spend: null, adName: null, campaignName: null, moderators: [] };
    ads.set(t.adId, row);
    const money = revenue.get(t.id) ?? 0;
    const bought = money > 0 || t.c.ownerLocked === true || (Array.isArray(t.c.tags) && t.c.tags.some((x: string) => SALE_TAGS.includes(x)));
    row.conversations++; row.revenue += money; if (bought) row.buyers++;
    const owner = ownerOf(t.c);
    const mine = perAdTeam.get(t.adId) ?? new Map<string, ModeratorCell>();
    perAdTeam.set(t.adId, mine);
    for (const m of [cell(mine, owner), cell(team, owner)]) { m.conversations++; if (bought) m.buyers++; }
  }
  let spendError: string | null = null;
  const spendFrom = Math.max(from, AD_CAPTURE_START);
  if (ads.size && spendFor) {
    const res = await spendFor([...ads.keys()], spendFrom, to).catch(e => ({ byAd: new Map(), error: e instanceof Error ? e.message : 'تعذر جلب الصرف' }));
    spendError = res.error;
    for (const [id, s] of res.byAd) {
      const row = ads.get(id);
      if (row) { row.spend = s.spend; row.adName = s.adName ?? null; row.campaignName = s.campaignName ?? null; }
    }
  }
  const byConversations = (a: { conversations: number; buyers: number }, b: { conversations: number; buyers: number }) => b.conversations - a.conversations || b.buyers - a.buyers;
  const rows = [...ads.values()].map(r => ({ ...r, moderators: [...(perAdTeam.get(r.adId)?.values() ?? [])].sort(byConversations) })).sort(byConversations);
  const anySpend = rows.some(r => r.spend !== null);
  return {
    brandId, from, to, ads: rows, moderators: [...team.values()].sort(byConversations),
    totals: {
      conversations: rows.reduce((s, r) => s + r.conversations, 0), buyers: rows.reduce((s, r) => s + r.buyers, 0),
      revenue: rows.reduce((s, r) => s + r.revenue, 0), spend: anySpend ? rows.reduce((s, r) => s + (r.spend ?? 0), 0) : null,
    },
    spendError,
    spendFrom,
  };
}

/** Meta spend per ad (read-only insights). `token` = the brand's own, or the global one for cveeez. */
export function metaSpendLookup(token: string, fetchImpl: typeof fetch = fetch): SpendLookup {
  const day = (t: number) => new Date(t + 2 * 3_600_000).toISOString().slice(0, 10);
  return async (adIds, from, to) => {
    const byAd = new Map<string, { spend: number; adName?: string; campaignName?: string }>();
    let error: string | null = null;
    await Promise.all(adIds.slice(0, 50).map(async id => {
      const url = `https://graph.facebook.com/v24.0/${encodeURIComponent(id)}/insights?fields=spend,ad_name,campaign_name`
        + `&time_range=${encodeURIComponent(JSON.stringify({ since: day(from), until: day(to - 1) }))}&access_token=${encodeURIComponent(token)}`;
      try {
        const res = await fetchImpl(url, { signal: AbortSignal.timeout(15_000) });
        const body = await res.json().catch(() => ({})) as { data?: { spend?: string; ad_name?: string; campaign_name?: string }[]; error?: { message?: string } };
        if (!res.ok || body.error) { error = String(body.error?.message || 'HTTP ' + res.status).replaceAll(token, '***').slice(0, 200); return; }
        const r = body.data?.[0];
        byAd.set(id, { spend: Number(r?.spend) || 0, adName: r?.ad_name, campaignName: r?.campaign_name });
      } catch { error = 'ميتا ماردتش'; }
    }));
    return { byAd, error };
  };
}
