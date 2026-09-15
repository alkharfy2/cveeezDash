/**
 * تصليح المهام اللي اتربطت فيها «رسالة SMS للدفعة الثانية» من غير ما مبلغها يتحسب.
 *
 *   npx tsx scripts/backfill-second-payment.mts                     # معاينة
 *   npx tsx scripts/backfill-second-payment.mts --apply             # تنفيذ الكل
 *   npx tsx scripts/backfill-second-payment.mts --apply --only=ID1,ID2   # مهام محددة (doc ids)
 *
 * ── المشكلة ──────────────────────────────────────────────────────────────────
 * فورم إنشاء المهمة (وصفحة التعديل) كانوا بيربطوا رسالة الدفعة الثانية بالمهمة
 * وبيتحققوا إن مبلغها بيطابق «المتبقي» — وبعدين بيحفظوا financialPaid = الدفعة
 * الأولى بس وpaymentStatus = partial. النتيجة: عميل دفع 100 + 150 بيظهر في
 * «المستحقات والديون» بـ150 متبقي، والإيراد/المرتبات بتتحسب على 100.
 * الكود اتصلّح (create-task + edit بيسجّلوا مبلغ الرسالة الثانية عبر add-payment)؛
 * السكريبت ده بيصلّح اللي اتسجّل قبل كده.
 *
 * ── القاعدة ──────────────────────────────────────────────────────────────────
 * مهمة paymentStatus ∈ {unpaid, partial} ومش ملغية وعليها linkedSmsPaymentId2
 * ومتبقي > 0، ومبلغ الرسالة الثانية بيطابق المتبقي (فرق ≤ 5 جنيه أو ≤ 2%) →
 *   financialPaid += مبلغ الرسالة (مش أكتر من الإجمالي)، وإعادة حساب المتبقي والحالة.
 * لو المبلغ ما بيطابقش المتبقي (الرسالة اتربطت بعد ما الدفعة اتسجّلت فعلاً) → بيتسابوا.
 */
import nextEnv from '@next/env';
nextEnv.loadEnvConfig(process.cwd(), false, { info: () => {}, error: console.error });
import { cert, initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

const APPLY = process.argv.includes('--apply');
const onlyArg = process.argv.find(a => a.startsWith('--only='));
const ONLY = onlyArg ? new Set(onlyArg.slice('--only='.length).split(',').map(s => s.trim()).filter(Boolean)) : null;

if (!getApps().length) {
  const pk = (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n').replace(/^["']|["']$/g, '');
  initializeApp({ credential: cert({
    projectId: process.env.FIREBASE_PROJECT_ID!,
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL!,
    privateKey: pk,
  }) });
}
const db = getFirestore();

// نفس تسامح الفورم (sms-matching-service.smsAmountMatches)
const matches = (smsAmount: number, expected: number) => {
  const diff = Math.abs(smsAmount - expected);
  return diff <= 5 || diff <= expected * 0.02;
};

async function main() {
  const snap = await db.collection('tasks').where('paymentStatus', 'in', ['unpaid', 'partial']).get();
  console.log(`فحص ${snap.size} مهمة (unpaid/partial)…\n`);

  type Fix = { id: string; taskId: string; client: string; total: number; paid: number; remaining: number; smsId: string; smsAmount: number; newPaid: number; newRemaining: number; newStatus: string; created: string };
  const fixes: Fix[] = [];
  const skipped: string[] = [];

  for (const d of snap.docs) {
    const t = d.data();
    if (t.deleted === true || t.status === 'cancelled') continue;
    const smsId: string | null = t.linkedSmsPaymentId2 || null;
    if (!smsId) continue;
    if (ONLY && !ONLY.has(d.id)) continue;

    const total = Number(t.financialTotal) || 0;
    const paid = Number(t.financialPaid) || 0;
    const remaining = t.financialRemaining != null ? Number(t.financialRemaining) || 0 : total - paid;
    if (remaining <= 0) continue;

    const sms = await db.collection('sms_payments').doc(smsId).get();
    const smsAmount = sms.exists ? Number(sms.data()?.extractedAmount) || 0 : 0;
    const created = t.createdAt instanceof Timestamp ? t.createdAt.toDate().toISOString().slice(0, 10) : '?';
    const label = `${t.taskId} | ${t.clientName} | ${total}/${paid}/${remaining} | sms2=${smsAmount || '?'} | ${created}`;

    if (!smsAmount || !matches(smsAmount, remaining)) { skipped.push(label); continue; }

    const newPaid = Math.min(total, paid + smsAmount);
    const newRemaining = total - newPaid;
    const newStatus = newRemaining <= 1e-9 ? 'paid' : newPaid > 0 ? 'partial' : 'unpaid';
    fixes.push({ id: d.id, taskId: t.taskId, client: t.clientName, total, paid, remaining, smsId, smsAmount, newPaid, newRemaining, newStatus, created });
  }

  console.log(`── هيتصلّحوا (${fixes.length}) ──`);
  for (const f of fixes) {
    console.log(`  ${f.id}  #${f.taskId}  ${f.client}  [${f.created}]`);
    console.log(`      ${f.total} / ${f.paid} → ${f.newPaid}   متبقي ${f.remaining} → ${f.newRemaining}   ${f.newStatus}   (sms2 ${f.smsId} = ${f.smsAmount})`);
  }
  console.log(`\n── متسابين: الرسالة الثانية مش مطابقة للمتبقي (${skipped.length}) ──`);
  for (const s of skipped) console.log('  ' + s);

  if (!APPLY) { console.log('\n(معاينة فقط — شغّل بـ --apply للتنفيذ)'); return; }

  const batch = db.batch();
  for (const f of fixes) {
    batch.update(db.collection('tasks').doc(f.id), {
      financialPaid: f.newPaid,
      financialRemaining: f.newRemaining,
      paymentStatus: f.newStatus,
      updatedAt: Timestamp.now(),
      // للمراجعة: إيه اللي كان قبل التصليح
      secondPaymentBackfill: { at: Timestamp.now(), prevPaid: f.paid, prevRemaining: f.remaining, smsId: f.smsId, smsAmount: f.smsAmount },
    });
  }
  await batch.commit();
  console.log(`\n✅ اتصلّحت ${fixes.length} مهمة`);
}

main().catch(e => { console.error(e); process.exit(1); });
