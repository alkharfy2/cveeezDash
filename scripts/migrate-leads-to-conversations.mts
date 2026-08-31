/**
 * ترحيل مجموعة `leads` → المحادثات، وبعدين **حذفها نهائيًا**.
 *
 * تشغيل:
 *   npx tsx scripts/migrate-leads-to-conversations.mts            # معاينة بس
 *   npx tsx scripts/migrate-leads-to-conversations.mts --apply    # ينفّذ الترحيل
 *   npx tsx scripts/migrate-leads-to-conversations.mts --apply --delete   # + يمسح المجموعة
 *
 * ── إيه اللي بيترحّل بالظبط ───────────────────────────────────────────────────
 * **حكم البني آدم بس.** المرحلة بتتشتق تلقائيًا من المحادثة دلوقتي
 * (`src/lib/whatsapp/pipeline-stage.ts`)، فنقل كل المراحل كان هيكتب فوق الاشتقاق
 * بقيم قديمة ويقفل النظام على صورة الماضي.
 *
 * بنقل صفّين بس من كل lead، ولما يكون فيهم معلومة الاشتقاق **مش هيوصلها**:
 *   1. `stage: 'lost'` + `lostReason` → `stageOverride` + `lostReason`.
 *      السبب («السعر مرتفع») حكم بشري مالوش أي بديل في المحادثة.
 *   2. `stage: 'thinking'` → `stageOverride`، بس **بس لو** الاشتقاق مش هيوصلها
 *      لوحده (يعني `hasReceivedQuote` مش متحطّة).
 *
 * `stage: 'sold'` **مش** بيترحّل عن قصد: البيع محفوظ أصلاً في `sales` و`tasks`
 * و`ownerLocked`، والاشتقاق بيقراه من هناك. نقله كـoverride كان هيثبّت «تم
 * البيع» على محادثات ممكن تكون اتلغت أو اترجعت فلوسها.
 *
 * `new`/`in_conversation` مش بيترحّلوا: الاشتقاق أدق منهم أصلاً —
 * `moveLeadToInConversation` القديمة كانت بتنقل لـ«في محادثة» على أي رسالة
 * صادرة، حتى لو broadcast أو متابعة آلية.
 *
 * ── الأمان ───────────────────────────────────────────────────────────────────
 * · معاينة افتراضية. الحذف محتاج علمين منفصلين.
 * · بيكتب نسخة JSON كاملة من الـleads قبل أي حذف.
 * · بيقف لو المحادثة المرتبطة مش موجودة (مش بيخترع مستند).
 */
import { writeFileSync } from 'node:fs';
// `@next/env` حزمة CommonJS، فالاستيراد المسمّى (`import { loadEnvConfig }`)
// بيفشل وقت التشغيل في ملف .mts. الاستيراد الافتراضي هو اللي بيعدّي الـinterop.
import nextEnv from '@next/env';
import { cert, initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

// محمّل Next نفسه — بيقرا .env.local و.env بنفس ترتيب أولوية التطبيق.
//
// ⚠️ كان هنا محلّل مكتوب بالإيد وكان **بيفشل بالكامل** على الملفات الحقيقية:
// `.env.local` هنا CRLF، وفي regex بتاع JS الرمز `.` ما بيطابقش `\r`، فالنمط
// `^([A-Z0-9_]+)=(.*)$` كان بيفشل على كل سطر — والنتيجة «محتاج
// FIREBASE_PROJECT_ID» رغم إنه موجود في الملف.
//
// ومكانش هيقف عند كده: المفتاح الخاص سطر واحد بـ1755 حرف بين علامتين
// تنصيص، والاقتباس والهروب فيه محتاجين محلّل حقيقي. CLAUDE.md بيقول ما
// نكررش helper موجود — و`@next/env` موجود في المشروع أصلاً.
nextEnv.loadEnvConfig(process.cwd(), true, { info: () => {}, error: console.error });

const APPLY = process.argv.includes('--apply');
const DELETE = process.argv.includes('--delete');

function initAdmin() {
  if (getApps().length) return;
  const json = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (json) { initializeApp({ credential: cert(JSON.parse(json)) }); return; }
  let privateKey = process.env.FIREBASE_PRIVATE_KEY || '';
  if (privateKey.includes('\\n')) privateKey = privateKey.replace(/\\n/g, '\n');
  privateKey = privateKey.replace(/^["']|["']$/g, '');
  if (!process.env.FIREBASE_PROJECT_ID || !privateKey) {
    throw new Error('محتاج FIREBASE_SERVICE_ACCOUNT أو FIREBASE_PROJECT_ID + FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY');
  }
  initializeApp({
    credential: cert({
      projectId: process.env.FIREBASE_PROJECT_ID,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL!,
      privateKey,
    }),
  });
}

async function main() {
  initAdmin();
  const db = getFirestore();

  const leadsSnap = await db.collection('leads').get();
  console.log(`\n📋 ${leadsSnap.size} lead في المجموعة`);

  // نسخة احتياطية **قبل** أي حاجة.
  const backup = leadsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const backupPath = `leads-backup-${new Date().toISOString().slice(0, 10)}.json`;
  writeFileSync(backupPath, JSON.stringify(backup, null, 2), 'utf8');
  console.log(`💾 نسخة احتياطية: ${backupPath}`);

  const plan: Array<{ leadId: string; convId: string; stage: string; lostReason?: string }> = [];
  const skipped: Record<string, number> = {};
  const bump = (k: string) => { skipped[k] = (skipped[k] || 0) + 1; };

  for (const d of leadsSnap.docs) {
    const l = d.data();
    const convId = l.whatsappConversationId as string | undefined;
    const stage = String(l.stage || '');

    if (!convId) { bump('بلا محادثة مرتبطة'); continue; }
    if (stage === 'sold') { bump("sold (الاشتقاق بيقراها من ownerLocked/sales)"); continue; }
    if (stage === 'new' || stage === 'in_conversation') { bump('الاشتقاق أدق'); continue; }

    const convSnap = await db.collection('whatsapp_conversations').doc(convId).get();
    if (!convSnap.exists) { bump('المحادثة مش موجودة'); continue; }
    const c = convSnap.data() || {};

    if (stage === 'thinking' && c.hasReceivedQuote === true) {
      bump('thinking — الاشتقاق هيوصلها لوحده');
      continue;
    }
    if (stage !== 'thinking' && stage !== 'lost') { bump(`مرحلة غير معروفة: ${stage}`); continue; }

    plan.push({
      leadId: d.id,
      convId,
      stage,
      lostReason: stage === 'lost' ? (l.lostReason as string | undefined) : undefined,
    });
  }

  console.log(`\n✅ هيترحّل: ${plan.length}`);
  for (const [k, v] of Object.entries(skipped)) console.log(`   ⏭️  ${k}: ${v}`);

  if (!APPLY) {
    console.log('\n👀 معاينة بس. ضيف --apply عشان ينفّذ.');
    return;
  }

  let written = 0;
  for (let i = 0; i < plan.length; i += 400) {
    const batch = db.batch();
    for (const p of plan.slice(i, i + 400)) {
      batch.set(db.collection('whatsapp_conversations').doc(p.convId), {
        stageOverride: p.stage,
        stageOverrideBy: 'ترحيل من leads',
        ...(p.lostReason ? { lostReason: p.lostReason } : {}),
      }, { merge: true });
      written++;
    }
    await batch.commit();
  }
  console.log(`\n✍️  اتكتب ${written} تعديل يدوي على المحادثات`);

  if (!DELETE) {
    console.log('\n🗂️  المجموعة `leads` لسه موجودة. ضيف --delete عشان تتمسح.');
    return;
  }

  let deleted = 0;
  for (let i = 0; i < leadsSnap.docs.length; i += 400) {
    const batch = db.batch();
    for (const d of leadsSnap.docs.slice(i, i + 400)) { batch.delete(d.ref); deleted++; }
    await batch.commit();
  }
  console.log(`🗑️  اتمسح ${deleted} lead. المجموعة خلاص.`);
  console.log(`   النسخة الاحتياطية في ${backupPath} لو احتجتها.`);
}

main().catch((e) => { console.error('\n❌ فشل:', e); process.exit(1); });
