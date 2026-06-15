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
  adName?: string;     // the ad's name in Ads Manager
  adsetId?: string;    // the ad set (المجموعة الإعلانية)
  adsetName?: string;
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

  // 1. Graph API first → the FULL hierarchy (ad name → ad set → campaign), so each
  //    client carries exactly which campaign, ad set, and ad they came from.
  const token = process.env.FACEBOOK_ACCESS_TOKEN;
  if (token) {
    try {
      const url = `https://graph.facebook.com/${GRAPH_VERSION}/${encodeURIComponent(adId)}` +
        `?fields=name,adset{id,name},campaign{id,name}&access_token=${encodeURIComponent(token)}`;
      const res = await fetch(url);
      const json = await res.json();
      if (res.ok && !json.error && json.campaign?.id) {
        const info: CampaignInfo = {
          adId,
          adName: json.name ? String(json.name) : undefined,
          adsetId: json.adset?.id ? String(json.adset.id) : undefined,
          adsetName: json.adset?.name ? String(json.adset.name) : undefined,
          campaignId: String(json.campaign.id),
          campaignName: String(json.campaign.name || json.campaign.id),
        };
        cache.set(adId, info);
        return info;
      }
      if ((!res.ok || json.error) && !tokenWarned) {
        console.warn(`[campaign-attribution] Graph API error (${res.status}) — ${json.error?.message || 'unknown'}`);
        tokenWarned = true;
      }
    } catch (e) {
      if (!tokenWarned) { console.warn('[campaign-attribution] resolve failed:', e instanceof Error ? e.message : e); tokenWarned = true; }
    }
  } else if (!tokenWarned) {
    console.warn('[campaign-attribution] FACEBOOK_ACCESS_TOKEN missing — using SEED map only'); tokenWarned = true;
  }

  // 2. SEED_MAP fallback (campaign-only; keeps working when the token is bad).
  const seed = SEED_MAP[adId];
  if (seed) {
    const info: CampaignInfo = { adId, ...seed };
    cache.set(adId, info);
    return info;
  }

  cache.set(adId, null);
  return null;
}
