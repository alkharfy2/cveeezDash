import { NextRequest, NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { Timestamp } from 'firebase-admin/firestore';
import { getLastSeenMs, isLiveOnline } from '@/lib/moderator-presence-utils';
import { isReleasable, isLocked, OFFLINE_HANDOFF_MS, BUYER_COVERAGE_GRACE_MS, type OwnableConversation } from '@/lib/whatsapp/ownership';
import { findBestModerator } from '@/lib/whatsapp/distribution';
import { assignModerator, addConversationNote } from '@/lib/whatsapp-firestore';
import { officialLine } from '@/lib/whatsapp/official-line';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * أقصى عدد تحويلات في التشغيلة الواحدة.
 *
 * كل تحويل بيكلّف استعلام توزيع كامل، والكرون بيجري كل 5 دقايق — يعني 240
 * تحويل في الساعة، أكتر بكتير من أي حِمل حقيقي (أعلى يوم في أغسطس كان 136
 * تاسك للفريق كله). السقف موجود عشان يمنع انفجار تكلفة في يوم شاذ، ومش
 * متوقّع يتلمس في التشغيل العادي.
 */
const MAX_RELEASES_PER_RUN = 20;

/**
 * مهلة «صاحبها لسه بيشتغل عليها» — مقاسة من آخر رد بشري على المحادثة نفسها.
 *
 * ليه ده موجود أصلاً: القرار كله كان متعلّق بنبضة المتصفح (`lastHeartbeatAt`)،
 * ونبضة المتصفح **مش** مقياس أمين لـ«المودريتور خرج». النبضة كل 3 دقايق من تاب
 * مفتوح، والمتصفح على الموبايل بيجمّد المؤقتات أول ما التاب يروح للخلفية أو
 * الشاشة تقفل. القياس على الإنتاج (3 سبتمبر 2026، الساعة 20:58 القاهرة): 3 من 4
 * مودريتورز على شيفت المسا نبضتهم من ثواني و`tabVisible: false`، و86 محادثة
 * عليها `transferReason: 'owner_offline'` — منها 17 في يوم واحد، و4 اتسحبوا من
 * مودريتورة واحدة في نص ساعة وهي شغالة.
 *
 * آخر رد بشري هو الدليل الوحيد اللي مش بيكدب هنا: مودريتور ردّ من 10 دقايق
 * موجود، مهما قالت النبضة.
 */
const RECENT_REPLY_GRACE_MS = 15 * 60_000;

/**
 * تحرير محادثات المودريتور اللي خرج (سياسة المالك، أغسطس 2026).
 *
 * «المحادثة تتحول لمودريتور أون لاين بعد ما صاحبها يخرج بـ5 دقايق» — بس للعملاء
 * اللي **لسه ما اشتروش**. اللي اشترى محادثته مقفولة على البايع للأبد
 * (`ownerLocked`) والكرون ده عمره ما يلمسها.
 *
 * ── ليه كرون مش على مسار الرسالة الواردة؟ ────────────────────────────────────
 * لأن المطلوب «بعد ما يخرج»، مش «لما العميل يبعت». عميل بعت رسالته الأخيرة الساعة
 * 4:55 والمودريتور خرج 5:00 مكانش هيتحرك أبداً لو ربطنا التحرير برسالة جديدة —
 * وهو بالظبط العميل المستني.
 *
 * التكلفة: بيقرا المحادثات النشطة في آخر 24 ساعة اللي ليها صاحب بشري. الفلترة
 * على `lastMessageAt` مش على الحالة عن قصد — `status` بيتكتب مرة وما بيتمسحش
 * (8,660 من 8,768 محادثة 'active')، فأي حاجة مبنية عليه بتقرا الأرشيف كله.
 *
 * التشغيل المقترح: كل 5 دقايق (cron-job.org — Vercel Hobby/Pro بيحد الكرونات).
 */
export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (process.env.CRON_SECRET && authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  try {
    const db = getAdminDb();
    const now = Date.now();
    const activeCutoff = now - 24 * 60 * 60 * 1000;

    // ── ليه `unreadCount > 0` مش `lastMessageAt >= 24h` ────────────────────────
    //
    // 1. التكلفة: الفلترة على آخر 24 ساعة بترجّع كل المحادثات النشطة (مئات)، وده
    //    ×144 تشغيلة في اليوم = عشرات الآلاف من القراءات يوميًا على مشروع اتقفل
    //    قبل كده بسبب استهلاك Firestore. `unreadCount > 0` بيرجّع بس اللي فيها
    //    عميل مستني — عدد صغير عن قصد (ده نفس المقياس اللي حارس التراكم بيستخدمه).
    //
    // 2. الصح: إعادة توزيع محادثة ساكتة مبتعملش حاجة. اللي محتاج مودريتور جديد
    //    هو العميل اللي باعت ومحدش رد عليه — وده بالظبط `unreadCount > 0`.
    //
    // فهرس مفرد (تلقائي في Firestore) — مفيش فهرس مركّب لازم يتنشر عشان يشتغل.
    // فلترة الـ24 ساعة بتتعمل في الذاكرة على النتيجة الصغيرة دي.
    //
    // الخطين الرسميين (سيفيز + برومبت ماستر) — نفس القاعدة بالحرف، وكل خط بيتوزّع
    // على المودريتورز المصرّحلهم ببرانده وبيتحسب تراكمهم على مجموعته هو.
    const LINES = [officialLine('cveeez'), officialLine('promptmaster')];

    // حالة الحضور مقروءة **مرة واحدة** لكل مودريتور. القراءة جوّه اللوب كانت
    // هتعمل قراءة لكل محادثة — والمودريتور الواحد عنده عشرات المحادثات.
    const presenceCache = new Map<string, { online: boolean; lastSeen: number }>();
    const presenceOf = async (uid: string) => {
      const hit = presenceCache.get(uid);
      if (hit) return hit;
      const p = await db.collection('moderator_presence').doc(uid).get().catch(() => null);
      const doc = p?.exists ? p.data() : null;
      const val = { online: isLiveOnline(doc, now), lastSeen: getLastSeenMs(doc) };
      presenceCache.set(uid, val);
      return val;
    };

    let scanned = 0;
    let released = 0;
    let skippedLocked = 0;
    let openedForCoverage = 0;
    let deferred = 0;
    let answered = 0;
    let ownerActive = 0;
    const moves: string[] = [];

    for (const line of LINES) {
      const snap = await db.collection(line.conversations)
        .where('unreadCount', '>', 0)
        .get();
      for (const d of snap.docs) {
        const conv = d.data() as OwnableConversation & {
          lastMessageDirection?: string;
          coverageSince?: { toMillis?: () => number };
          needsCoverage?: boolean;
          assignedModeratorName?: string;
          lastMessageAt?: { toMillis?: () => number };
          lastHumanReplyAt?: { toMillis?: () => number };
        };
        // محادثة ساكتة من أكتر من يوم: العميل مش مستني رد دلوقتي، وتحويلها بيبعت
        // إشعار لمودريتور على حاجة قديمة.
        const lastMs = conv.lastMessageAt?.toMillis?.() ?? 0;
        if (lastMs < activeCutoff) continue;

        const owner = conv.assignedModerator;
        // بلا صاحب أو بتاعت الـAI = مش شغل الكرون ده (التوزيع العادي بيتعامل معاها).
        if (!owner || owner === 'AI') continue;
        scanned++;

        // ── المشتري المستني (المحادثة مقفولة) ──────────────────────────────────
        //
        // المقفولة عمرها ما تتعاد توزيعها — الملكية والعمولة لصاحبها. بس مهلة
        // النص ساعة كانت بتتحسب **على الرسايل الواردة بس**: العميل يبعت رسالة
        // واحدة الساعة 9 بالليل ويستنى، ومحدش يبعت تاني، فالمهلة عمرها ما بتعدّي
        // والمحادثة تفضل حصرية للأبد. يعني المشتري يستنى للصبح — وده بالظبط
        // اللي المهلة اتعملت عشان تمنعه.
        //
        // الكرون هو المكان الصح للفحص ده لأنه بيجري بالوقت مش بالحدث.
        if (isLocked(conv)) {
          skippedLocked++;
          const waitingSince = conv.coverageSince?.toMillis?.() ?? 0;
          const inboundLast = conv.lastMessageDirection === 'inbound';
          if (
            inboundLast
            && waitingSince > 0
            && now - waitingSince >= BUYER_COVERAGE_GRACE_MS
            && conv.needsCoverage !== true
          ) {
            await d.ref.update({ needsCoverage: true, updatedAt: Timestamp.now() });
            openedForCoverage++;
          }
          continue;
        }

        // ── هل فيه عميل مستني أصلاً؟ ──────────────────────────────────────────
        // `unreadCount > 0` هو استعلام **المرشحين** (رخيص وفيه فهرس)، مش القرار.
        // العدّاد بيتصفّر بفتح المحادثة — ومن سبتمبر 2026 بالرد البشري كمان — لكن
        // آلاف المستندات القديمة لسه شايلاه مرفوع بعد ما اتردّ عليها فعلاً. آخر
        // رسالة صادرة معناها إن حد ردّ خلاص، ومفيش حد مستني عشان نحوّله.
        if (conv.lastMessageDirection !== 'inbound') { answered++; continue; }

        // صاحبها ردّ من شوية → سيبه يكمّل. الفحص ده **قبل** النبضة عن قصد: النبضة
        // بتقول «بره» بعد 5 دقايق، وهي بتتأخر لأسباب مالهاش علاقة بإن المودريتور
        // سايب شغله (تاب في الخلفية، شاشة موبايل قافلة، نت ضعيف). الرد نفسه دليل
        // أقوى من النبضة على إنه قاعد على المحادثة دي بالذات.
        const lastReplyMs = conv.lastHumanReplyAt?.toMillis?.() ?? 0;
        if (lastReplyMs > 0 && now - lastReplyMs < RECENT_REPLY_GRACE_MS) { ownerActive++; continue; }

        const { online, lastSeen } = await presenceOf(owner);
        // أونلاين دلوقتي = المحادثة بتاعته، خلاص. الفحص ده قبل `isReleasable` عشان
        // نوفّر الحسبة على الحالة الشائعة (معظم المحادثات بتاعت ناس شغالة).
        if (online) continue;
        if (!isReleasable(conv, lastSeen, now)) continue;

        // بندوّر على بديل **قبل** ما نفك التعيين. لو فكّينا الأول وملقيناش حد،
        // كنا هنسيب العميل بلا صاحب خالص — أسوأ من إنه مع مودريتور خارج شوية.
        //
        // ⚠️ النداء ده بيعمل استعلام توزيع كامل (قراءة المستخدمين + عدّ التراكم
        // لكل مودريتور على شيفت). من غير سقف، 120 محادثة مؤهلة في تشغيلة واحدة
        // = 120 استعلام — على مشروع اتقفل قبل كده بسبب استهلاك Firestore.
        //
        // والأخطر من التكلفة: في وضع «الأقل حملاً» عدّادات الحمل مش بتلحق
        // تتحدث بين النداءات المتتالية، فالباتش كله كان ممكن يروح **لنفس
        // الشخص**. السقف بيحوّل الانفجار ده لدفعة صغيرة كل 5 دقايق، وبين
        // التشغيلتين العدّادات بتستقر فالتوزيع بيرجع عادل.
        if (released >= MAX_RELEASES_PER_RUN) { deferred++; continue; }
        const next = await findBestModerator(line.brand, line.conversations).catch(() => null);
        if (!next || next.isAi || next.id === owner) continue;

        await assignModerator(d.id, next.id, next.name, line.conversations);
        await db.collection(line.conversations).doc(d.id).update({
          transferredFrom: owner,
          transferredFromName: conv.assignedModeratorName || null,
          transferredAt: Timestamp.now(),
          transferReason: 'owner_offline',
          // ⚠️ `assignModerator` بيصفّر `coveredBy` — وده صح في التحويل **اليدوي**:
          // مدير نقل المحادثة بقرار، فاللي قبله خلاص. لكن التحويل ده تلقائي ومبني
          // على نبضة متصفح، وصاحبها القديم ممكن يكون قاعد فاتح المحادثة دلوقتي
          // بيكتب — والحصرية بتشيلها من تحت إيده من غير أي رسالة ولا أثر. دي
          // بالظبط شكوى المودريتورز («برد على حد وبعدها الرسالة تختفي»).
          //
          // بنسيبه **شايف** بس: الملكية والبيع والعمولة راحوا للجديد فعلاً
          // (`ownerOf` بترجع الجديد)، والقديم بيشوفها بشارة «🤝 تغطية» وبيقدر
          // يقفل كلامه. العلامة بتموت لوحدها بعد 24 ساعة من آخر رسالة
          // (`COVERAGE_TTL_MS`) فمفيش تراكم دائم.
          coveredBy: [owner],
        });
        await addConversationNote(
          d.id,
          `↪️ تحويل تلقائي: ${conv.assignedModeratorName || 'صاحب المحادثة'} خرج من أكتر من `
          + `${Math.round(OFFLINE_HANDOFF_MS / 60_000)} دقايق — المحادثة راحت لـ${next.name}`,
          'system',
          'نظام',
          line.conversations,
        );
        released++;
        moves.push(`${line.id}/${d.id}: ${owner} → ${next.id}`);
      }
    }

    if (released > 0) console.log(`[ownership-handoff] ${released} محادثة اتحوّلت`, moves);
    return NextResponse.json({
      ok: true, scanned, released, skippedLocked, openedForCoverage, deferred,
      // `answered` = عدّاد قراءة قديم على محادثة اتردّ عليها · `ownerActive` = صاحبها
      // ردّ من أقل من ربع ساعة. الاتنين كانوا بيتحوّلوا قبل كده.
      answered, ownerActive,
    });
  } catch (err) {
    console.error('[ownership-handoff] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
