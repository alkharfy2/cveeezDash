import { hashPhone } from './facebook-conversions';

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
        console.error('Facebook add users error:', result.error || result);
        continue;
      }

      totalReceived += result.num_received || batch.length;
    } catch (error) {
      console.error('Facebook add users request failed:', error);
    }
  }

  return { numReceived: totalReceived };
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

  // 2. Find or create Custom Audience
  const accessToken = process.env.FACEBOOK_ACCESS_TOKEN;
  const adAccountId = process.env.FACEBOOK_AD_ACCOUNT_ID;

  if (!accessToken || !adAccountId) {
    console.error('Facebook Audiences: Missing credentials for sync');
    return { synced: 0, audienceId: null };
  }

  // Try to find existing audience by name
  let audienceId: string | null = null;

  try {
    const searchResponse = await fetch(
      `${FACEBOOK_GRAPH_URL}/${FACEBOOK_API_VERSION}/${adAccountId}/customaudiences?fields=id,name&access_token=${accessToken}`
    );
    const searchResult = await searchResponse.json();

    if (searchResult.data) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const existing = searchResult.data.find((a: any) => a.name === AUDIENCE_NAME);
      if (existing) audienceId = existing.id;
    }
  } catch {
    // Will create new if search fails
  }

  // Create if not found
  if (!audienceId) {
    const created = await createCustomAudience(AUDIENCE_NAME, AUDIENCE_DESCRIPTION);
    if (!created) {
      return { synced: 0, audienceId: null };
    }
    audienceId = created.id;
  }

  // 3. Upload phones
  const result = await addUsersToAudience(audienceId, phones);

  return {
    synced: result.numReceived,
    audienceId,
  };
}
