import { invalidateBrandAiContext } from './brand-ai-cache';
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { brandIdSchema } from './mutations';
import { brandMemorySchema, brandOfferSchema, normalizeBrandKnowledge, MAX_OFFERS, type BrandKnowledge } from './knowledge';

type Actor = { uid: string; role: string; name?: string };
type Deps = { db: Firestore; brandExists: (id: string) => Promise<boolean> };

export const KNOWLEDGE_COLLECTION = 'brand_knowledge';

async function brandId(deps: Deps, actor: Actor, rawId: string) {
  if (actor.role !== 'admin') throw new RangeError('ذاكرة البراند والعروض للمدير فقط');
  const id = brandIdSchema.parse(rawId);
  if (!(await deps.brandExists(id))) throw new RangeError('البراند غير موجود');
  return id;
}

/** Server-side read without an actor (AI, follow-up cron). One document read. */
export async function loadBrandKnowledge(db: Firestore, id: string): Promise<BrandKnowledge> {
  return normalizeBrandKnowledge((await db.collection(KNOWLEDGE_COLLECTION).doc(id).get()).data());
}

export async function readBrandKnowledge(deps: Deps, actor: Actor, rawId: string): Promise<BrandKnowledge> {
  return loadBrandKnowledge(deps.db, await brandId(deps, actor, rawId));
}

export async function saveBrandMemory(deps: Deps, actor: Actor, rawId: string, raw: unknown) {
  const id = await brandId(deps, actor, rawId);
  const memory = brandMemorySchema.parse(raw);
  const now = Timestamp.now();
  const batch = deps.db.batch();
  batch.set(deps.db.collection(KNOWLEDGE_COLLECTION).doc(id), { memory, memoryUpdatedAt: now, memoryUpdatedBy: actor.uid }, { merge: true });
  batch.create(deps.db.collection('audit_log').doc(), { action: 'brands.memory.save', actorUid: actor.uid, actorName: actor.name ?? null, targetCollection: KNOWLEDGE_COLLECTION, targetId: id, after: memory, at: now });
  await batch.commit();
  invalidateBrandAiContext(id);
  return { ok: true, memory };
}

/** Add or replace one offer (matched by id). Read-modify-write inside a transaction so two admins can't drop each other's edit. */
export async function saveBrandOffer(deps: Deps, actor: Actor, rawId: string, raw: unknown) {
  const id = await brandId(deps, actor, rawId);
  const offer = brandOfferSchema.parse(raw);
  const ref = deps.db.collection(KNOWLEDGE_COLLECTION).doc(id);
  const now = Timestamp.now();
  const offers = await deps.db.runTransaction(async tx => {
    const current = normalizeBrandKnowledge((await tx.get(ref)).data()).offers;
    const before = current.find(o => o.id === offer.id) ?? null;
    if (before?.archived && !offer.archived) throw new RangeError('العرض متأرشف');
    if (!before && current.length >= MAX_OFFERS) throw new RangeError(`أقصى حاجة ${MAX_OFFERS} عرض`);
    const next = before ? current.map(o => (o.id === offer.id ? offer : o)) : [...current, offer];
    tx.set(ref, { offers: next, offersUpdatedAt: now, offersUpdatedBy: actor.uid }, { merge: true });
    tx.create(deps.db.collection('audit_log').doc(), { action: before ? 'brands.offer.edit' : 'brands.offer.add', actorUid: actor.uid, actorName: actor.name ?? null, targetCollection: KNOWLEDGE_COLLECTION, targetId: id, before, after: offer, at: now });
    return next;
  });
  invalidateBrandAiContext(id);
  return { ok: true, offers };
}

/** Never deletes: the offer stays in the document with `archived: true` and leaves every picker. */
export async function archiveBrandOffer(deps: Deps, actor: Actor, rawId: string, offerId: string) {
  const id = await brandId(deps, actor, rawId);
  const ref = deps.db.collection(KNOWLEDGE_COLLECTION).doc(id);
  const now = Timestamp.now();
  const offers = await deps.db.runTransaction(async tx => {
    const current = normalizeBrandKnowledge((await tx.get(ref)).data()).offers;
    const before = current.find(o => o.id === offerId);
    if (!before) throw new RangeError('العرض غير موجود');
    const next = current.map(o => (o.id === offerId ? { ...o, archived: true, active: false } : o));
    tx.set(ref, { offers: next, offersUpdatedAt: now, offersUpdatedBy: actor.uid }, { merge: true });
    tx.create(deps.db.collection('audit_log').doc(), { action: 'brands.offer.archive', actorUid: actor.uid, actorName: actor.name ?? null, targetCollection: KNOWLEDGE_COLLECTION, targetId: id, before, at: now });
    return next;
  });
  invalidateBrandAiContext(id);
  return { ok: true, offers };
}
