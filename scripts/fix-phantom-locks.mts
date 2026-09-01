/**
 * إصلاح أقفال الملكية اللي راحت للمجموعة الغلط.
 *
 *   npx tsx scripts/fix-phantom-locks.mts            # معاينة
 *   npx tsx scripts/fix-phantom-locks.mts --apply    # تنفيذ
 *
 * ── المشكلة ──────────────────────────────────────────────────────────────────
 * `register-sale` كان بينادي `lockConversationOwnership` من غير ما يمرّر مجموعة
 * القناة، فبيع على محادثة **بوابة** كان بيروح يقفل في `whatsapp_conversations`
 * بمعرّف محادثة بوابة (`gw_...__2010...`). ولأن `ownerUid` كان موجود، الدالة
 * كانت بتعدّي فحص الوجود و`set(..., {merge:true})` **بتخلق مستند جديد**.
 *
 * النتيجة لكل بيع بوابة:
 *   · مستند زبالة في `whatsapp_conversations`
 *   · المحادثة الحقيقية في `gateway_conversations` **مش مقفولة** — فالحصرية
 *     والشارة والتحويل كلهم مش شغالين عليها
 *
 * وكمان: القفل كان بيروح لـ`createdBy` (اللي ضغط الزرار) مش لصاحب المحادثة،
 * فبيع سجّله مدير على محادثة مودريتور كان بيخلي العميل «ملك» المدير.
 *
 * السكريبت بيعمل التلاتة: يقفل الحقيقي، يمسح الوهمي، ويصحّح الملكية للصاحب.
 */
import nextEnv from '@next/env';
nextEnv.loadEnvConfig(process.cwd(), false, { info: () => {}, error: console.error });
import { cert, initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

const APPLY = process.argv.includes('--apply');

if (!getApps().length) {
  const pk = (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n').replace(/^["']|["']$/g, '');
  initializeApp({ credential: cert({
    projectId: process.env.FIREBASE_PROJECT_ID!,
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL!,
    privateKey: pk,
  }) });
}
const db = getFirestore();

/** معرّف محادثة بوابة شكله `gw_<brand>_<session>__<phone>`. */
const isGatewayId = (id: string) => id.startsWith('gw_');

const snap = await db.collection('whatsapp_conversations')
  .where('ownerLockedReason', '==', 'sale').get();

const phantoms = snap.docs.filter((d) => isGatewayId(d.id));
const real = snap.docs.filter((d) => !isGatewayId(d.id));

console.log(`\n🔎 ${snap.size} محادثة مقفولة ببيع في المجموعة الرسمية`);
console.log(`   منهم ${phantoms.length} **وهمية** (معرّف بوابة في المكان الغلط)\n`);

const plan: Array<{ id: string; owner: string; name: string }> = [];
for (const d of phantoms) {
  const gw = await db.collection('gateway_conversations').doc(d.id).get();
  if (!gw.exists) {
    console.log(`   ⚠️  ${d.id} — مفيش محادثة بوابة مقابلة، هتتمسح بس`);
    plan.push({ id: d.id, owner: '', name: '' });
    continue;
  }
  const g = gw.data() || {};
  const owner = String(g.assignedModerator || '');
  const name = String(g.assignedModeratorName || '');
  const wrongOwner = String(d.data().ownerModerator || '');
  const mismatch = owner && owner !== wrongOwner ? '  ← الملكية كانت غلط كمان' : '';
  console.log(`   · ${d.id}\n     صاحبها الحقيقي: ${name || '—'} (${owner || 'مفيش'})${mismatch}`);
  plan.push({ id: d.id, owner, name });
}

// المستندات الحقيقية: نتأكد إن الملكية للصاحب مش للمسجّل.
console.log(`\n🔎 فحص الملكية على الـ${real.length} محادثة الحقيقية:`);
const ownerFixes: Array<{ id: string; from: string; to: string; name: string }> = [];
for (const d of real) {
  const x = d.data();
  const locked = String(x.ownerModerator || '');
  const assigned = String(x.assignedModerator || '');
  // الاسم المعروض بيقول حد والـuid بيقول حد تاني = القفل راح للمسجّل.
  if (locked && assigned && locked !== assigned) {
    console.log(`   · ${d.id} — مقفولة على ${locked} والمعروض «${x.ownerModeratorName}»`);
    ownerFixes.push({ id: d.id, from: locked, to: assigned, name: String(x.assignedModeratorName || '') });
  }
}
if (!ownerFixes.length) console.log('   ✅ كلها سليمة');

if (!APPLY) {
  console.log('\n👀 معاينة بس. ضيف --apply عشان ينفّذ.\n');
  process.exit(0);
}

let locked = 0, deleted = 0, fixed = 0;
for (const p of plan) {
  if (p.owner) {
    await db.collection('gateway_conversations').doc(p.id).set({
      ownerLocked: true,
      ownerModerator: p.owner,
      ownerModeratorName: p.name || null,
      ownerLockedReason: 'sale',
      ownerLockedAt: Timestamp.now(),
      needsCoverage: false,
      coverageSince: null,
      coveredBy: [],
      updatedAt: Timestamp.now(),
    }, { merge: true });
    locked++;
  }
  await db.collection('whatsapp_conversations').doc(p.id).delete();
  deleted++;
}
for (const f of ownerFixes) {
  await db.collection('whatsapp_conversations').doc(f.id).set({
    ownerModerator: f.to,
    ownerModeratorName: f.name || null,
    updatedAt: Timestamp.now(),
  }, { merge: true });
  fixed++;
}

console.log(`\n✅ ${locked} محادثة بوابة اتقفلت صح · ${deleted} مستند وهمي اتمسح · ${fixed} ملكية اتصححت\n`);
