/**
 * حصرية المحادثات — مين يشوف ومين يفتح.
 *
 * Run: npx tsx src/lib/__tests__/ownership.test.ts
 *
 * ⚠️ الاختبارات دي اتكتبت **بعد** باگ اتمسك بالمتصفح: فلتر القايمة كان فيه
 * استثناءين (القناة والتصعيد) مكتوبين inline، والحارس اللي بيمنع فتح محادثة
 * مش بتاعتك مكانش عارف بيهم. النتيجة: الصف يبان في القايمة، وأول ما تدوس
 * عليه يتقفل ويرجّعك لـ«اختر محادثة للبدء» من غير أي رسالة.
 *
 * القاعدة هنا واحدة: أي حاجة تعدّي من `canSeeConversation` تعدّي في المكانين.
 */

import assert from 'node:assert';
import {
  canSeeConversation, ownerOf, isLocked, isReleasable, shouldRelayToOwner,
  OFFLINE_HANDOFF_MS, BUYER_COVERAGE_GRACE_MS,
} from '../whatsapp/ownership';

let passed = 0;
function ok(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

const ME = { uid: 'me', role: 'moderator' };
const BOSS = { uid: 'boss', role: 'admin' };

console.log('\nمين يشوف المحادثة');

ok('محادثتي أشوفها', () => {
  assert.strictEqual(canSeeConversation({ assignedModerator: 'me' }, ME), true);
});

ok('🔒 محادثة زميلي مخفية', () => {
  assert.strictEqual(canSeeConversation({ assignedModerator: 'other' }, ME), false);
});

ok('محادثة بلا صاحب متاحة للّي يلقطها', () => {
  assert.strictEqual(canSeeConversation({}, ME), true);
});

ok('محادثات الـAI ظاهرة للكل (شغل شيفت الصبح)', () => {
  assert.strictEqual(canSeeConversation({ assignedModerator: 'AI' }, ME), true);
});

ok('المدير بيشوف كل حاجة', () => {
  assert.strictEqual(canSeeConversation({ assignedModerator: 'other', ownerLocked: true, ownerModerator: 'other' }, BOSS), true);
});

console.log('\nالاستثناءات اللي كانت بره الدالة (الباگ)');

ok('🔴 محادثة زميل **متصعّدة** تظهر — وتتفتح', () => {
  // كانت بتعدّي فلتر القايمة inline وبيرفضها حارس الفتح.
  assert.strictEqual(canSeeConversation({ assignedModerator: 'other', escalated: true }, ME), true);
});

ok('🔴 قنوات البوابة/الماسنجر/المبيعات مالهاش نموذج ملكية', () => {
  // ده كان الأخطر: كل محادثات الزمايل على القنوات دي كانت تبان ومتتفتحش.
  assert.strictEqual(canSeeConversation({ assignedModerator: 'other', channel: 'gateway' }, ME), true);
  assert.strictEqual(canSeeConversation({ assignedModerator: 'other', channel: 'messenger' }, ME), true);
  assert.strictEqual(canSeeConversation({ assignedModerator: 'other', channel: 'sales' }, ME), true);
});

ok('القناة الرسمية لسه محكومة بالحصرية', () => {
  assert.strictEqual(canSeeConversation({ assignedModerator: 'other', channel: 'cveeez' }, ME), false);
});

ok('التغطية بتفتح محادثة زميل', () => {
  assert.strictEqual(canSeeConversation({ assignedModerator: 'other', needsCoverage: true }, ME), true);
});

console.log('\n🔴 التغطية بعد الرد (الباگ اللي المالك مسكه على الإنتاج)');

ok('اللي غطّى بيفضل شايف المحادثة بعد ما يرد', () => {
  // السيناريو الحقيقي: بلال الوحيد أونلاين، بيشوف محادثة زميله عن طريق
  // `needsCoverage`، بيرد على العميل — والرد نفسه بيمسح العلامة. من غير
  // `coveredBy` المحادثة كانت **بتختفي من عنده وهو في نص الكلام**، فيبقى
  // بعت رسالة لعميل ومش قادر يشوف رده.
  const beforeReply = { assignedModerator: 'other', needsCoverage: true };
  assert.strictEqual(canSeeConversation(beforeReply, ME), true, 'شايفها قبل ما يرد');

  const afterReply = { assignedModerator: 'other', needsCoverage: false, coveredBy: 'me' };
  assert.strictEqual(canSeeConversation(afterReply, ME), true, 'ولازم يفضل شايفها بعد ما يرد');
});

ok('التغطية بتاعت شخص واحد — مش بتفتح المحادثة للكل', () => {
  const covered = { assignedModerator: 'other', needsCoverage: false, coveredBy: 'me' };
  assert.strictEqual(canSeeConversation(covered, { uid: 'third', role: 'moderator' }), false);
});

ok('🔴 مودريتورين غطّوا نفس المحادثة — الاتنين بيفضلوا شايفين', () => {
  // `coveredBy` كان **نص واحد**، فالتاني كان بيدوس على الأول والأول يفقد
  // المحادثة بعد ما رد عليها بالظبط — نفس الباگ راجع من باب تاني.
  const covered = { assignedModerator: 'other', coveredBy: ['me', 'zeyad'] };
  assert.strictEqual(canSeeConversation(covered, ME), true);
  assert.strictEqual(canSeeConversation(covered, { uid: 'zeyad', role: 'moderator' }), true);
  assert.strictEqual(canSeeConversation(covered, { uid: 'third', role: 'moderator' }), false);
});

ok('الشكل القديم (نص) لسه مقبول في القراءة', () => {
  // مستندات اتكتبت في أول ساعات قبل التحويل لمصفوفة. من غير القبول ده كانوا
  // هيفقدوا محادثاتهم فجأة عند النشر.
  assert.strictEqual(canSeeConversation({ assignedModerator: 'other', coveredBy: 'me' }, ME), true);
});

ok('التغطية بتنتهي مع تغيير الملكية', () => {
  // assignModerator و lockOwnership بيكتبوا `coveredBy: []`.
  assert.strictEqual(canSeeConversation({ assignedModerator: 'other', coveredBy: [] }, ME), false);
  assert.strictEqual(canSeeConversation({ assignedModerator: 'other', coveredBy: null }, ME), false);
});

ok('صاحبها بيفضل شايفها طول الوقت', () => {
  const covered = { assignedModerator: 'other', needsCoverage: false, coveredBy: 'me' };
  assert.strictEqual(canSeeConversation(covered, { uid: 'other', role: 'moderator' }), true);
});

console.log('\nالقفل بعد البيع');

ok('القفل بيغلب التعيين الجاري', () => {
  const c = { assignedModerator: 'someone', ownerLocked: true, ownerModerator: 'me' };
  assert.strictEqual(ownerOf(c), 'me');
  assert.strictEqual(canSeeConversation(c, ME), true);
});

ok('المقفولة مش بتتحرر للتوزيع أبدًا', () => {
  const locked = { assignedModerator: 'me', ownerLocked: true, ownerModerator: 'me' };
  assert.strictEqual(isLocked(locked), true);
  assert.strictEqual(isReleasable(locked, 0), false, 'حتى لو صاحبها بره من زمان');
});

ok('غير المقفولة بتتحرر بعد مهلة الخروج', () => {
  const open = { assignedModerator: 'me' };
  const now = 1_700_000_000_000;
  assert.strictEqual(isReleasable(open, now - OFFLINE_HANDOFF_MS + 1000, now), false, 'لسه بدري');
  assert.strictEqual(isReleasable(open, now - OFFLINE_HANDOFF_MS - 1000, now), true);
});

ok('التحويل لواتساب للمشتري بس ولما صاحبها بره', () => {
  const locked = { ownerLocked: true, ownerModerator: 'me' };
  assert.strictEqual(shouldRelayToOwner(locked, false), true);
  assert.strictEqual(shouldRelayToOwner(locked, true), false, 'أونلاين = شايفها قدامه');
  assert.strictEqual(shouldRelayToOwner({ assignedModerator: 'me' }, false), false, 'مش مشتري');
});

ok('المهل هي اللي المالك اتفق عليها', () => {
  assert.strictEqual(OFFLINE_HANDOFF_MS, 5 * 60_000);
  assert.strictEqual(BUYER_COVERAGE_GRACE_MS, 30 * 60_000);
});

console.log(`\n✅ ${passed} حالة عدّت.`);
