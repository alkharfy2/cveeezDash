import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { normalizeStageFollowUp, stageFollowUpSchema, type StageFollowUpConfig } from '../whatsapp/stage-follow-up';
import { brandIdSchema } from './mutations';

type Actor = { uid: string; role: string; name?: string };
type Deps = { db: Firestore; brandExists: (id: string) => Promise<boolean> };

/** «بيفكر» reminder settings live on `gateway_brands/{id}.followUp` next to the brand's other non-secret config. */
async function brandId(deps: Deps, actor: Actor, rawId: string) {
  if (actor.role !== 'admin') throw new RangeError('إعدادات المتابعة للمدير فقط');
  const id = brandIdSchema.parse(rawId);
  if (!(await deps.brandExists(id))) throw new RangeError('البراند غير موجود');
  return id;
}

export async function readBrandFollowUp(deps: Deps, actor: Actor, rawId: string): Promise<{ followUp: StageFollowUpConfig }> {
  const id = await brandId(deps, actor, rawId);
  return { followUp: normalizeStageFollowUp((await deps.db.collection('gateway_brands').doc(id).get()).data()?.followUp) };
}

export async function saveBrandFollowUp(deps: Deps, actor: Actor, rawId: string, raw: unknown) {
  const id = await brandId(deps, actor, rawId);
  const followUp = stageFollowUpSchema.parse(raw);
  const now = Timestamp.now();
  const batch = deps.db.batch();
  batch.set(deps.db.collection('gateway_brands').doc(id), { followUp, followUpUpdatedAt: now, followUpUpdatedBy: actor.uid }, { merge: true });
  batch.create(deps.db.collection('audit_log').doc(), { action: 'brands.follow_up.save', actorUid: actor.uid, actorName: actor.name ?? null, targetCollection: 'gateway_brands', targetId: id, after: followUp, at: now });
  await batch.commit();
  return { ok: true, followUp };
}
