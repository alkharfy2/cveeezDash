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
  visibilityReason, isCoverageView, isHumanSender, canKeepOpen, coverageOnInbound,
  OFFLINE_HANDOFF_MS, BUYER_COVERAGE_GRACE_MS, COVERAGE_TTL_MS,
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

console.log('\nالقنوات (سبتمبر 2026 — البوابة انضمت للحصرية)');

ok('🔴 البوابة بقى عليها ملكية — أرقام الموظفين الشخصية', () => {
  // كانت `channel !== 'cveeez'` → ظاهرة للكل بلا أي فحص: 787 محادثة على أرقام
  // واتساب شخصية كل مودريتور شايف بتاعت التاني، رغم إن `assignedModerator`
  // متسجّل عليها من `assignGatewayConversation`.
  assert.strictEqual(canSeeConversation({ assignedModerator: 'other', channel: 'gateway' }, ME), false);
  assert.strictEqual(canSeeConversation({ assignedModerator: 'me', channel: 'gateway' }, ME), true);
  assert.strictEqual(canSeeConversation({ channel: 'gateway' }, ME), true, 'بلا صاحب لسه متاحة للّي يلقطها');
});

ok('🔴 الماسنجر بقى عليه ملكية زي الواتساب بالظبط (أكتوبر 2026)', () => {
  assert.strictEqual(canSeeConversation({ assignedModerator: 'other', channel: 'messenger' }, ME), false);
  assert.strictEqual(canSeeConversation({ assignedModerator: 'me', channel: 'messenger' }, ME), true);
  assert.strictEqual(canSeeConversation({ channel: 'messenger' }, ME), true, 'بلا صاحب لسه متاحة للّي يلقطها');
  assert.strictEqual(canSeeConversation({ assignedModerator: 'other', channel: 'messenger', needsCoverage: true }, ME), true, 'التغطية شغالة');
  assert.strictEqual(canSeeConversation({ assignedModerator: 'other', channel: 'messenger' }, BOSS), true);
});

ok('🔴 برومبت ماستر بقى عليها ملكية زي سيفيز بالظبط (أكتوبر 2026)', () => {
  assert.strictEqual(canSeeConversation({ assignedModerator: 'other', channel: 'promptmaster' }, ME), false);
  assert.strictEqual(canSeeConversation({ assignedModerator: 'me', channel: 'promptmaster' }, ME), true);
  assert.strictEqual(canSeeConversation({ channel: 'promptmaster' }, ME), true, 'بلا صاحب لسه متاحة للّي يلقطها');
  assert.strictEqual(canSeeConversation({ assignedModerator: 'other', channel: 'promptmaster', needsCoverage: true }, ME), true, 'التغطية شغالة');
  assert.strictEqual(canSeeConversation({ assignedModerator: 'other', channel: 'promptmaster' }, BOSS), true);
});

ok('القناة الرسمية لسه محكومة بالحصرية', () => {
  assert.strictEqual(canSeeConversation({ assignedModerator: 'other', channel: 'cveeez' }, ME), false);
});

console.log('\nالتصعيد بطّل يكون باب رؤية');

ok('🔴 `escalated` لوحده مش بيفتح محادثة زميل', () => {
  // كان `if (c.escalated === true) return true` — والعَلَم ده عمره ما بيتمسح
  // لما بني آدم يرد، فـ423 محادثة على الإنتاج بقت عامة للأبد.
  assert.strictEqual(canSeeConversation({ assignedModerator: 'other', escalated: true }, ME), false);
});

ok('التصعيد لسه بيوصل — عن طريق `needsCoverage`', () => {
  // كل مسار تصعيد في المشروع بيرفع الاتنين مع بعض، والفرق إن دي بتتمسح مع
  // أول رد بشري. فشبكة الأمان اتحافظ عليها، بس بقى ليها نهاية.
  assert.strictEqual(
    canSeeConversation({ assignedModerator: 'other', escalated: true, needsCoverage: true }, ME),
    true,
  );
});

ok('التغطية بتفتح محادثة زميل', () => {
  assert.strictEqual(canSeeConversation({ assignedModerator: 'other', needsCoverage: true }, ME), true);
});

console.log('\nعمر التغطية (بتموت بعد 24 ساعة من آخر رسالة)');

ok('🔴 محادثة سكتت من يومين بترجع لصاحبها', () => {
  const now = 1_800_000_000_000;
  const stale = {
    assignedModerator: 'other',
    needsCoverage: true,
    lastMessageAt: { seconds: (now - COVERAGE_TTL_MS - 60_000) / 1000 },
  };
  assert.strictEqual(canSeeConversation(stale, ME, now), false);
  assert.strictEqual(canSeeConversation(stale, BOSS, now), true, 'المدير لسه شايفها');
});

ok('عميل لسه بيكتب بيفضل مكشوف للتغطية', () => {
  const now = 1_800_000_000_000;
  const live = {
    assignedModerator: 'other',
    needsCoverage: true,
    lastMessageAt: { seconds: (now - 60_000) / 1000 },
  };
  assert.strictEqual(canSeeConversation(live, ME, now), true);
});

ok('مستند من غير `lastMessageAt` ما بيتخفيش', () => {
  // بيانات ناقصة مش سبب نخفي عميل.
  assert.strictEqual(canSeeConversation({ assignedModerator: 'other', needsCoverage: true }, ME), true);
});

ok('العمر بيطبّق على `coveredBy` كمان', () => {
  const now = 1_800_000_000_000;
  const stale = {
    assignedModerator: 'other',
    coveredBy: ['me'],
    lastMessageAt: { seconds: (now - COVERAGE_TTL_MS - 60_000) / 1000 },
  };
  assert.strictEqual(canSeeConversation(stale, ME, now), false);
});

console.log('\nسبب الظهور (اللي الشارة بتترسم منه)');

ok('صاحبها مش بيتوصم «تغطية»', () => {
  // لو الترتيب اتقلب، صاحب المحادثة كان هيشوف شارة «بتغطي حد» على شغله هو.
  assert.strictEqual(visibilityReason({ assignedModerator: 'me', needsCoverage: true }, ME), 'owner');
  assert.strictEqual(isCoverageView(visibilityReason({ assignedModerator: 'me', needsCoverage: true }, ME)), false);
});

ok('اللي بيغطّي بيتوصم «تغطية»', () => {
  assert.strictEqual(visibilityReason({ assignedModerator: 'other', needsCoverage: true }, ME), 'coverage');
  assert.strictEqual(visibilityReason({ assignedModerator: 'other', coveredBy: ['me'] }, ME), 'covered');
  assert.strictEqual(isCoverageView(visibilityReason({ assignedModerator: 'other', needsCoverage: true }, ME)), true);
});

ok('بلا صاحب / AI مش «تغطية» — دي مش بتاعة حد أصلاً', () => {
  assert.strictEqual(visibilityReason({}, ME), 'unassigned');
  assert.strictEqual(visibilityReason({ assignedModerator: 'AI' }, ME), 'ai');
  assert.strictEqual(isCoverageView(visibilityReason({ assignedModerator: 'AI' }, ME)), false);
});

ok('المخفية سببها `null`', () => {
  assert.strictEqual(visibilityReason({ assignedModerator: 'other' }, ME), null);
});

console.log('\nصاحبها ساب الشغل — بيتحل بإعادة التوزيع مش بالمشاركة');

ok('محادثة صاحبها متعطّل بتفضل مخفية — البركة المشتركة اتشالت بقرار المالك', () => {
  // نسخة سابقة كانت بترجّعها للكل (سبب ظهور `orphaned`). المالك رفض أي بركة
  // مشتركة، فالحل الحقيقي بقى في `lib/whatsapp/reassign-orphaned.ts`: المحادثة
  // بتتوزّع على مودريتور شغال **لحظة التعطيل**. الاختبار ده بيثبّت إن مفيش باب
  // مشترك رجع من ورا.
  assert.strictEqual(canSeeConversation({ assignedModerator: 'quit-guy' }, ME), false);
  assert.strictEqual(canSeeConversation({ assignedModerator: 'quit-guy', channel: 'gateway' }, ME), false);
});

console.log('\nالمحادثة المفتوحة ما بتتقفلش في وش صاحبها (canKeepOpen)');

ok('🔴 عمر التغطية مش بيسحب محادثة من إيد حد فاتحها', () => {
  // الحارس بيشتغل على كل تحديث بيوصل للمستند. محادثة تغطية مفتوحة + عدّى عليها
  // العمر + جت أي كتابة خلفية = الشاشة كانت هتتقفل وهو بيكتب رد.
  const now = 1_800_000_000_000;
  const stale = {
    assignedModerator: 'other',
    needsCoverage: true,
    lastMessageAt: { seconds: (now - COVERAGE_TTL_MS - 60_000) / 1000 },
  };
  assert.strictEqual(canSeeConversation(stale, ME, now), false, 'مش بتظهر في القايمة');
  assert.strictEqual(canKeepOpen(stale, ME), true, 'بس المفتوحة ما بتتقفلش');
});

ok('canKeepOpen مش بيفتح باب خلفي لمحادثة زميل', () => {
  // لينك `?conversation=` بيتنسخ بين الزمايل. محادثة بلا أي علامة تغطية تفضل
  // مرفوضة — وإلا الحصرية بتتلف حواليها بلصق رابط.
  assert.strictEqual(canKeepOpen({ assignedModerator: 'other' }, ME), false);
  assert.strictEqual(canKeepOpen({ assignedModerator: 'other', channel: 'gateway' }, ME), false);
  assert.strictEqual(canKeepOpen({ assignedModerator: 'me' }, ME), true);
});

console.log('\nمين بني آدم ومين أوتوميشن');

ok('الـuid بني آدم، والأوتوميشن لأ', () => {
  assert.strictEqual(isHumanSender('ZNsoZkD5FMOUOvDqASIR6QlXaT32'), true);
  assert.strictEqual(isHumanSender('ai-gateway'), false, 'الـAI بتاع البوابة');
  assert.strictEqual(isHumanSender('ai-auto-reply'), false);
  assert.strictEqual(isHumanSender('escalation-system'), false);
  assert.strictEqual(isHumanSender('smart-follow-up'), false);
  assert.strictEqual(isHumanSender('broadcast'), false);
  assert.strictEqual(isHumanSender(''), false);
  assert.strictEqual(isHumanSender(undefined), false);
  assert.strictEqual(isHumanSender('someuid', true), false, 'automated بيغلب');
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

console.log('\nعلامة التغطية وقت وصول رسالة (القناتين)');

const ON_SHIFT = new Set(['evening1', 'evening2']);

ok('صاحبها على الشيفت → مفيش تغطية', () => {
  assert.strictEqual(coverageOnInbound({ assignedModerator: 'evening1' }, ON_SHIFT), false);
});

ok('صاحبها بره الشيفت → تتفتح للتغطية', () => {
  assert.strictEqual(coverageOnInbound({ assignedModerator: 'morning1' }, ON_SHIFT), true);
});

ok('بلا صاحب أو بتاعت الـAI → ما نلمسش العلامة (ظاهرة للكل أصلاً)', () => {
  assert.strictEqual(coverageOnInbound({}, ON_SHIFT), null);
  assert.strictEqual(coverageOnInbound({ assignedModerator: 'AI' }, ON_SHIFT), null);
});

ok('الشيفت مش معروف → ما نلمسش العلامة', () => {
  assert.strictEqual(coverageOnInbound({ assignedModerator: 'morning1' }, null), null);
});

ok('🔁 اللي غطّى ولسه على الشيفت بيمنع المحادثة إنها تنطّ للباقيين', () => {
  // ودي شكوى «بتظهر وتختفي»: من غير السطر ده كل رسالة من العميل كانت بترفع
  // العلامة تاني فالمحادثة تبان لكل الشيفت رغم إن حد ماسكها فعلاً.
  assert.strictEqual(
    coverageOnInbound({ assignedModerator: 'morning1', coveredBy: ['evening2'] }, ON_SHIFT),
    false,
  );
  assert.strictEqual(
    coverageOnInbound({ assignedModerator: 'morning1', coveredBy: 'evening2' }, ON_SHIFT),
    false,
    'الشكل النصي القديم مقبول برضه',
  );
});

ok('اللي غطّى مشي (بره الشيفت) → المحادثة ترجع للتغطية', () => {
  assert.strictEqual(
    coverageOnInbound({ assignedModerator: 'morning1', coveredBy: ['morning2'] }, ON_SHIFT),
    true,
  );
});

console.log(`\n✅ ${passed} حالة عدّت.`);
