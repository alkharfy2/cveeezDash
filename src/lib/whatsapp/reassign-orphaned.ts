// إعادة توزيع محادثات الموظفين اللي مبقوش شغالين.
//
// المشكلة اللي الملف ده اتعمل عشانها (2 سبتمبر 2026): الحصرية بتقول «المحادثة
// تظهر لصاحبها بس». لما الصاحب يسيب الشغل وحسابه يتعطّل، محادثاته بتفضل مكتوبة
// باسمه — فـ`ownerOf` بترجع uid مش بتاع حد شغال، ومفيش مودريتور بيطابقه،
// والمحادثة تبقى **مخفية عن الجميع**.
//
// القياس على الإنتاج ساعتها: 380 من 800 محادثة في نافذة الإنبوكس صاحبها موظف
// متعطّل، و42 منهم العميل متكلم آخر واحد ومستني رد — من ضمنهم عميلة **دافعة**
// (316 رسالة، متصنّفة urgent) بعتت في نفس اليوم بتشتكي إن التسليم متأخر 4 أيام.
//
// القناة الرسمية عندها شبكة أمان (`needsCoverage` بترفع من الشيفت والتصعيد)، لكن
// البوابة **مالهاش أي آلية تغطية** — مفيش سطر واحد في المشروع بيكتب `needsCoverage`
// على `gateway_conversations` — فمحادثات البوابة بتاعت الخارجين مالهاش أي طريق ترجع بيه.
//
// ── ليه ده آمن على الفلوس ───────────────────────────────────────────────────
// العمولة والإيراد بيتحسبوا من مجموعة `sales` (الحقل `createdBy`)، مش من ملكية
// المحادثة — اتفحص قبل أول كتابة. إعادة التوزيع بتنقل **الرؤية والمسؤولية** بس،
// وكل مستند بياخد `transferredFrom` + `transferReason` فالأثر كامل.

import { getFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore';

/** سقف لكل تشغيلة عشان ما نضربش حد الكتابة ولا نعمل دفعة ضخمة مرة واحدة. */
const MAX_WRITES = 2000;

/** القنوات اللي عليها ملكية. الماسنجر وبرومبت ماستر مشتركين فمالهمش لازمة هنا. */
const COLLECTIONS = ['whatsapp_conversations', 'gateway_conversations'] as const;

export interface ReassignResult {
  dryRun: boolean;
  activeModerators: number;
  orphanedTotal: number;
  planned: number;
  written: number;
  customersWaiting: number;
  unknownOwners: string[];
  byFormerOwner: Record<string, number>;
  newLoad: Record<string, number>;
}

interface Candidate {
  id: string;
  collection: string;
  owner: string;
  ownerName: string | null;
  brandId: string | null;
  locked: boolean;
  lastMessageMs: number;
  waiting: boolean;
}

/**
 * @param onlyOwner لو اتبعت، بنعيد توزيع محادثات الشخص ده بس — ده المسار اللي
 *   بينده من التعطيل نفسه، فالفجوة بين «اتعطّل» و«محادثاته اتوزّعت» بتقرب من صفر.
 */
export async function reassignOrphanedConversations(opts: {
  dryRun: boolean;
  onlyOwner?: string;
  db?: Firestore;
}): Promise<ReassignResult> {
  const db = opts.db ?? getFirestore();

  // 1) مين شغال دلوقتي — دول اللي هياخدوا.
  const usersSnap = await db.collection('users').get();
  const activeModerators: Array<{ id: string; name: string; brands: string[] }> = [];
  const knownUids = new Set<string>();
  for (const d of usersSnap.docs) {
    const u = d.data();
    const uid = (u.uid as string) || d.id;
    knownUids.add(uid);
    if (u.role === 'moderator' && u.isActive !== false) {
      activeModerators.push({
        id: uid,
        name: (u.name as string) || uid,
        brands: Array.isArray(u.allowedBrands) ? (u.allowedBrands as string[]) : [],
      });
    }
  }
  if (activeModerators.length === 0) {
    throw new Error('مفيش مودريتور نشط ياخد المحادثات');
  }

  // 2) المرشحين: كل محادثة صاحبها مش مودريتور نشط.
  //    الـ'AI' وبلا صاحب مش شغل الملف ده — التوزيع العادي بيتعامل معاهم.
  const activeIds = new Set(activeModerators.map(m => m.id));
  const candidates: Candidate[] = [];
  const byOwner = new Map<string, number>();

  for (const col of COLLECTIONS) {
    // لما بنعيد توزيع شخص واحد بنستعلم عليه مباشرة بدل ما نقرا المجموعة كلها.
    const snap = opts.onlyOwner
      ? await db.collection(col).where('assignedModerator', '==', opts.onlyOwner).get()
      : await db.collection(col).get();
    for (const d of snap.docs) {
      const c = d.data();
      // المالك الفعلي: القفل بعد البيع بيغلب التعيين الجاري (نفس `ownerOf`).
      const owner = (c.ownerLocked === true && c.ownerModerator)
        ? (c.ownerModerator as string)
        : (c.assignedModerator as string | undefined);
      if (!owner || owner === 'AI') continue;
      if (activeIds.has(owner)) continue;              // صاحبها لسه شغال — سيبها
      if (opts.onlyOwner && owner !== opts.onlyOwner) continue;
      candidates.push({
        id: d.id,
        collection: col,
        owner,
        ownerName: (c.assignedModeratorName as string) || (c.ownerModeratorName as string) || null,
        brandId: (c.brandId as string) || null,
        locked: c.ownerLocked === true,
        lastMessageMs: (c.lastMessageAt as Timestamp | undefined)?.toMillis?.() ?? 0,
        waiting: c.lastMessageDirection === 'inbound',
      });
      byOwner.set(owner, (byOwner.get(owner) || 0) + 1);
    }
  }

  // 3) الأحدث الأول: العميل اللي اتكلم من ساعة أهم من محادثة ميتة من 6 شهور،
  //    فلو السقف اتضرب نكون وزّعنا اللي بيفرق فعلاً.
  candidates.sort((a, b) => b.lastMessageMs - a.lastMessageMs);
  const slice = candidates.slice(0, MAX_WRITES);

  // 4) توزيع متوازن على الأقل حملاً. **مش** `findBestModerator`: ده بيختار حسب
  //    الشيفت، وتشغيلة بالليل أو يوم جمعة كانت هتلاقي الطابور فاضي وترجع الـAI —
  //    والتوزيع ده لازم يشتغل في أي وقت، وبينده كمان لحظة تعطيل الموظف.
  const eligibleFor = (brandId: string | null) =>
    activeModerators.filter(m => m.brands.length === 0 || !brandId || m.brands.includes(brandId));

  const assignedCount = new Map<string, number>(activeModerators.map(m => [m.id, 0]));
  const plan: Array<{ cand: Candidate; to: string; toName: string }> = [];

  for (const cand of slice) {
    const pool = eligibleFor(cand.brandId);
    if (pool.length === 0) continue;   // براند محدش مصرّحله بيه — تُترك للإدارة
    let pick = pool[0];
    for (const m of pool) {
      if ((assignedCount.get(m.id) || 0) < (assignedCount.get(pick.id) || 0)) pick = m;
    }
    assignedCount.set(pick.id, (assignedCount.get(pick.id) || 0) + 1);
    plan.push({ cand, to: pick.id, toName: pick.name });
  }

  // 5) التنفيذ — دفعات، وكل مستند بياخد أثر التحويل.
  let written = 0;
  if (!opts.dryRun) {
    for (let i = 0; i < plan.length; i += 400) {
      const chunk = plan.slice(i, i + 400);
      const batch = db.batch();
      for (const { cand, to, toName } of chunk) {
        const patch: Record<string, unknown> = {
          assignedModerator: to,
          assignedModeratorName: toName,
          assignedToAi: false,
          // الأعلام القديمة انتهت مع تغيير الملكية — زي `assignModerator` بالظبط.
          needsCoverage: false,
          coverageSince: null,
          coveredBy: [],
          transferredFrom: cand.owner,
          transferredFromName: cand.ownerName,
          transferredAt: Timestamp.now(),
          transferReason: 'owner_inactive',
          updatedAt: Timestamp.now(),
        };
        // المقفولة ببيع: القفل لازم يتنقل كمان، وإلا `ownerOf` هترجع الموظف
        // الخارج وتفضل مخفية رغم إعادة التعيين. حساب البيع في `sales` ما بيتغيرش.
        if (cand.locked) {
          patch.ownerModerator = to;
          patch.ownerModeratorName = toName;
          patch.ownerLockedAt = Timestamp.now();
          patch.ownerLockedReason = 'owner_inactive_reassign';
        }
        batch.set(db.collection(cand.collection).doc(cand.id), patch, { merge: true });
      }
      await batch.commit();
      written += chunk.length;
    }
  }

  return {
    dryRun: opts.dryRun,
    activeModerators: activeModerators.length,
    orphanedTotal: candidates.length,
    planned: plan.length,
    written,
    customersWaiting: slice.filter(c => c.waiting).length,
    unknownOwners: [...byOwner.keys()].filter(o => !knownUids.has(o)),
    byFormerOwner: Object.fromEntries(
      [...byOwner.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20),
    ),
    newLoad: Object.fromEntries(
      activeModerators.map(m => [m.name, assignedCount.get(m.id) || 0]),
    ),
  };
}
