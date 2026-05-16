// Resolves a Click-to-WhatsApp ad id -> the Meta campaign that produced the
// lead, so a purchased client can be attributed to its ad campaign.
//
// Resolution order (never throws — attribution must never break the webhook):
//   1. in-memory cache (campaigns change rarely; many leads share one ad)
//   2. SEED_MAP — ad→campaign pairs already resolved via the Meta API,
//      so historical/known ads work even while the prod token is expired
//   3. Graph API with FACEBOOK_ACCESS_TOKEN (for new ads; no-ops if token bad)

export interface CampaignInfo {
  adId: string;
  campaignId: string;
  campaignName: string;
}

// Pre-resolved (Meta API, 2026-05-16). Covers 100% of existing CTWA traffic
// and keeps working regardless of the production token state.
const SEED_MAP: Record<string, Omit<CampaignInfo, 'adId'>> = {
  '120243293785370484': { campaignId: '120243293583710484', campaignName: 'حملة إعلانية جديدة بهدف التفاعل' },
  '120242697763810484': { campaignId: '120242697279950484', campaignName: 'حملة إعلانية جديدة بهدف التفاعل' },
  '120245134397480484': { campaignId: '120245133784600484', campaignName: '3 فيديوهات ب 500 وهوسع ان شاء الله' },
};

const cache = new Map<string, CampaignInfo | null>();
const GRAPH_VERSION = 'v22.0';
let tokenWarned = false;

export async function resolveAdToCampaign(adId: string | null | undefined): Promise<CampaignInfo | null> {
  if (!adId) return null;
  if (cache.has(adId)) return cache.get(adId) ?? null;

  const seed = SEED_MAP[adId];
  if (seed) {
    const info: CampaignInfo = { adId, ...seed };
    cache.set(adId, info);
    return info;
  }

  const token = process.env.FACEBOOK_ACCESS_TOKEN;
  if (!token) {
    if (!tokenWarned) { console.warn('[campaign-attribution] FACEBOOK_ACCESS_TOKEN missing — new ads cannot be resolved'); tokenWarned = true; }
    cache.set(adId, null);
    return null;
  }

  try {
    const url = `https://graph.facebook.com/${GRAPH_VERSION}/${encodeURIComponent(adId)}` +
      `?fields=campaign{id,name}&access_token=${encodeURIComponent(token)}`;
    const res = await fetch(url);
    const json = await res.json();
    if (!res.ok || json.error) {
      if (!tokenWarned) {
        console.warn(`[campaign-attribution] Graph API error (${res.status}) — ${json.error?.message || 'unknown'}`);
        tokenWarned = true;
      }
      cache.set(adId, null); // negative-cache so we don't hammer a bad token
      return null;
    }
    const c = json.campaign;
    if (!c?.id) { cache.set(adId, null); return null; }
    const info: CampaignInfo = { adId, campaignId: String(c.id), campaignName: String(c.name || c.id) };
    cache.set(adId, info);
    return info;
  } catch (e) {
    console.warn('[campaign-attribution] resolve failed:', e instanceof Error ? e.message : e);
    cache.set(adId, null);
    return null;
  }
}
