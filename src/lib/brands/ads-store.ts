import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { randomUUID } from 'crypto';
import { z } from 'zod';
import { hashData, sendConversionEvent } from '../facebook-conversions';
import { brandAdsSchema, normalizeBrandAds, tokenSchema, type BrandAds, type TokenStatus } from './ads-config';
import { brandIdSchema } from './mutations';

/** Server-only secrets per brand. Firestore rules deny every client read and write on this collection. */
export const BRAND_SECRETS = 'brand_secrets';
const GRAPH = 'https://graph.facebook.com/v24.0';
type Actor = { uid: string; role: string; name?: string };
type Deps = { db: Firestore; brandExists: (id: string) => Promise<boolean> };

function adminOnly(actor: Actor) {
  if (actor.role !== 'admin') throw new RangeError('إعدادات الإعلانات للمدير فقط');
}
async function brandRef(deps: Deps, rawId: string) {
  const id = brandIdSchema.parse(rawId);
  if (!(await deps.brandExists(id))) throw new RangeError('البراند غير موجود');
  return id;
}
function statusOf(secret: FirebaseFirestore.DocumentData | undefined): TokenStatus {
  const token = typeof secret?.metaAccessToken === 'string' ? secret.metaAccessToken : '';
  return { set: !!token, last4: token ? token.slice(-4) : null, updatedAt: secret?.updatedAt?.toDate?.().toISOString() ?? null };
}

/** The settings screen's view: the non-secret config plus whether a token is saved — never the token. */
export async function readBrandAds(deps: Deps, actor: Actor, rawId: string): Promise<{ ads: BrandAds; token: TokenStatus }> {
  adminOnly(actor);
  const id = await brandRef(deps, rawId);
  const [brand, secret] = await Promise.all([deps.db.collection('gateway_brands').doc(id).get(), deps.db.collection(BRAND_SECRETS).doc(id).get()]);
  return { ads: normalizeBrandAds(brand.data()?.ads), token: statusOf(secret.data()) };
}

export async function saveBrandAds(deps: Deps, actor: Actor, rawId: string, raw: unknown) {
  adminOnly(actor);
  const id = await brandRef(deps, rawId);
  const ads = brandAdsSchema.parse(raw);
  const now = Timestamp.now();
  const batch = deps.db.batch();
  batch.set(deps.db.collection('gateway_brands').doc(id), { ads, adsUpdatedAt: now, adsUpdatedBy: actor.uid }, { merge: true });
  batch.create(deps.db.collection('audit_log').doc(), { action: 'brands.ads.save', actorUid: actor.uid, actorName: actor.name ?? null, targetCollection: 'gateway_brands', targetId: id, after: ads, at: now });
  await batch.commit();
  return { ok: true, ads };
}

/** Replaces the brand's Meta token. The audit row records that it changed and its last 4 characters — never the value. */
export async function setBrandMetaToken(deps: Deps, actor: Actor, rawId: string, rawToken: unknown) {
  adminOnly(actor);
  const id = await brandRef(deps, rawId);
  const token = tokenSchema.parse(rawToken);
  const now = Timestamp.now();
  const batch = deps.db.batch();
  batch.set(deps.db.collection(BRAND_SECRETS).doc(id), { metaAccessToken: token, updatedAt: now, updatedBy: actor.uid }, { merge: true });
  batch.create(deps.db.collection('audit_log').doc(), { action: 'brands.ads.token_set', actorUid: actor.uid, actorName: actor.name ?? null, targetCollection: BRAND_SECRETS, targetId: id, after: { last4: token.slice(-4) }, at: now });
  await batch.commit();
  return { ok: true, token: { set: true, last4: token.slice(-4), updatedAt: now.toDate().toISOString() } satisfies TokenStatus };
}

export async function clearBrandMetaToken(deps: Deps, actor: Actor, rawId: string) {
  adminOnly(actor);
  const id = await brandRef(deps, rawId);
  const now = Timestamp.now();
  const batch = deps.db.batch();
  batch.set(deps.db.collection(BRAND_SECRETS).doc(id), { metaAccessToken: null, updatedAt: now, updatedBy: actor.uid }, { merge: true });
  batch.create(deps.db.collection('audit_log').doc(), { action: 'brands.ads.token_cleared', actorUid: actor.uid, actorName: actor.name ?? null, targetCollection: BRAND_SECRETS, targetId: id, at: now });
  await batch.commit();
  return { ok: true, token: { set: false, last4: null, updatedAt: now.toDate().toISOString() } satisfies TokenStatus };
}

/** Server-side use only (Conversions API, ad spend). Null when the brand has no token saved. */
export async function brandMetaCredentials(db: Firestore, brandId: string): Promise<{ token: string; pixelId: string; adAccountIds: string[]; events: BrandAds['events'] } | null> {
  const [brand, secret] = await Promise.all([db.collection('gateway_brands').doc(brandId).get(), db.collection(BRAND_SECRETS).doc(brandId).get()]);
  const token = secret.data()?.metaAccessToken;
  if (typeof token !== 'string' || !token) return null;
  const ads = normalizeBrandAds(brand.data()?.ads);
  return { token, pixelId: ads.meta.pixelId, adAccountIds: ads.meta.adAccountIds, events: ads.events };
}

export type CheckResult = { kind: 'account' | 'pixel'; id: string; ok: boolean; name?: string; detail?: string; error?: string };
/**
 * «اختبار الاتصال»: asks Meta for each ad account's and the pixel's name with the brand's token, so the owner sees at
 * once whether the IDs and the token match. Read-only calls; Meta's error text is shown, the token never is.
 */
export async function testBrandMeta(deps: Deps, actor: Actor, rawId: string, fetchImpl: typeof fetch = fetch): Promise<{ tokenSet: boolean; checks: CheckResult[] }> {
  adminOnly(actor);
  const id = await brandRef(deps, rawId);
  const creds = await brandMetaCredentials(deps.db, id);
  const ads = normalizeBrandAds((await deps.db.collection('gateway_brands').doc(id).get()).data()?.ads);
  if (!creds) return { tokenSet: false, checks: [] };
  const ask = async (kind: CheckResult['kind'], objectId: string, fields: string): Promise<CheckResult> => {
    try {
      const url = GRAPH + '/' + (kind === 'account' ? 'act_' : '') + objectId + '?fields=' + fields + '&access_token=' + encodeURIComponent(creds.token);
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(15_000) });
      const body = await res.json().catch(() => ({})) as { name?: string; currency?: string; account_status?: number; last_fired_time?: string; error?: { message?: string } };
      if (!res.ok || body.error) return { kind, id: objectId, ok: false, error: String(body.error?.message || 'HTTP ' + res.status).replaceAll(creds.token, '***').slice(0, 300) };
      const detail = kind === 'account'
        ? [body.currency, body.account_status === 1 ? 'شغال' : body.account_status != null ? 'حالة ' + body.account_status : ''].filter(Boolean).join(' · ')
        : body.last_fired_time ? 'آخر حدث: ' + body.last_fired_time.slice(0, 16).replace('T', ' ') : 'ماوصلوش أحداث لسه';
      return { kind, id: objectId, ok: true, name: body.name, detail };
    } catch (e) {
      return { kind, id: objectId, ok: false, error: e instanceof Error && e.name === 'TimeoutError' ? 'ميتا ماردتش خلال 15 ثانية' : 'تعذر الاتصال بميتا' };
    }
  };
  const checks = await Promise.all([
    ...ads.meta.adAccountIds.map(a => ask('account', a, 'name,currency,account_status')),
    ...(ads.meta.pixelId ? [ask('pixel', ads.meta.pixelId, 'name,last_fired_time')] : []),
  ]);
  return { tokenSet: true, checks };
}

const testCodeSchema = z.string().trim().regex(/^[A-Za-z0-9_-]{4,40}$/, 'انسخ كود الاختبار من «Test events» في مدير الأحداث زي ما هو');
const testEventSchema = z.object({ code: testCodeSchema, event: z.enum(['qualifiedLead', 'purchase']) });
export type TestEventResult = { ok: boolean; eventName: string; pixelId: string; received?: number; error?: string };
/**
 * «إرسال حدث تجريبي»: sends ONE event with Meta's test code, through exactly the path real events take (the brand's
 * pixel, token and event name). It appears only under Events Manager → Test events and never counts in stats or ads —
 * the proof that the saved token may SEND events, which the connection test (a read) cannot give.
 */
export async function sendBrandTestEvent(deps: Deps, actor: Actor, rawId: string, raw: unknown, send = sendConversionEvent): Promise<TestEventResult> {
  adminOnly(actor);
  const id = await brandRef(deps, rawId);
  const input = testEventSchema.parse(raw);
  const creds = await brandMetaCredentials(deps.db, id);
  if (!creds) throw new RangeError('احفظ توكن ميتا الأول');
  if (!creds.pixelId) throw new RangeError('احفظ رقم البيكسل الأول');
  const eventName = creds.events[input.event].name;
  // No real customer: a hashed placeholder id gives Meta the one match key it requires.
  const userData = { externalId: hashData('dashboard-test-' + id), country: hashData('eg') };
  const result = await send({
    eventName, eventTime: Math.floor(Date.now() / 1000), eventId: 'dashboard_test_' + randomUUID(), userData,
    ...(input.event === 'purchase' ? { customData: { value: 1, currency: 'EGP' } } : {}),
    actionSource: 'other', testEventCode: input.code,
  }, { pixelId: creds.pixelId, token: creds.token });
  try { await deps.db.collection('audit_log').doc().create({ action: 'brands.ads.test_event', actorUid: actor.uid, actorName: actor.name ?? null, targetCollection: 'gateway_brands', targetId: id, after: { eventName, ok: result.success }, at: Timestamp.now() }); } catch { /* audit only */ }
  return result.success
    ? { ok: true, eventName, pixelId: creds.pixelId, received: result.eventsReceived }
    : { ok: false, eventName, pixelId: creds.pixelId, error: String(result.messages?.join(' — ') || 'ميتا رفضت الحدث').replaceAll(creds.token, '***').slice(0, 300) };
}
