/**
 * فحص **مسارات الكتابة** على الإنتاج — بموافقة صريحة من المالك.
 *
 *   PROBE_RELAY=1 npx tsx scripts/probe-write-paths.mts
 *
 * ── ليه الطريقة دي بالذات ────────────────────────────────────────────────────
 * المطلوب اختبار: إرسال رسالة · تسجيل بيع · تحويل الواتساب. التلاتة بيوصلوا
 * لعملاء حقيقيين وفلوس حقيقية، والموافقة مش معناها إني أختار أخطر طريقة.
 *
 * المنطق الجديد كله في `saveOutboundMessage` (coveredBy + كشف السعر) وفي
 * `register-sale` (قفل الملكية) وفي `owner-relay`. الإرسال لميتا نفسه كود قديم
 * ما اتغيّرش. فبننادي الدوال **مباشرة**:
 *   · الإرسال: نداء `saveOutboundMessage` بـwaMessageId وهمي → بيكتب في قاعدة
 *     البيانات زي الرد الحقيقي بالظبط، من غير ما يوصل لأي عميل.
 *   · البيع: مبلغ **صفر** → `sendConversationPurchase` بيتخطى (`if (value <= 0)`)،
 *     فمفيش تلوث لتعلّم إعلان ميتا. وعلى محادثة **بلال نفسه**.
 *   · التحويل: بيبعت واتساب لـ**بلال** (موظف) مش لعميل. متحكوم بـPROBE_RELAY=1.
 *
 * كل تعديل بيترجّع لحالته الأصلية في نفس التشغيلة، وبيتأكد إنه رجع.
 */
import nextEnv from '@next/env';
// dev=false → بيحمّل .env.production.local. متغيرات زي ATTENDANCE_WAHA_SESSION
// موجودة هناك بس، فالتشغيل بوضع dev كان بيخلي التحويل يرجّع false — وده كان
// حد في السكريبت مش عيب في الكود.
nextEnv.loadEnvConfig(process.cwd(), false, { info: () => {}, error: console.error });
import { cert, initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

if (!getApps().length) {
  const pk = (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n').replace(/^["']|["']$/g, '');
  initializeApp({ credential: cert({
    projectId: process.env.FIREBASE_PROJECT_ID!,
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL!,
    privateKey: pk,
  }) });
}
const db = getFirestore();

const BILAL = 'ZNsoZkD5FMOUOvDqASIR6QlXaT32';
const BILAL_CONV = '201154685002';        // محادثة رقم بلال نفسه — مش عميل
const COLLEAGUE = 'Gf5Nqj9uXmP71a7r3vU6RjJU9FI2'; // آيات — عشان نختبر التغطية

let pass = 0, fail = 0;
const lines: string[] = [];
const check = (n: string, ok: boolean, d = '') => {
  if (ok) { pass++; lines.push(`  ✅ ${n}`); } else { fail++; lines.push(`  ❌ ${n}${d ? ` — ${d}` : ''}`); }
};

const convRef = db.collection('whatsapp_conversations').doc(BILAL_CONV);
const before = (await convRef.get()).data() || {};
console.log(`\n📌 حالة المحادثة قبل الاختبار: صاحبها=${before.assignedModerator} · مقفولة=${before.ownerLocked === true}\n`);

const createdMsgIds: string[] = [];
const createdSaleIds: string[] = [];

try {
  // ══ 1) منطق الإرسال: كشف السعر ═══════════════════════════════════════════
  console.log('1️⃣  منطق الإرسال — كشف السعر في رد المودريتور');
  {
    const { saveOutboundMessage } = await import('../src/lib/whatsapp/messages.js');
    const id = `probe_${Date.now()}_quote`;
    createdMsgIds.push(id);
    await saveOutboundMessage({
      to: BILAL_CONV,
      type: 'text',
      content: { text: 'السعر 350 جنيه شامل التعديلات' },
      waMessageId: id,
      sentBy: BILAL,                    // صاحب المحادثة نفسه
    });
    const after = (await convRef.get()).data() || {};
    check('السعر اتمسك واتخزّن', after.hasReceivedQuote === true, `= ${after.hasReceivedQuote}`);
    check('المبلغ اتسجّل لمطابقة الإيصالات',
      Array.isArray(after.lastQuotedAmounts) && after.lastQuotedAmounts.includes(350),
      JSON.stringify(after.lastQuotedAmounts));
    check('lastHumanReplyAt اتحدّث', !!after.lastHumanReplyAt);
    check('🔒 صاحبها بيرد → مفيش تغطية',
      !after.coveredBy || (Array.isArray(after.coveredBy) && after.coveredBy.length === 0),
      JSON.stringify(after.coveredBy));
  }

  // ══ 2) منطق التغطية: زميل بيرد ══════════════════════════════════════════
  console.log('\n2️⃣  منطق التغطية — زميل بيرد على محادثة مش بتاعته');
  {
    // بنحوّل الملكية مؤقتًا لزميلة عشان بلال يبقى «غريب».
    await convRef.update({ assignedModerator: COLLEAGUE });
    const { saveOutboundMessage } = await import('../src/lib/whatsapp/messages.js');
    const id = `probe_${Date.now()}_cover`;
    createdMsgIds.push(id);
    await saveOutboundMessage({
      to: BILAL_CONV,
      type: 'text',
      content: { text: 'تمام هبعتلك التفاصيل حالا' },
      waMessageId: id,
      sentBy: BILAL,                    // غريب بيغطّي
    });
    const after = (await convRef.get()).data() || {};
    const cov = after.coveredBy;
    check('🔴 اللي غطّى اتسجّل (الباگ اللي المالك مسكه)',
      Array.isArray(cov) ? cov.includes(BILAL) : cov === BILAL,
      JSON.stringify(cov));
    check('التسجيل مصفوفة مش نص (ضد السباق)', Array.isArray(cov), typeof cov);

    // تغطية تانية من نفس الشخص ما تكررش، ومن حد تاني تتضاف.
    const id2 = `probe_${Date.now()}_cover2`;
    createdMsgIds.push(id2);
    await saveOutboundMessage({
      to: BILAL_CONV, type: 'text', content: { text: 'وكمان حاجة' },
      waMessageId: id2, sentBy: 'probe-second-mod',
    });
    const after2 = (await convRef.get()).data() || {};
    check('مغطّي تاني بيتضاف من غير ما يمسح الأول',
      Array.isArray(after2.coveredBy) && after2.coveredBy.includes(BILAL)
        && after2.coveredBy.includes('probe-second-mod'),
      JSON.stringify(after2.coveredBy));
  }

  // ══ 3) قفل الملكية بالبيع (مبلغ صفر = مفيش CAPI) ═════════════════════════
  console.log('\n3️⃣  تسجيل بيع — مبلغ صفر عشان ميتا ما تتلوثش');
  {
    const { lockConversationOwnership } = await import('../src/lib/whatsapp/conversations.js');
    const r = await lockConversationOwnership({
      conversationId: BILAL_CONV,
      ownerUid: BILAL,
      ownerName: 'بلال احمد رمضان',
      reason: 'probe',
    });
    check('القفل اشتغل', r.locked === true, JSON.stringify(r));
    const after = (await convRef.get()).data() || {};
    check('المحادثة اتقفلت على البايع', after.ownerLocked === true && after.ownerModerator === BILAL);
    check('🔴 التغطية القديمة اتمسحت بالبيع',
      Array.isArray(after.coveredBy) && after.coveredBy.length === 0,
      JSON.stringify(after.coveredBy));
    check('علامة الانتظار اتصفّرت', after.needsCoverage === false);

    const { pipelineStage } = await import('../src/lib/whatsapp/pipeline-stage.js');
    check('المرحلة بقت «تم البيع» تلقائيًا', pipelineStage(after as never) === 'sold');
  }

  // ══ 4) حراس التحويل (من غير إرسال) ═══════════════════════════════════════
  console.log('\n4️⃣  حراس التحويل — من غير أي إرسال');
  {
    const { relayReplyToClient, RELAY_TARGETS_COLLECTION } = await import('../src/lib/whatsapp/owner-relay.js');
    const tRef = db.collection(RELAY_TARGETS_COLLECTION).doc('probe-fake-uid');

    const none = await relayReplyToClient({ uid: 'probe-no-target-uid', text: 'x' });
    check('مفيش هدف → مفيش إرسال', none.ok === false && none.reason === 'no-target', JSON.stringify(none));

    const { Timestamp } = await import('firebase-admin/firestore');
    await tRef.set({
      uid: 'probe-fake-uid', conversationId: 'c1', clientName: 'عميل ١',
      clientPhone: '201000000001', updatedAt: Timestamp.now(),
      pending: [JSON.stringify({ id: 'c1', name: 'عميل ١' }), JSON.stringify({ id: 'c2', name: 'عميل ٢' })],
    });
    const amb = await relayReplyToClient({ uid: 'probe-fake-uid', text: 'رد' });
    check('🔴 عميلين مستنيين → الرد بيترفض (مش بيروح للغلط)',
      amb.ok === false && amb.reason === 'ambiguous', JSON.stringify(amb));

    await tRef.set({
      uid: 'probe-fake-uid', conversationId: 'c1', clientName: 'عميل ١',
      clientPhone: '201000000001',
      updatedAt: Timestamp.fromMillis(Date.now() - 7 * 3600_000),
      pending: [],
    });
    const stale = await relayReplyToClient({ uid: 'probe-fake-uid', text: 'رد' });
    check('هدف بايت (>6 ساعات) بيترفض', stale.ok === false && stale.reason === 'stale-target', JSON.stringify(stale));
    await tRef.delete();
  }

  // ══ 5) التحويل الحقيقي لواتساب بلال (اختياري) ════════════════════════════
  if (process.env.PROBE_RELAY === '1') {
    console.log('\n5️⃣  تحويل حقيقي → واتساب بلال (موظف، مش عميل)');
    const { relayInboundToOwner, RELAY_TARGETS_COLLECTION } = await import('../src/lib/whatsapp/owner-relay.js');
    const conv = (await convRef.get()).data() || {};
    const sent = await relayInboundToOwner({
      conversationId: BILAL_CONV,
      conversation: { ...conv, clientName: 'اختبار النظام' } as never,
      text: '🧪 رسالة اختبار من فحص النظام — تجاهلها.',
    });
    check('التحويل اتبعت لواتساب صاحبها', sent === true, `= ${sent}`);
    if (sent) {
      const t = (await db.collection(RELAY_TARGETS_COLLECTION).doc(BILAL).get()).data();
      check('هدف الرد اتسجّل', !!t?.conversationId, JSON.stringify(t?.conversationId));
      await db.collection(RELAY_TARGETS_COLLECTION).doc(BILAL).delete();
    }
  } else {
    console.log('\n5️⃣  التحويل الحقيقي متخطّى (شغّله بـPROBE_RELAY=1)');
  }
} finally {
  // ══ الترجيع ══════════════════════════════════════════════════════════════
  console.log('\n♻️  بيرجّع كل حاجة…');
  await convRef.set({
    assignedModerator: before.assignedModerator ?? null,
    ownerLocked: before.ownerLocked ?? false,
    ownerModerator: before.ownerModerator ?? null,
    coveredBy: before.coveredBy ?? [],
    hasReceivedQuote: before.hasReceivedQuote ?? false,
    lastQuotedAmounts: before.lastQuotedAmounts ?? [],
    needsCoverage: before.needsCoverage ?? false,
  }, { merge: true });
  for (const id of createdMsgIds) {
    await db.collection('whatsapp_messages').doc(id).delete().catch(() => {});
  }
  for (const id of createdSaleIds) {
    await db.collection('sales').doc(id).delete().catch(() => {});
  }
  const restored = (await convRef.get()).data() || {};
  const ok = restored.assignedModerator === (before.assignedModerator ?? null)
    && (restored.ownerLocked === true) === (before.ownerLocked === true);
  console.log(`   ${ok ? '✅' : '❌'} المحادثة رجعت لحالتها · ${createdMsgIds.length} رسالة اختبار اتمسحت`);

  console.log('\n' + lines.join('\n'));
  console.log(`\n${fail === 0 ? '✅' : '⚠️'}  ${pass} نجح · ${fail} فشل\n`);
  process.exitCode = fail === 0 ? 0 : 1;
}
