import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { brandMetaCredentials } from './ads-store';

const GRAPH = 'https://graph.facebook.com/v24.0';
const CHUNK = 5000;

export interface AudienceSyncResult { ok: boolean; audienceId?: string; sent?: number; error?: string }
type GraphBody = { id?: string; num_received?: number; error?: { message?: string; code?: number } };

/**
 * Adds the month's hashed phones to the brand's «استبعاد» custom audience in its first ad account (created once,
 * then reused — Meta dedupes repeated rows). Triggered only by the owner's button. Meta's own error text is returned
 * (the usual first one: the Custom Audiences terms were never accepted for that ad account); the token never is.
 */
export async function syncExclusionAudience(db: Firestore, brandId: string, label: string, hashes: string[], fetchImpl: typeof fetch = fetch): Promise<AudienceSyncResult> {
  const creds = await brandMetaCredentials(db, brandId);
  const account = creds?.adAccountIds[0];
  if (!creds || !account) return { ok: false, error: 'احفظ توكن ميتا ورقم حساب الإعلانات في صفحة «إعلانات» الأول' };
  if (!hashes.length) return { ok: false, error: 'مفيش أرقام تتضاف للشهر ده' };
  const clean = (s: string) => s.replaceAll(creds.token, '***').slice(0, 300);
  const call = async (path: string, body: Record<string, unknown>): Promise<GraphBody> => {
    const res = await fetchImpl(GRAPH + '/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, access_token: creds.token }), signal: AbortSignal.timeout(30_000),
    });
    const json = await res.json().catch(() => ({})) as GraphBody;
    if (!res.ok || json.error) throw new Error(clean(String(json.error?.message || 'HTTP ' + res.status)));
    return json;
  };
  const brandRef = db.collection('gateway_brands').doc(brandId);
  try {
    const saved = (await brandRef.get()).data()?.exclusionAudience as { id?: string; accountId?: string } | undefined;
    let audienceId = saved?.accountId === account ? saved.id : undefined;
    if (!audienceId) {
      const created = await call('act_' + account + '/customaudiences', {
        name: 'استبعاد — ' + label + ' (لوحة التحكم)', subtype: 'CUSTOM', customer_file_source: 'USER_PROVIDED_ONLY',
        description: 'خسران + سؤال واحد ومردّش — بيتحدّث من لوحة التحكم. استخدمه «استبعاد» في مجموعات الإعلانات.',
      });
      if (!created.id) throw new Error('ميتا ماردتش برقم الجمهور');
      audienceId = created.id;
    }
    let sent = 0;
    for (let i = 0; i < hashes.length; i += CHUNK) {
      const part = hashes.slice(i, i + CHUNK);
      await call(audienceId + '/users', { payload: { schema: 'PHONE_SHA256', data: part } });
      sent += part.length;
    }
    await brandRef.set({ exclusionAudience: { id: audienceId, accountId: account, lastSyncAt: Timestamp.now(), lastCount: sent } }, { merge: true });
    return { ok: true, audienceId, sent };
  } catch (e) {
    return { ok: false, error: e instanceof Error && e.name === 'TimeoutError' ? 'ميتا ماردتش خلال 30 ثانية' : e instanceof Error ? clean(e.message) : 'تعذر الاتصال بميتا' };
  }
}
