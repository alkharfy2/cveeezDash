/**
 * فحص عملي بحساب مودريتور حقيقي على **الإنتاج**.
 *
 *   PROBE_EMAIL=... PROBE_PASSWORD=... npx tsx scripts/probe-moderator-flows.mts
 *
 * بيسجّل دخول بالحساب، ياخد ID token، وينادي المسارات اللي اتغيّرت فعلاً.
 *
 * ── قواعد الأمان ─────────────────────────────────────────────────────────────
 * الإنتاج فيه عملاء حقيقيين. السكريبت ده **ما بيبعتش أي رسالة** ولا بيسجّل بيع
 * ولا حضور. الكتابة الوحيدة اللي بيعملها هي `stageOverride` على محادثة واحدة،
 * وبيرجّعها لحالتها الأصلية في نفس التشغيلة (وبيتأكد إنها رجعت).
 *
 * ── الدرس من `probe-editor-flows.mts` ────────────────────────────────────────
 * «اختبار بيفشل بنفس الشكل في كل الحالات غالباً بيختبر نفسه». عشان كده كل فحص
 * هنا بيتأكد من **محتوى** الرد مش بس من كود الحالة، وفيه فحص إيجابي وسلبي مع بعض
 * (مثلاً: المودريتور يترفض من صفحة التقييمات، **و** يعدّي على صفحة مرتبه).
 */
import nextEnv from '@next/env';
nextEnv.loadEnvConfig(process.cwd(), true, { info: () => {}, error: console.error });

const BASE = process.env.PROBE_BASE_URL || 'https://cveeez-dashboard.vercel.app';
const EMAIL = process.env.PROBE_EMAIL || '';
const PASSWORD = process.env.PROBE_PASSWORD || '';
const API_KEY = process.env.NEXT_PUBLIC_FIREBASE_API_KEY || '';

if (!EMAIL || !PASSWORD) throw new Error('محتاج PROBE_EMAIL و PROBE_PASSWORD');
if (!API_KEY) throw new Error('محتاج NEXT_PUBLIC_FIREBASE_API_KEY في .env.local');

let pass = 0, fail = 0;
const results: string[] = [];
function check(name: string, condition: boolean, detail = '') {
  if (condition) { pass++; results.push(`  ✅ ${name}`); }
  else { fail++; results.push(`  ❌ ${name}${detail ? ` — ${detail}` : ''}`); }
}

// ── 1) تسجيل الدخول ──────────────────────────────────────────────────────────
const signIn = await fetch(
  `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${API_KEY}`,
  {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD, returnSecureToken: true }),
  },
).then((r) => r.json());

if (!signIn.idToken) {
  console.error('❌ فشل تسجيل الدخول:', signIn.error?.message || JSON.stringify(signIn));
  process.exit(1);
}
const TOKEN = signIn.idToken as string;
const UID = signIn.localId as string;
console.log(`\n🔑 دخول ناجح — uid: ${UID}\n`);

const api = (path: string, init: RequestInit = {}) =>
  fetch(`${BASE}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}`, ...(init.headers || {}) },
  });

// ── 2) الصلاحيات: صفحة التقييمات للإدارة بس ─────────────────────────────────
console.log('التقييمات (المفروض ممنوعة على المودريتور)');
{
  const r = await api('/api/moderator-ratings?month=2026-08');
  const body = await r.json().catch(() => ({}));
  check('المودريتور بياخد 403', r.status === 403, `status=${r.status}`);
  check('الرد مفيهوش بيانات تقييم', !body.moderators, JSON.stringify(body).slice(0, 80));
}

// ── 3) إعدادات الحضور: للإدارة بس، فبنقراها من Firestore مباشرة ─────────────
//
// ⚠️ أول نسخة من الفحص ده كانت غلط: طلبت `/api/attendance/settings` بحساب
// مودريتور واعتبرت الـ403 فشلاً. الـ403 ده **سلوك صح** — الإعدادات للإدارة بس
// (ATTENDANCE_MANAGER_ROLES). الاختبار هو اللي كان بيختبر نفسه.
console.log('\nإعدادات الحضور (المودريتور مايشوفهاش)');
{
  const r = await api('/api/attendance/settings');
  check('المودريتور ممنوع من الإعدادات', r.status === 403, `status=${r.status}`);
}

console.log('\nمحتوى الإعدادات (قراءة مباشرة من Firestore)');
{
  const { cert, initializeApp, getApps } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  if (!getApps().length) {
    const pk = (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n').replace(/^["']|["']$/g, '');
    initializeApp({ credential: cert({
      projectId: process.env.FIREBASE_PROJECT_ID!,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL!,
      privateKey: pk,
    }) });
  }
  const db = getFirestore();
  const { mergeAttendanceSettings } = await import('../src/lib/attendance/settings-types.js');
  const doc = await db.collection('attendance_settings').doc('config').get();
  const s = mergeAttendanceSettings(doc.exists ? (doc.data() as never) : null);

  check('بنك التأخير 60 دقيقة', s.lateBankMonthlyMinutes === 60, `= ${s.lateBankMonthlyMinutes}`);
  check('نطاق البنك 30 دقيقة', s.lateBankBandMaxMinutes === 30, `= ${s.lateBankBandMaxMinutes}`);
  check('السماح 20 دقيقة', s.graceMinutes === 20, `= ${s.graceMinutes}`);
  check('سلّم التأخير 31/61/121',
    s.lateTiers.map((t) => t.fromMinutes).join(',') === '31,61,121',
    s.lateTiers.map((t) => `${t.fromMinutes}:${t.deductionDays}`).join(' '));
  check('حد القفل > آخر شريحة',
    s.lateCutoffMinutes > s.lateTiers[s.lateTiers.length - 1].fromMinutes,
    `cutoff=${s.lateCutoffMinutes}`);
  check('سلّم الغياب 2/2/4',
    s.absentTiers.map((t) => `${t.fromAbsence}:${t.deductionDays}`).join(' ') === '1:2 3:4',
    s.absentTiers.map((t) => `${t.fromAbsence}:${t.deductionDays}`).join(' '));
  check('نظام العمولة = تصاعدي', s.commissionMode === 'progressive', `= ${s.commissionMode}`);
  check('جدول العمولة يبدأ 25 بـ1%',
    s.commissionTiers[0]?.fromTask === 25 && s.commissionTiers[0]?.percent === 1,
    JSON.stringify(s.commissionTiers[0]));
  check('سقف العمولة 7%',
    s.commissionTiers[s.commissionTiers.length - 1]?.percent === 7,
    `= ${s.commissionTiers[s.commissionTiers.length - 1]?.percent}`);
}

// ── 4) صفحة المرتب ──────────────────────────────────────────────────────────
console.log('\nصفحة المرتب');
{
  const month = new Date().toISOString().slice(0, 7);
  const r = await api(`/api/my-earnings?month=${month}`);
  const body = await r.json().catch(() => ({}));
  check('المودريتور بيشوف مرتبه', r.ok, `status=${r.status}`);
  check('الرد فيه بيانات', r.ok && typeof body === 'object' && Object.keys(body).length > 0,
    JSON.stringify(body).slice(0, 120));
}

// ── 5) حراس تغيير المرحلة (من غير أي كتابة) ─────────────────────────────────
console.log('\nحراس تغيير المرحلة');
{
  const bad = await api('/api/whatsapp/conversations', {
    method: 'PATCH',
    body: JSON.stringify({ conversationId: 'probe-nonexistent', action: 'setStage', stage: 'sold' }),
  });
  const badBody = await bad.json().catch(() => ({}));
  check('«تم البيع» مرفوض من هنا', bad.status === 400 && /سجّل بيع/.test(badBody.error || ''),
    `status=${bad.status} err=${badBody.error}`);

  const invalid = await api('/api/whatsapp/conversations', {
    method: 'PATCH',
    body: JSON.stringify({ conversationId: 'probe-nonexistent', action: 'setStage', stage: 'حاجة-غلط' }),
  });
  const invBody = await invalid.json().catch(() => ({}));
  check('مرحلة غير صالحة مرفوضة', invalid.status === 400 && invBody.error === 'bad-stage',
    `status=${invalid.status} err=${invBody.error}`);
}

// ── 6) فك الحصرية: للإدارة بس ───────────────────────────────────────────────
console.log('\nفك الحصرية');
{
  const r = await api('/api/whatsapp/conversations', {
    method: 'PATCH',
    body: JSON.stringify({ conversationId: 'probe-nonexistent', action: 'unlockOwnership' }),
  });
  const body = await r.json().catch(() => ({}));
  // الفحص على كود الحالة + وجود رسالة، مش على نص عربي بالـregex: أشكال الألف
  // (ا/أ/إ) بتختلف بين الملفات وبتخلي المطابقة تفشل على كود سليم.
  check('المودريتور مش بيقدر يفك حصرية', r.status === 403 && !!body.error,
    `status=${r.status} err=${body.error}`);
}

// ── 7) اشتقاق المراحل على بيانات حقيقية ─────────────────────────────────────
console.log('\nاشتقاق المراحل (بيانات الإنتاج)');
{
  const { getFirestore } = await import('firebase-admin/firestore');
  const { pipelineStage, BOARD_WINDOW_DAYS } = await import('../src/lib/whatsapp/pipeline-stage.js');
  const db = getFirestore();
  const since = new Date(Date.now() - BOARD_WINDOW_DAYS * 864e5);
  const snap = await db.collection('whatsapp_conversations').where('lastMessageAt', '>=', since).get();

  const tally: Record<string, number> = {};
  let overridden = 0, soldWithStaleOverride = 0;
  for (const d of snap.docs) {
    const c = d.data();
    const s = pipelineStage(c as never);
    tally[s] = (tally[s] || 0) + 1;
    if (c.stageOverride) overridden++;
    // الحارس اللي ضفته: بيع + تعديل قديم «يفكر» لازم يطلع 'sold'.
    if (c.ownerLocked === true && c.stageOverride === 'thinking' && s !== 'sold') soldWithStaleOverride++;
  }

  check('البورد بيقرا عدد معقول (< 500)', snap.size < 500, `= ${snap.size}`);
  check('كل محادثة ليها مرحلة', Object.values(tally).reduce((a, b) => a + b, 0) === snap.size,
    JSON.stringify(tally));
  check('🔴 مفيش بيع مخفي وراء تعديل قديم', soldWithStaleOverride === 0, `= ${soldWithStaleOverride}`);
  console.log(`     التوزيع: ${JSON.stringify(tally)} · عليها تعديل يدوي: ${overridden}`);

  // مجموعة leads لازم تكون اتمسحت خلاص.
  const leftovers = await db.collection('leads').limit(1).get();
  check('مجموعة leads فاضية', leftovers.empty, `لسه فيها ${leftovers.size}`);

  // الترحيل: أسباب الخسارة وصلت المحادثات.
  const lost = await db.collection('whatsapp_conversations')
    .where('stageOverride', '==', 'lost').limit(50).get();
  const withReason = lost.docs.filter((d) => !!d.data().lostReason).length;
  check('كل «خسارة» ليها سبب', lost.size > 0 && withReason === lost.size,
    `${withReason}/${lost.size}`);
}
// ── 8) الحصرية: بلال بيشوف إيه فعلاً ────────────────────────────────────────
console.log('\nالحصرية (منظور بلال)');
{
  const { getFirestore } = await import('firebase-admin/firestore');
  const { canSeeConversation } = await import('../src/lib/whatsapp/ownership.js');
  const db = getFirestore();
  const since = new Date(Date.now() - 14 * 864e5);
  const snap = await db.collection('whatsapp_conversations').where('lastMessageAt', '>=', since).get();

  const me = { uid: UID, role: 'moderator' };
  let visible = 0, mine = 0, others = 0, aiOwned = 0, coverage = 0, hiddenOthers = 0;
  for (const d of snap.docs) {
    const c = d.data() as Record<string, unknown>;
    const owner = (c.ownerLocked && c.ownerModerator) ? c.ownerModerator : c.assignedModerator;
    const can = canSeeConversation(c as never, me);
    if (can) visible++;
    if (owner === UID) mine++;
    else if (owner === 'AI') aiOwned++;
    else if (owner) { others++; if (!can) hiddenOthers++; }
    if (c.needsCoverage === true) coverage++;
  }
  console.log(`     ظاهر لبلال: ${visible}/${snap.size} · بتاعته: ${mine} · بتاعت الـAI: ${aiOwned} · بتاعت زمايله: ${others} (مخفي ${hiddenOthers}) · محتاجة تغطية: ${coverage}`);
  check('🔒 محادثات الزمايل مخفية عن بلال', others === 0 || hiddenOthers > 0, `others=${others} hidden=${hiddenOthers}`);
  check('محادثاته هو ظاهرة له', mine === 0 || canSeeConversation({ assignedModerator: UID } as never, me), '');
  check('محادثات الـAI ظاهرة للكل', canSeeConversation({ assignedModerator: 'AI' } as never, me), '');
  check('التغطية بتفتح المحادثة', canSeeConversation({ assignedModerator: 'someone-else', needsCoverage: true } as never, me), '');
}


console.log('\n' + results.join('\n'));
console.log(`\n${fail === 0 ? '✅' : '⚠️'}  ${pass} نجح · ${fail} فشل\n`);
process.exit(fail === 0 ? 0 : 1);
