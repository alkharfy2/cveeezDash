import { hashPhone } from './facebook-conversions';
import { getDb } from './whatsapp/db';
import { safeNormalizePhone } from './phone';

const FACEBOOK_GRAPH_URL = 'https://graph.facebook.com';
const FACEBOOK_API_VERSION = 'v25.0';

interface AudienceResult {
  id: string;
}

export async function createCustomAudience(
  name: string,
  description: string
): Promise<AudienceResult | null> {
  const accessToken = process.env.FACEBOOK_ACCESS_TOKEN;
  const adAccountId = process.env.FACEBOOK_AD_ACCOUNT_ID;

  if (!accessToken || !adAccountId) {
    console.error('Facebook Audiences: Missing FACEBOOK_ACCESS_TOKEN or FACEBOOK_AD_ACCOUNT_ID');
    return null;
  }

  try {
    const response = await fetch(
      `${FACEBOOK_GRAPH_URL}/${FACEBOOK_API_VERSION}/${adAccountId}/customaudiences`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          name,
          description,
          subtype: 'CUSTOM',
          customer_file_source: 'USER_PROVIDED_ONLY',
        }),
      }
    );

    const result = await response.json();

    if (!response.ok || result.error) {
      console.error('Facebook create audience error:', result.error || result);
      return null;
    }

    return { id: result.id };
  } catch (error) {
    console.error('Facebook create audience request failed:', error);
    return null;
  }
}

interface AddUsersResult {
  numReceived: number;
  error?: string;
}

export async function addUsersToAudience(
  audienceId: string,
  phones: string[]
): Promise<AddUsersResult> {
  const accessToken = process.env.FACEBOOK_ACCESS_TOKEN;

  if (!accessToken) {
    console.error('Facebook Audiences: Missing FACEBOOK_ACCESS_TOKEN');
    return { numReceived: 0 };
  }

  if (phones.length === 0) {
    return { numReceived: 0 };
  }

  let totalReceived = 0;
  let lastError: string | undefined;

  // Batch: 10,000 max per request
  const BATCH_SIZE = 10000;
  for (let i = 0; i < phones.length; i += BATCH_SIZE) {
    const batch = phones.slice(i, i + BATCH_SIZE);
    const hashedData = batch.map(p => [hashPhone(p)]);

    try {
      const response = await fetch(
        `${FACEBOOK_GRAPH_URL}/${FACEBOOK_API_VERSION}/${audienceId}/users`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${accessToken}`,
          },
          body: JSON.stringify({
            payload: {
              schema: ['PHONE'],
              data: hashedData,
            },
            customer_consent: true,
          }),
        }
      );

      const result = await response.json();

      if (!response.ok || result.error) {
        lastError = result.error?.message || `HTTP ${response.status}`;
        console.error('Facebook add users error:', result.error || result);
        continue;
      }

      totalReceived += result.num_received || batch.length;
    } catch (error) {
      lastError = error instanceof Error ? error.message : 'network error';
      console.error('Facebook add users request failed:', error);
    }
  }

  return { numReceived: totalReceived, error: totalReceived === 0 ? lastError : undefined };
}

export async function removeUsersFromAudience(
  audienceId: string,
  phones: string[]
): Promise<AddUsersResult> {
  const accessToken = process.env.FACEBOOK_ACCESS_TOKEN;

  if (!accessToken || phones.length === 0) {
    return { numReceived: 0 };
  }

  const hashedData = phones.map(p => [hashPhone(p)]);

  try {
    const response = await fetch(
      `${FACEBOOK_GRAPH_URL}/${FACEBOOK_API_VERSION}/${audienceId}/users`,
      {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          payload: {
            schema: ['PHONE'],
            data: hashedData,
          },
        }),
      }
    );

    const result = await response.json();

    if (!response.ok || result.error) {
      console.error('Facebook remove users error:', result.error || result);
      return { numReceived: 0 };
    }

    return { numReceived: result.num_received || phones.length };
  } catch (error) {
    console.error('Facebook remove users request failed:', error);
    return { numReceived: 0 };
  }
}

/** Diagnostic: returns the FACEBOOK_ACCESS_TOKEN's granted scopes (NOT the token
 *  itself) so we can confirm whether `ads_management` is present — required to
 *  upload members to a custom audience (add-users returns #3 capability without it). */
export async function getFacebookTokenInfo(): Promise<Record<string, unknown>> {
  const token = process.env.FACEBOOK_ACCESS_TOKEN;
  if (!token) return { error: 'FACEBOOK_ACCESS_TOKEN missing' };
  try {
    const r = await fetch(
      `${FACEBOOK_GRAPH_URL}/${FACEBOOK_API_VERSION}/debug_token?input_token=${encodeURIComponent(token)}&access_token=${encodeURIComponent(token)}`
    );
    const j = await r.json();
    const d = (j.data || j) as Record<string, unknown>;
    return {
      is_valid: d.is_valid,
      type: d.type,
      app_id: d.app_id,
      application: d.application,
      scopes: d.scopes,
      granular_scopes: d.granular_scopes,
      expires_at: d.expires_at,
      error: (j.error as { message?: string })?.message,
    };
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'request failed' };
  }
}

/** Find a custom audience by exact name, creating it if absent. */
async function findOrCreateAudience(name: string, description: string): Promise<string | null> {
  const accessToken = process.env.FACEBOOK_ACCESS_TOKEN;
  const adAccountId = process.env.FACEBOOK_AD_ACCOUNT_ID;
  if (!accessToken || !adAccountId) {
    console.error('Facebook Audiences: Missing credentials');
    return null;
  }

  let audienceId: string | null = null;
  try {
    const searchResponse = await fetch(
      `${FACEBOOK_GRAPH_URL}/${FACEBOOK_API_VERSION}/${adAccountId}/customaudiences?fields=id,name&access_token=${accessToken}`
    );
    const searchResult = await searchResponse.json();
    if (searchResult.data) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const existing = searchResult.data.find((a: any) => a.name === name);
      if (existing) audienceId = existing.id;
    }
  } catch {
    // Will create new if search fails
  }

  if (!audienceId) {
    const created = await createCustomAudience(name, description);
    if (!created) return null;
    audienceId = created.id;
  }
  return audienceId;
}

const AUDIENCE_NAME = 'CVeeez Purchased Customers';
const AUDIENCE_DESCRIPTION = 'عملاء حصلوا على tag purchased في واتساب CVeeez';

export async function syncPurchasedClientsAudience(): Promise<{
  synced: number;
  audienceId: string | null;
}> {
  // 1. Get all conversations with "purchased" tag from Firestore
  const { getApps } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');

  if (getApps().length === 0) {
    console.error('Firebase Admin not initialized');
    return { synced: 0, audienceId: null };
  }

  const db = getFirestore();
  const snapshot = await db
    .collection('whatsapp_conversations')
    .where('tags', 'array-contains', 'purchased')
    .get();

  const phones: string[] = [];
  snapshot.forEach(doc => {
    const phone = doc.data().clientPhone;
    if (phone) phones.push(phone);
  });

  if (phones.length === 0) {
    return { synced: 0, audienceId: null };
  }

  // 2. Find or create Custom Audience, 3. Upload phones
  const audienceId = await findOrCreateAudience(AUDIENCE_NAME, AUDIENCE_DESCRIPTION);
  if (!audienceId) {
    return { synced: 0, audienceId: null };
  }

  const result = await addUsersToAudience(audienceId, phones);
  return { synced: result.numReceived, audienceId };
}

const VALUE_AUDIENCE_NAME = 'CVeeez Purchasers (Value)';
const VALUE_AUDIENCE_DESCRIPTION = 'مشترو CVeeez مع إجمالي قيمة الشراء — مصدر lookalike قائم على القيمة';

/**
 * Build/refresh a custom audience of CONFIRMED BUYERS (clients with totalSpent>0,
 * 1900+), the seed for a lookalike that finds "people similar to your buyers".
 *
 * Note: we upload PHONE only. Meta's /users endpoint rejects "LTV" in the schema
 * (#100 Raw PII type invalid), so true per-user value can't be sent this way — to
 * make it a VALUE-BASED lookalike (weighted toward your HIGHEST-value buyers),
 * upload a phone+value CSV via Ads Manager, whose UI handles the value format.
 *
 * Uses the app's getDb() (lazily initializes Firebase Admin) so a cold, direct
 * call to the endpoint still works — the raw getApps() check used to bail.
 */
export async function syncPurchaseValueAudience(): Promise<{
  synced: number;
  audienceId: string | null;
  candidates?: number;
  reason?: string;
}> {
  const db = getDb();

  // Lifetime value per customer, keyed by a normalized phone so the same person
  // isn't duplicated across sources/formats. Primary source = `clients.totalSpent`
  // (authoritative LTV — most purchases are recorded there via the "completed"
  // flow, NOT as `sales` rows). Supplement with aggregated `sales` to catch any
  // buyer who has sale rows but no totalSpent yet. Take the max, never sum across
  // sources (totalSpent already includes sales).
  const valueByPhone = new Map<string, number>();
  const setMax = (rawPhone: string | undefined, val: number) => {
    if (!rawPhone || !(val > 0)) return;
    const key = safeNormalizePhone(rawPhone) || rawPhone;
    valueByPhone.set(key, Math.max(valueByPhone.get(key) || 0, val));
  };

  const clientsSnap = await db.collection('clients').get();
  clientsSnap.forEach(doc => {
    const d = doc.data() as { phone?: string; totalSpent?: number };
    if (typeof d.totalSpent === 'number') setMax(d.phone, d.totalSpent);
  });

  const salesSnap = await db.collection('sales').get();
  const saleSum = new Map<string, number>();
  salesSnap.forEach(doc => {
    const d = doc.data() as { clientPhone?: string; finalAmount?: number };
    if (d.clientPhone && typeof d.finalAmount === 'number' && d.finalAmount > 0) {
      const key = safeNormalizePhone(d.clientPhone) || d.clientPhone;
      saleSum.set(key, (saleSum.get(key) || 0) + d.finalAmount);
    }
  });
  saleSum.forEach((val, key) => setMax(key, val));

  const rows = Array.from(valueByPhone.entries()).map(([phone, value]) => ({ phone, value }));
  if (rows.length === 0) {
    return { synced: 0, audienceId: null, candidates: 0, reason: 'no-qualifying-buyers' };
  }

  const audienceId = await findOrCreateAudience(VALUE_AUDIENCE_NAME, VALUE_AUDIENCE_DESCRIPTION);
  if (!audienceId) {
    return { synced: 0, audienceId: null, candidates: rows.length, reason: 'audience-create-failed' };
  }

  // PHONE-only upload (reliable). rows already filtered to payers (value>0).
  const phones = rows.map(r => r.phone);
  const result = await addUsersToAudience(audienceId, phones);
  return {
    synced: result.numReceived,
    audienceId,
    candidates: rows.length,
    reason: result.error ? `upload-error: ${result.error}` : undefined,
  };
}
