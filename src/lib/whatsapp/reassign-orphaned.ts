import { assignConversation } from './assign';
import { assignmentLogFields } from '@/lib/whatsapp/assignment-log';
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

/**
 * هل الشخص ده مجدوَل على أي شيفت أصلاً؟
 *
 * الشكل: `{ saturday: { morning: true, evening: false }, ... }`. الجدول الفاضي
 * (`{}`) أو الغايب معناه إنه عمره ما يدخل طابور التوزيع العادي — وهي حالة حقيقية
 * على الإنتاج مش نظرية.
 */
function hasAnyShift(schedule: unknown): boolean {
  if (!schedule || typeof schedule !== 'object') return false;
  return Object.values(schedule as Record<string, unknown>).some(
    day => !!day && typeof day === 'object'
      && Object.values(day as Record<string, unknown>).some(on => on === true),
  );
}

/**
 * القنوات اللي عليها ملكية. برومبت ماستر (الرقم الرسمي التاني) انضمت في أكتوبر 2026 —
 * من غيرها محادثات مودريتور اتعطّل كانت هتفضل مخفية عن الكل على الخط ده بالذات. والماسنجر
 * انضم بعدها في نفس الشهر لما بقى عليه حصرية (`ownership.ts`).
 */
const COLLECTIONS = ['whatsapp_conversations', 'gateway_conversations', 'sales_whatsapp_conversations', 'messenger_conversations'] as const;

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
 * @param includeUnowned كمان ناخد المحادثات اللي **مالهاش صاحب خالص**.
 *   دي مش يتيمة بمعنى «صاحبها ساب الشغل» — دي عمرها ما اتوزّعت من الأساس
 *   (`assignGatewayConversation` ما اشتغلش عليها، أو التوزيع لقى الطابور فاضي).
 *   `visibilityReason` بترجع لها 'unassigned' يعني **ظاهرة لكل المودريتورز** —
 *   وده بالظبط اللي المالك رفضه. القياس ساعتها: 209 محادثة بوابة + 793 رسمي.
 *
 *   ⚠️ ده بينضّف الموجود بس. باب 'unassigned' في `ownership.ts` **بيفضل مفتوح**
 *   عن قصد: العميل الجديد بيوصل بلا صاحب للحظة قبل ما التوزيع يمسكه، ولو قفلناه
 *   كان هيبقى مخفي عن الكل — نفس الباگ اللي إحنا بنصلحه من أول الشغل.
 */
export async function reassignOrphanedConversations(opts: {
  dryRun: boolean;
  onlyOwner?: string;
  includeUnowned?: boolean;
  /**
   * المحادثات اللي **مالهاش صاحب خالص** بس — من غير محادثات الموظفين الخارجين.
   *
   * الفرق بين الاتنين ضخم على الإنتاج (6 سبتمبر 2026): 1,019 محادثة بلا صاحب
   * مقابل 6,184 لو ضمّينا أرشيف كل اللي ساب الشغل. الأولانية بتظهر لكل
   * المودريتورز دلوقتي (بركة مشتركة، وهو اللي المالك رافضه)، والتانية قرار
   * تشغيلي أكبر بيحط مئات المحادثات القديمة على كل موظف حالي.
   * الفصل بينهم بيخلي «وزّع اللي مش بتاع حد» عملية محدودة وواضحة الأثر.
   */
  onlyUnowned?: boolean;
  db?: Firestore;
}): Promise<ReassignResult> {
  const db = opts.db ?? getFirestore();

  // 1) مين شغال دلوقتي — دول اللي هياخدوا.
  const usersSnap = await db.collection('users').get();
  const activeModerators: Array<{ id: string; name: string; brands: string[]; rostered: boolean }> = [];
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
        rostered: hasAnyShift(u.shiftSchedule),
      });
    }
  }
  if (activeModerators.length === 0) {
    throw new Error('مفيش مودريتور نشط ياخد المحادثات');
  }

  // 2) المرشحين: كل محادثة صاحبها مش مودريتور نشط، وكمان اللي مالهاش صاحب خالص
  //    لو `includeUnowned`. محادثات الـAI بس هي اللي بنسيبها — دي شغّالة فعلاً.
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
      // بلا صاحب: بناخدها بس لما نكون بننضّف عمومًا (مش وإحنا بنفرّغ شخص بعينه).
      if (!owner) {
        if (!opts.includeUnowned || opts.onlyOwner) continue;
      } else {
        if (opts.onlyUnowned) continue;                // بنوزّع اللي بلا صاحب بس
        if (owner === 'AI') continue;                  // الـAI شغّال عليها — سيبها
        if (activeIds.has(owner)) continue;            // صاحبها لسه شغال — سيبها
        if (opts.onlyOwner && owner !== opts.onlyOwner) continue;
      }
      const formerOwner = owner || '(بلا صاحب)';
      candidates.push({
        id: d.id,
        collection: col,
        owner: formerOwner,
        ownerName: (c.assignedModeratorName as string) || (c.ownerModeratorName as string) || null,
        // مستندات برومبت ماستر الرسمية مفيهاش `brandId` — البراند هو الخط نفسه، فلازم
        // يتحط هنا عشان مودريتور مش مصرّحله ببرومبت ماستر ما يستلمش محادثاتها.
        // ونفس الكلام لمستندات ماسنجر صفحة Cveeez القديمة (من قبل تعدد الصفحات): البراند cveeez.
        brandId: (c.brandId as string) || (col === 'sales_whatsapp_conversations' ? 'promptmaster' : col === 'messenger_conversations' ? 'cveeez' : null),
        locked: c.ownerLocked === true,
        lastMessageMs: (c.lastMessageAt as Timestamp | undefined)?.toMillis?.() ?? 0,
        waiting: c.lastMessageDirection === 'inbound',
      });
      // ⚠️ `formerOwner` مش `owner`: الأخيرة `undefined` في حالة «بلا صاحب»،
      // وكانت هتحط مفتاح undefined في التقرير وتبوّظ العدّ.
      byOwner.set(formerOwner, (byOwner.get(formerOwner) || 0) + 1);
    }
  }

  // 3) الأحدث الأول: العميل اللي اتكلم من ساعة أهم من محادثة ميتة من 6 شهور،
  //    فلو السقف اتضرب نكون وزّعنا اللي بيفرق فعلاً.
  candidates.sort((a, b) => b.lastMessageMs - a.lastMessageMs);
  const slice = candidates.slice(0, MAX_WRITES);

  // 4) توزيع متوازن على الأقل حملاً. **مش** `findBestModerator`: ده بيختار حسب
  //    الشيفت، وتشغيلة بالليل أو يوم جمعة كانت هتلاقي الطابور فاضي وترجع الـAI —
  //    والتوزيع ده لازم يشتغل في أي وقت، وبينده كمان لحظة تعطيل الموظف.
  const eligibleFor = (brandId: string | null) => {
    const byBrand = activeModerators.filter(
      m => m.brands.length === 0 || !brandId || m.brands.includes(brandId),
    );
    // ── شكوى المالك (سبتمبر 2026): «في رسايل بتظهر لحد بره الشيفت بتاعه» ────
    // التوزيع العادي (`findBestModerator`) شيفت-بيسد، لكن إعادة التوزيع دي كانت
    // بتوزّع على **كل** مودريتور نشط. القياس ساعتها: 3 من 11 مودريتور نشط
    // `shiftSchedule` بتاعهم فاضي خالص — يعني عمرهم ما يدخلوا طابور التوزيع
    // العادي، ومع ذلك كانوا بياخدوا شغل من هنا (8 محادثات في آخر 200).
    //
    // بنستبعد اللي **مالوش جدول خالص** بس — مش اللي مش على شيفت اللحظة دي: النداء
    // ده بيتنفّذ من التعطيل في أي وقت (بالليل، يوم جمعة) ومحدش بيبقى مجدول ساعتها،
    // فالفلترة على شيفت اللحظة كانت هتفضّي البركة وترجّع المحادثات مخفية عن الكل —
    // نفس الباگ اللي الملف ده اتعمل عشانه.
    const rostered = byBrand.filter(m => m.rostered);
    return rostered.length > 0 ? rostered : byBrand;
  };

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

      for (const { cand, to, toName } of chunk) {
        const patch: Record<string, unknown> = {
          ...assignmentLogFields(to, 'orphan'),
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
          // السبب لازم يكون صادق: 'unassigned_backfill' معناها المحادثة عمرها ما
          // اتوزّعت، مش إن صاحبها ساب الشغل. التقارير بتفرّق بين الاتنين.
          transferReason: cand.owner === '(بلا صاحب)' ? 'unassigned_backfill' : 'owner_inactive',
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
        const result = await (async () => {
          const assignmentDb = db;
          const assignmentParams: import('@/lib/whatsapp/assign').AssignmentParams = { collection: cand.collection, conversationId: cand.id, to, name: toName, reason: 'orphan', transferLock: true, guard: c => (c.ownerLocked && c.ownerModerator ? c.ownerModerator : c.assignedModerator || '(بلا صاحب)') === cand.owner };
          return assignmentDb.runTransaction(async tx => {
            const assignmentRef = assignmentDb.collection(assignmentParams.collection).doc(assignmentParams.conversationId);
            const currentSnap = await tx.get(assignmentRef);
            const callerPatch: Record<string, unknown> = patch;
            const { assignedModerator, assignedModeratorName, assignedToAi, assignmentLog, ...facts } = callerPatch;
            const result = await assignConversation(assignmentDb, { ...assignmentParams, transaction: tx });
            if (currentSnap.exists && result.changed) tx.update(assignmentRef, { ...facts, ...(result.changed ? result.ownershipFields : {}) });
            return result;
          });
        })();
        if (result.changed) written++;
      }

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
