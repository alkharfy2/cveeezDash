/**
 * اشتقاق مرحلة العميل — القاعدة اللي حلّت محل مجموعة `leads`.
 *
 * Run: npx tsx src/lib/__tests__/pipeline-stage.test.ts
 *
 * كل حالة هنا بتحدد العميل هيظهر في أنهي عمود، ومنها بيتحسب معدل التحويل
 * الحقيقي. غلطة هنا بتخفي عميل مستني.
 */

import assert from 'node:assert';
import {
  deriveStage,
  pipelineStage,
  isActionable,
  LOST_AFTER_SILENT_DAYS,
  BOARD_WINDOW_DAYS,
  PIPELINE_STAGES,
  type StageableConversation,
} from '../whatsapp/pipeline-stage';

let passed = 0;
function ok(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

const NOW = 1_760_000_000_000;
const daysAgo = (d: number) => NOW - d * 24 * 3600_000;
/** محادثة نشطة افتراضية — كل اختبار بيغيّر اللي يهمه بس. */
const conv = (o: Partial<StageableConversation> = {}): StageableConversation =>
  ({ lastMessageAt: daysAgo(1), ...o });

console.log('\nالاشتقاق — الترتيب');

ok('البيع بيغلب كل حاجة', () => {
  // عميل اشترى وبعدين سكت شهور مش «خسارة» — هو مكسب. لو السكوت غلب البيع،
  // كل عميل قديم كان هيتحوّل لخسارة ومعدل التحويل يتصفّر.
  assert.strictEqual(deriveStage(conv({ ownerLocked: true, lastMessageAt: daysAgo(400) }), NOW), 'sold');
  assert.strictEqual(deriveStage(conv({ ownerLocked: true, optedOut: true }), NOW), 'sold');
});

ok('تاج completed = بيع كمان', () => {
  assert.strictEqual(deriveStage(conv({ tags: ['rated', 'completed'] }), NOW), 'sold');
});

ok('طلب إيقاف الرسايل = خسارة قاطعة حتى لو لسه بيبعت', () => {
  assert.strictEqual(deriveStage(conv({ optedOut: true, lastMessageAt: NOW }), NOW), 'lost');
});

ok('السكوت الطويل = خسارة', () => {
  assert.strictEqual(deriveStage(conv({ lastMessageAt: daysAgo(31) }), NOW), 'lost');
  assert.strictEqual(deriveStage(conv({ lastMessageAt: daysAgo(29) }), NOW), 'new');
});

ok('حد السكوت هو اللي متفق عليه', () => {
  assert.strictEqual(LOST_AFTER_SILENT_DAYS, 30);
});

ok('وصله سعر وما اشتراش = بيفكر', () => {
  // ده أقوى إشارة موجودة فعلاً، ومحرك المتابعة الذكية مستخدمها بنفس المعنى
  // («بعتنا سعر وما اشتراش»).
  assert.strictEqual(deriveStage(conv({ hasReceivedQuote: true }), NOW), 'thinking');
});

ok('البيع بيغلب «بيفكر»', () => {
  assert.strictEqual(deriveStage(conv({ hasReceivedQuote: true, ownerLocked: true }), NOW), 'sold');
});

console.log('\nجديد مقابل في محادثة');

ok('مفيش رد = جديد', () => {
  assert.strictEqual(deriveStage(conv(), NOW), 'new');
});

ok('رد بشري = في محادثة', () => {
  assert.strictEqual(deriveStage(conv({ lastHumanReplyAt: daysAgo(1) }), NOW), 'in_conversation');
});

ok('⚠️ firstResponseAt مقبول كبديل لـ lastHumanReplyAt', () => {
  // `lastHumanReplyAt` بيتكتب من مكان واحد بس، و`firstResponseAt` من 7. محادثات
  // قديمة كتير عندها التاني بس — من غير البديل ده كانت هتبان «جديد» وهي اتردّ
  // عليها من شهور، والبورد يمتلي بعملاء وهميين محدش محتاج يكلمهم.
  assert.strictEqual(deriveStage(conv({ firstResponseAt: daysAgo(3) }), NOW), 'in_conversation');
});

console.log('\nالتعديل اليدوي');

ok('حكم المودريتور بيغلب الاشتقاق', () => {
  // الدالة مش هتعرف إن العميل قال في مكالمة إنه هيفكر، ولا إن الرقم غلط.
  assert.strictEqual(pipelineStage(conv({ stageOverride: 'thinking' }), NOW), 'thinking');
  assert.strictEqual(pipelineStage(conv({ hasReceivedQuote: true, stageOverride: 'new' }), NOW), 'new');
});

ok('🔴 البيع بيغلب أي تعديل يدوي قديم', () => {
  // الترحيل من `leads` بيكتب stageOverride:'thinking' على 243 محادثة. من غير
  // الاستثناء ده، أي واحد فيهم يشتري بكرة كان هيفضل «يفكر» للأبد والبيع
  // يختفي من معدل التحويل — وهو الرقم اللي الشغل كله اتعمل عشان يصدق.
  assert.strictEqual(pipelineStage(conv({ ownerLocked: true, stageOverride: 'thinking' }), NOW), 'sold');
  assert.strictEqual(pipelineStage(conv({ tags: ['completed'], stageOverride: 'new' }), NOW), 'sold');
});

ok('«خسارة» اليدوية بتغلب البيع — استرجاع فلوس', () => {
  // الاتجاه ده مسموح لأنه حكم على واقعة **جديدة**، مش تعديل قديم بايت.
  assert.strictEqual(pipelineStage(conv({ ownerLocked: true, stageOverride: 'lost' }), NOW), 'lost');
});

ok('تعديل غير صالح بيتتجاهل مش بيكسر', () => {
  const bad = conv({ stageOverride: 'garbage' as never });
  assert.strictEqual(pipelineStage(bad, NOW), 'new');
});

ok('مفيش تعديل = الاشتقاق', () => {
  assert.strictEqual(pipelineStage(conv({ stageOverride: null }), NOW), 'new');
  assert.strictEqual(pipelineStage(conv({ hasReceivedQuote: true }), NOW), 'thinking');
});

console.log('\nأعمدة البورد');

ok('الأعمدة اللي محتاجة شغل', () => {
  assert.strictEqual(isActionable('new'), true);
  assert.strictEqual(isActionable('in_conversation'), true);
  assert.strictEqual(isActionable('thinking'), true);
  assert.strictEqual(isActionable('sold'), false);
  assert.strictEqual(isActionable('lost'), false);
});

ok('نافذة البورد 14 يوم', () => {
  // على بيانات الإنتاج = 191 محادثة، مقابل 1,423 lead كان البورد القديم بيقراهم
  // كلهم بلا limit. والاستعلام بيستخدم الفهرس المفرد التلقائي — مفيش فهرس
  // مركّب لازم يتنشر.
  assert.strictEqual(BOARD_WINDOW_DAYS, 14);
});

ok('محادثة بلا أي بيانات ما بتكسرش', () => {
  assert.strictEqual(deriveStage({}, NOW), 'new');
  assert.strictEqual(pipelineStage({}, NOW), 'new');
});

ok('كل المراحل الخمسة قابلة للوصول من الاشتقاق', () => {
  const reached = new Set<string>([
    deriveStage(conv({ ownerLocked: true }), NOW),
    deriveStage(conv({ optedOut: true }), NOW),
    deriveStage(conv({ hasReceivedQuote: true }), NOW),
    deriveStage(conv({ lastHumanReplyAt: daysAgo(1) }), NOW),
    deriveStage(conv(), NOW),
  ]);
  // مرحلة مالهاش طريق للوصول = عمود فاضي للأبد في البورد.
  assert.strictEqual(reached.size, PIPELINE_STAGES.length, `وصلنا ${[...reached].join(',')}`);
});

console.log(`\n✅ ${passed} حالة عدّت.`);
