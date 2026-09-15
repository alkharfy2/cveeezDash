/**
 * تصليح مهام اتسجّل «تاريخ المهمة» فيها باليوم والشهر مقلوبين.
 *
 *   npx tsx scripts/repair-swapped-task-dates.mts            # معاينة
 *   npx tsx scripts/repair-swapped-task-dates.mts --apply    # تنفيذ
 *
 * ── المشكلة ──────────────────────────────────────────────────────────────────
 * فورم إنشاء المهمة كان بياخد «تاريخ التسليم المتوقع» اللي الـAI بيستخرجه من المحادثة
 * وبيحطّه في «تاريخ المهمة»، والموديل كان بيقلب اليوم والشهر من صيغة 12/7 المصرية:
 * 13 مهمة من 10–14 يوليو 2026 اتسجّلت بتاريخ 2026-10-07 / 11-07 / 12-07 (أكتوبر/نوفمبر/
 * ديسمبر)، فبتتصدّر أي جدول مرتّب بالتاريخ وعمر الدين بتاعها سالب. الكود اتصلّح
 * (المسار ده اتشال)؛ السكريبت ده بيصلّح البيانات.
 *
 * ── القاعدة (ضيّقة عمداً) ────────────────────────────────────────────────────
 * مهمة taskDate أبعد من 20 يوم بعد createdAt، وقلب (شهر↔يوم) بيدّي تاريخ صالح في نطاق
 * [createdAt − 3 أيام, createdAt] بتوقيت القاهرة → taskDate = منتصف ليل القاهرة لليوم
 * المقلوب (نفس اتفاق الفورم الحالي)، وdueDate بتتزحزح بنفس الفرق القديم بينها وبين taskDate.
 */
import nextEnv from '@next/env';
nextEnv.loadEnvConfig(process.cwd(), false, { info: () => {}, error: console.error });
import { cert, initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

const APPLY = process.argv.includes('--apply');
const DAY = 86_400_000;
const CAIRO_OFFSET_H = 3; // يوليو = توقيت صيفي UTC+3

if (!getApps().length) {
  const pk = (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n').replace(/^["']|["']$/g, '');
  initializeApp({ credential: cert({
    projectId: process.env.FIREBASE_PROJECT_ID!,
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL!,
    privateKey: pk,
  }) });
}
const db = getFirestore();

const toDate = (v: unknown): Date | null =>
  v instanceof Timestamp ? v.toDate() : typeof v === 'string' ? new Date(v) : null;

/** منتصف ليل القاهرة ليوم y-m-d كـ Date (UTC) */
const cairoMidnight = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d) - CAIRO_OFFSET_H * 3600_000);

async function main() {
  // taskDate بعد النهارده = مستحيل لمهمة اتعملت قبل كده (المهام بتتعمل يوم البيع)
  const snap = await db.collection('tasks').where('taskDate', '>', Timestamp.now()).get();
  console.log(`فحص ${snap.size} مهمة بتاريخ مهمة في المستقبل…\n`);

  type Fix = { id: string; taskId: string; client: string; created: string; oldTask: Date; oldDue: Date | null; newTask: Date; newDue: Date | null };
  const fixes: Fix[] = [];
  const skipped: string[] = [];

  for (const doc of snap.docs) {
    const t = doc.data();
    const created = toDate(t.createdAt);
    const oldTask = toDate(t.taskDate);
    const oldDue = toDate(t.dueDate);
    const label = `${t.taskId} | ${t.clientName} | created ${created?.toISOString().slice(0, 10)} | taskDate ${oldTask?.toISOString().slice(0, 10)}`;
    if (!created || !oldTask || t.deleted === true) { skipped.push(label + ' (بيانات ناقصة)'); continue; }
    if (oldTask.getTime() - created.getTime() < 20 * DAY) { skipped.push(label + ' (مش بعيد كفاية — مش قلب)'); continue; }

    // قلب شهر↔يوم على التاريخ المخزّن (UTC — اتخزّن كمنتصف ليل UTC وقتها)
    const y = oldTask.getUTCFullYear();
    const storedMonth = oldTask.getUTCMonth() + 1;
    const storedDay = oldTask.getUTCDate();
    if (storedMonth > 12 || storedDay > 12) { skipped.push(label + ' (القلب مش صالح)'); continue; }
    const newTask = cairoMidnight(y, storedDay, storedMonth); // الشهر الحقيقي = اليوم المخزّن

    // لازم يقع في [createdAt − 3 أيام, createdAt] بتوقيت القاهرة
    const createdCairoDay = Math.floor((created.getTime() + CAIRO_OFFSET_H * 3600_000) / DAY);
    const newCairoDay = Math.floor((newTask.getTime() + CAIRO_OFFSET_H * 3600_000) / DAY);
    if (newCairoDay > createdCairoDay || createdCairoDay - newCairoDay > 3) { skipped.push(label + ` (القلب ${newTask.toISOString().slice(0, 10)} مش قريب من الإنشاء)`); continue; }

    const newDue = oldDue ? new Date(newTask.getTime() + (oldDue.getTime() - oldTask.getTime())) : null;
    fixes.push({ id: doc.id, taskId: t.taskId, client: t.clientName, created: created.toISOString().slice(0, 10), oldTask, oldDue, newTask, newDue });
  }

  console.log(`── هيتصلّحوا (${fixes.length}) ──`);
  for (const f of fixes) {
    console.log(`  ${f.id}  #${f.taskId}  ${f.client}  [created ${f.created}]`);
    console.log(`      taskDate ${f.oldTask.toISOString()} → ${f.newTask.toISOString()}`);
    if (f.oldDue && f.newDue) console.log(`      dueDate  ${f.oldDue.toISOString()} → ${f.newDue.toISOString()}`);
  }
  console.log(`\n── متسابين (${skipped.length}) ──`);
  for (const s of skipped) console.log('  ' + s);

  if (!APPLY) { console.log('\n(معاينة فقط — شغّل بـ --apply للتنفيذ)'); return; }

  const batch = db.batch();
  for (const f of fixes) {
    batch.update(db.collection('tasks').doc(f.id), {
      taskDate: Timestamp.fromDate(f.newTask),
      ...(f.newDue ? { dueDate: Timestamp.fromDate(f.newDue) } : {}),
      updatedAt: Timestamp.now(),
      // للمراجعة
      taskDateRepair: {
        at: Timestamp.now(),
        reason: 'day/month swap (AI-extracted delivery date was written into taskDate)',
        prevTaskDate: Timestamp.fromDate(f.oldTask),
        ...(f.oldDue ? { prevDueDate: Timestamp.fromDate(f.oldDue) } : {}),
      },
    });
  }
  await batch.commit();
  console.log(`\n✅ اتصلّحت ${fixes.length} مهمة`);
}

main().catch(e => { console.error(e); process.exit(1); });
