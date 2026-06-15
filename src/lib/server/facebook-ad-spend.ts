// Server-side Facebook ad spend (RAW total for a date range, no VAT).
// Used by /api/my-earnings as a fallback when the admin hasn't saved the month's
// advertisingCost into salaries/{ym} yet, so the employee's live "نسبتك الان" net
// still deducts ads. Mirrors the Graph call in /api/facebook-ads (no client/DOM).
const FACEBOOK_API_VERSION = 'v24.0';
const FACEBOOK_GRAPH_URL = 'https://graph.facebook.com';

/**
 * Total ad spend (raw EGP, before VAT) between two "YYYY-MM-DD" dates inclusive.
 * Returns null if Facebook is not configured or the call fails (caller falls back to 0).
 */
export async function getAdSpendForRange(startDate: string, endDate: string): Promise<number | null> {
  const accessToken = process.env.FACEBOOK_ACCESS_TOKEN;
  const adAccountId = process.env.FACEBOOK_AD_ACCOUNT_ID;
  if (!accessToken || !adAccountId) return null;

  try {
    const url = new URL(`${FACEBOOK_GRAPH_URL}/${FACEBOOK_API_VERSION}/${adAccountId}/insights`);
    url.searchParams.append('fields', 'spend');
    url.searchParams.append('access_token', accessToken);
    url.searchParams.append('time_range', JSON.stringify({ since: startDate, until: endDate }));

    const res = await fetch(url.toString());
    const data = await res.json();
    if (data.error) return null;
    if (!data.data || data.data.length === 0) return 0;
    return parseFloat(data.data[0].spend) || 0;
  } catch {
    return null;
  }
}
