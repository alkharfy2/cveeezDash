/**
 * قفل التصعيدات المتراكمة اللي محدش قفلها أبداً.
 *
 *   npx tsx scripts/backfill-escalations.mts            # معاينة
 *   npx tsx scripts/backfill-escalations.mts --apply    # تنفيذ
 *
 * ── المشكلة ──────────────────────────────────────────────────────────────────
 * `createEscalation` بيكتب مستند في `escalations` بحالة pending/assigned، ومفيش
 * حاجة في المشروع كانت بتقفله: `resolveEscalation` مش متنادى من أي مكان، و`escalated`
 * على المحادثة كان بيتمسح في مكان واحد بس (الـAI وهو بيرجع يشتغل بعد 24 ساعة).
 * القياس 13-Sep-2026: 123 معلّق + 351 مسنود مقابل 6 مقفولين (كلهم يدوي من MCP)،
 * و423 محادثة عليها `escalated: true` أغلبها من شهور.
 *
 * الكود اتصلّح (messages.ts بيقفل التصعيد بأول رد بشري، وai-handler بيقفله لما يرجع
 * يشتغل)، بس ده بيشتغل من النهارده — السكريبت ده بيقفل اللي فات.
 *
 * ── القاعدة ──────────────────────────────────────────────────────────────────
 * لكل محادثة عليها `escalated: true` ولكل مستند تصعيد مفتوح:
 *   · بني آدم رد بعد التصعيد (`lastHumanReplyAt > escalatedAt`)  → مقفول: human_replied
 *   · التصعيد أقدم من ٧ أيام ومحدش رد                          → مقفول: expired_unserviced
 *   · التصعيد جديد ومحدش رد لسه                                  → يفضل مفتوح (ده الحقيقي)
 */
import nextEnv from '@next/env';
nextEnv.loadEnvConfig(process.cwd(), false, { info: () => {}, error: console.error });
import { cert, initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore, Timestamp, type DocumentSnapshot } from 'firebase-admin/firestore';

const APPLY = process.argv.includes('--apply');
const STALE_MS = 7 * 24 * 60 * 60_000;
const RESOLVED_BY = 'backfill-2026-09-13';

if (!getApps().length) {
  const pk = (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n').replace(/^["']|["']$/g, '');
  initializeApp({ credential: cert({
    projectId: process.env.FIREBASE_PROJECT_ID!,
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL!,
    privateKey: pk,
  }) });
}
const db = getFirestore();
const now = Timestamp.now();
const nowMs = Date.now();

const ms = (v: unknown): number => (v as { toMillis?: () => number } | undefined)?.toMillis?.() ?? 0;

type Verdict = 'human_replied' | 'expired_unserviced' | 'keep';
/** بني آدم رد بعد وقت التصعيد → اتخدم. أقدم من أسبوع بلا رد → بايت. غير كده → حقيقي. */
function judge(escalatedAtMs: number, conv: FirebaseFirestore.DocumentData | undefined): Verdict {
  const humanMs = ms(conv?.lastHumanReplyAt);
  if (humanMs && humanMs > escalatedAtMs) return 'human_replied';
  if (!escalatedAtMs || nowMs - escalatedAtMs > STALE_MS) return 'expired_unserviced';
  return 'keep';
}

// ── 1. المستندات المفتوحة + المحادثات المتصعّدة ────────────────────────────
const [openSnap, escConvSnap] = await Promise.all([
  db.collection('escalations').where('status', 'in', ['pending', 'assigned']).get(),
  db.collection('whatsapp_conversations').where('escalated', '==', true).get(),
]);
console.log(`\n🔎 ${openSnap.size} تصعيد مفتوح (pending/assigned) · ${escConvSnap.size} محادثة عليها escalated:true`);

const convs = new Map<string, FirebaseFirestore.DocumentData>();
escConvSnap.docs.forEach((d) => convs.set(d.id, d.data()));

// محادثات التصعيدات المفتوحة اللي مش متصعّدة دلوقتي (العَلَم اتمسح من الـAI بعد 24 ساعة)
const missing = [...new Set(openSnap.docs.map((d) => d.data().conversationId as string))]
  .filter((id) => id && !convs.has(id));
for (let i = 0; i < missing.length; i += 100) {
  const refs = missing.slice(i, i + 100).map((id) => db.collection('whatsapp_conversations').doc(id));
  const snaps: DocumentSnapshot[] = await db.getAll(...refs);
  snaps.forEach((s) => { if (s.exists) convs.set(s.id, s.data()!); });
}

// ── 2. الحكم ────────────────────────────────────────────────────────────────
const escPlan: Array<{ id: string; verdict: Exclude<Verdict, 'keep'> }> = [];
const keptOpen: Array<{ id: string; conv: string; reason: string; at: string; name: string }> = [];
for (const d of openSnap.docs) {
  const e = d.data();
  const conv = convs.get(e.conversationId as string);
  const verdict = judge(ms(e.createdAt), conv);
  if (verdict === 'keep' && conv?.escalated === true) {
    keptOpen.push({
      id: d.id, conv: e.conversationId as string, reason: e.reason as string,
      at: (e.createdAt as Timestamp).toDate().toISOString().slice(0, 16), name: (e.clientName as string) || '',
    });
    continue;
  }
  // العَلَم اتمسح من المحادثة أصلاً (auto-resume) → المستند مالوش معنى يفضل مفتوح
  escPlan.push({ id: d.id, verdict: verdict === 'keep' ? 'expired_unserviced' : verdict });
}

const convPlan: Array<{ id: string; verdict: Exclude<Verdict, 'keep'> }> = [];
for (const d of escConvSnap.docs) {
  const c = d.data();
  // مسار الكلمة المفتاحية بيرفع العَلَم من غير مستند؛ لو `escalatedAt` ناقص نرجع لوقت المستند
  const escDoc = c.escalationId ? openSnap.docs.find((x) => x.id === c.escalationId) : undefined;
  const atMs = ms(c.escalatedAt) || ms(escDoc?.data().createdAt);
  const verdict = judge(atMs, c);
  if (verdict === 'keep') continue;
  convPlan.push({ id: d.id, verdict });
}

const count = (arr: Array<{ verdict: string }>, v: string) => arr.filter((x) => x.verdict === v).length;
console.log(`\n📋 تصعيدات هتتقفل: ${escPlan.length}  (رد بشري: ${count(escPlan, 'human_replied')} · بايتة: ${count(escPlan, 'expired_unserviced')})`);
console.log(`📋 محادثات هيتشال منها escalated: ${convPlan.length}  (رد بشري: ${count(convPlan, 'human_replied')} · بايتة: ${count(convPlan, 'expired_unserviced')})`);
console.log(`\n⚠️  هتفضل مفتوحة (حقيقية — أقل من أسبوع ومحدش رد): ${keptOpen.length}`);
for (const k of keptOpen) console.log(`   ${k.at}  ${k.conv}  ${k.reason.padEnd(18)} ${k.name}`);

if (!APPLY) {
  console.log('\n(معاينة بس — شغّل بـ --apply للتنفيذ)\n');
  process.exit(0);
}

// ── 3. التنفيذ على دفعات ─────────────────────────────────────────────────────
let batch = db.batch();
let n = 0;
const flush = async () => { if (n) { await batch.commit(); batch = db.batch(); n = 0; } };
const add = async (fn: () => void) => { fn(); if (++n >= 400) await flush(); };

for (const p of escPlan) {
  await add(() => batch.update(db.collection('escalations').doc(p.id), {
    status: 'resolved', resolvedAt: now, resolvedBy: RESOLVED_BY, resolution: 'backfill', backfillVerdict: p.verdict,
  }));
}
for (const p of convPlan) {
  await add(() => batch.update(db.collection('whatsapp_conversations').doc(p.id), { escalated: false, updatedAt: now }));
}
await flush();
console.log(`\n✅ اتقفل ${escPlan.length} تصعيد واتشال العَلَم من ${convPlan.length} محادثة\n`);
