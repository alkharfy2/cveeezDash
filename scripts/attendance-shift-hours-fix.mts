// Oct-2026 fix: shift_settings/config was saved Aug-5 as morning 8→16 / evening 16→24 (the
// AI-evening experiment) and kept overriding the owner's real hours 9→17 / 17→24. Every
// check-in since was judged against a deadline one hour too early.
//
//   npx tsx scripts/attendance-shift-hours-fix.mts            → dry run (prints, writes nothing)
//   npx tsx scripts/attendance-shift-hours-fix.mts --apply    → sets the config + lowers lateMinutes
//   npx tsx scripts/attendance-shift-hours-fix.mts --month=2026-09   (default: 2026-10)
//
// The backfill only ever LOWERS a recorded lateness, never raises one, and keeps the old value
// in `lateFix.prevLateMinutes` so the change is auditable and reversible.
import nextEnv from '@next/env';
nextEnv.loadEnvConfig(process.cwd(), false, { info: () => {}, error: console.error });
import { cert, initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import * as tzNs from '../src/lib/tz.ts';

// tsx loads src/ as CommonJS, so named exports arrive on `default`.
const tz = ((tzNs as unknown as { default?: typeof tzNs }).default ?? tzNs) as typeof tzNs;
const { businessStartOfDayMsForYmd, formatBusinessTime } = tz;

const t = (k: string) => (process.env[k] || '').trim();
if (!getApps().length) {
  initializeApp({
    credential: cert({
      projectId: t('FIREBASE_PROJECT_ID'),
      clientEmail: t('FIREBASE_CLIENT_EMAIL'),
      privateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n').replace(/^["']|["']$/g, ''),
    }),
  });
}
const db = getFirestore();
const APPLY = process.argv.includes('--apply');
const month = process.argv.find((a) => a.startsWith('--month='))?.slice(8) || '2026-10';
const H = 3_600_000;
const OLD_STARTS = [8, 16];   // the stale config's morning / evening starts
const SHIFT_MOVE_H = 1;       // both moved one hour later (9 / 17)

const salary = await db.doc(`salaries/${month}`).get();
console.log(`month ${month} — salaries doc finalized: ${salary.get('finalized') === true}`);

const cfgRef = db.doc('shift_settings/config');
const cfg = (await cfgRef.get()).data() || {};
console.log('config now:', JSON.stringify({ morning: cfg.morning, evening: cfg.evening, night: cfg.night }));

const att = (await db.doc('attendance_settings/config').get()).data() || {};
const grace = Number(att.graceMinutes ?? 9);
console.log('grace minutes:', grace);

const snap = await db.collection('employee_attendance')
  .where('__name__', '>=', `${month}-01`).where('__name__', '<', `${month}-99`).get();

let changed = 0;
let minutesRemoved = 0;
const writes: Array<() => Promise<unknown>> = [];
for (const d of snap.docs) {
  const r = d.data();
  const late = Number(r.lateMinutes) || 0;
  const inMs = r.checkInAt?.toMillis?.() as number | undefined;
  if (late <= 0 || !inMs || r.lateFix) continue;
  const ymd = d.id.slice(0, 10);
  const dayStart = businessStartOfDayMsForYmd(ymd);
  // Recover the deadline the record was judged against: the stale start closest to
  // checkIn − lateMinutes.
  const implied = inMs - late * 60_000;
  const oldDeadline = OLD_STARTS.map((h) => dayStart + h * H)
    .sort((a, b) => Math.abs(a - implied) - Math.abs(b - implied))[0];
  if (Math.abs(oldDeadline - implied) > 2 * 60_000) {
    console.log('  skip (deadline not recognised)', d.id, r.name, formatBusinessTime(inMs), 'late', late);
    continue;
  }
  const newDeadline = oldDeadline + SHIFT_MOVE_H * H;
  const graceEnd = Math.max(newDeadline + grace * 60_000, Number(r.lateExtendedUntilMs) || 0);
  const newLate = inMs <= graceEnd ? 0 : Math.max(1, Math.round((inMs - newDeadline) / 60_000));
  if (newLate >= late) continue;
  changed++;
  minutesRemoved += late - newLate;
  console.log(
    ' ', ymd, String(r.name).slice(0, 22).padEnd(23), 'in', formatBusinessTime(inMs),
    'deadline', formatBusinessTime(oldDeadline), '→', formatBusinessTime(newDeadline),
    'late', late, '→', newLate,
  );
  writes.push(() => d.ref.set({
    late: newLate > 0,
    lateMinutes: newLate > 0 ? newLate : null,
    lateFix: {
      prevLateMinutes: late,
      reason: 'shift_settings كانت 8→16 / 16→24 بدل 9→17 / 17→24',
      at: Timestamp.now(),
    },
    history: FieldValue.arrayUnion({
      at: Timestamp.now(), intent: 'late_fix', status: String(r.status),
      text: `تصحيح التأخير ${late}→${newLate} دقيقة (مواعيد الشيفت كانت متسجّلة بدري ساعة)`,
    }),
  }, { merge: true }));
}
console.log(`\n${changed} day(s) to correct, ${minutesRemoved} late minutes removed in total.`);

if (!APPLY) {
  console.log('\nDry run — nothing written. Re-run with --apply.');
  process.exit(0);
}

if (cfg.morning?.startHour !== 9 || cfg.morning?.endHour !== 17 || cfg.evening?.startHour !== 17 || cfg.evening?.endHour !== 24) {
  await cfgRef.set({
    morning: { startHour: 9, endHour: 17 },
    evening: { startHour: 17, endHour: 24 },
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });
  console.log('shift_settings/config → morning 9→17, evening 17→24');
}
for (const w of writes) await w();
console.log(`wrote ${writes.length} attendance day(s).`);
process.exit(0);
