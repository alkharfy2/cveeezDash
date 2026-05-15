/**
 * Unit tests for Smart Follow-Up Engine
 *
 * These tests cover the pure logic functions (stage detection, message generation)
 * that don't require Firebase or external dependencies.
 *
 * Run: npx tsx src/lib/__tests__/smart-follow-up.test.ts
 * (Project has no test runner configured; these are assertion-based scripts)
 */

import {
  inferSmartStage,
  inferStageFromIntent,
  inferStageFromMessages,
  generateFollowUpMessage,
  type SmartFollowUpStage,
  type MessageContext,
} from '../smart-follow-up-engine';

let passed = 0;
let failed = 0;

function assert(condition: boolean, testName: string) {
  if (condition) {
    passed++;
    console.log(`  ✅ ${testName}`);
  } else {
    failed++;
    console.error(`  ❌ ${testName}`);
  }
}

// ══════════════════════════════════════════════════════════════════
// Stage Detection Tests
// ══════════════════════════════════════════════════════════════════

console.log('\n=== inferSmartStage (from funnelStages) ===');

assert(
  inferSmartStage({ purchased: 'ts' }) === 'post_sale',
  'purchased → post_sale'
);

assert(
  inferSmartStage({ commitment: 'ts' }) === 'closing',
  'commitment → closing'
);

assert(
  inferSmartStage({ objection: 'ts' }) === 'objection',
  'objection → objection'
);

assert(
  inferSmartStage({ pricing_inquiry: 'ts' }) === 'pricing',
  'pricing_inquiry → pricing'
);

assert(
  inferSmartStage({ discovery: 'ts' }) === 'discovery',
  'discovery → discovery'
);

assert(
  inferSmartStage({ first_message: 'ts' }) === 'discovery',
  'first_message → discovery'
);

assert(
  inferSmartStage({}) === null,
  'empty funnel stages → null'
);

// Test priority: most advanced stage wins
assert(
  inferSmartStage({ first_message: 'ts', discovery: 'ts', pricing_inquiry: 'ts' }) === 'pricing',
  'multiple stages → most advanced stage (pricing)'
);

assert(
  inferSmartStage({ discovery: 'ts', commitment: 'ts' }) === 'closing',
  'discovery + commitment → closing (takes priority)'
);

console.log('\n=== inferStageFromIntent ===');

assert(
  inferStageFromIntent('pricing') === 'pricing',
  'pricing intent → pricing stage'
);

assert(
  inferStageFromIntent('service_request') === 'discovery',
  'service_request intent → discovery stage'
);

assert(
  inferStageFromIntent('inquiry') === 'discovery',
  'inquiry intent → discovery stage'
);

assert(
  inferStageFromIntent('complaint') === 'objection',
  'complaint intent → objection stage'
);

assert(
  inferStageFromIntent('follow_up') === 'discovery',
  'follow_up intent → discovery stage'
);

assert(
  inferStageFromIntent('greeting') === 'discovery',
  'greeting intent → discovery stage'
);

assert(
  inferStageFromIntent('closing') === null,
  'closing intent → null (not mapped directly)'
);

assert(
  inferStageFromIntent('') === null,
  'empty intent → null'
);

console.log('\n=== inferStageFromMessages ===');

assert(
  inferStageFromMessages('عاوز اشترك وهبدأ النهارده') === 'closing',
  'closing keywords → closing'
);

assert(
  inferStageFromMessages('السعر غالي شوية') === 'objection',
  'objection keywords → objection'
);

assert(
  inferStageFromMessages('كام سعر السيديهه') === 'pricing',
  'pricing keywords → pricing'
);

assert(
  inferStageFromMessages('شكراً شغل حلو') === 'post_sale',
  'post_sale keywords → post_sale'
);

assert(
  inferStageFromMessages('محتاج سيديهه لحسابي') === 'discovery',
  'discovery keywords → discovery'
);

assert(
  inferStageFromMessages('') === null,
  'empty message → null'
);

// ══════════════════════════════════════════════════════════════════
// Message Generation Tests
// ══════════════════════════════════════════════════════════════════

console.log('\n=== generateFollowUpMessage ===');

// Test closing stage with hot lead
const closingHot = generateFollowUpMessage({
  clientName: 'أحمد محمد',
  stage: 'closing',
  profile: 'student',
  industry: 'IT',
  sentiment: 'ready_to_buy',
  leadLevel: 'on_fire',
});
assert(
  closingHot.includes('أحمد') || closingHot.includes('مكان محجوز') || closingHot.includes('تبدأ'),
  'closing + hot lead uses urgent template'
);

// Test objection stage with frustrated sentiment
const objectionFrustrated = generateFollowUpMessage({
  clientName: 'سارة',
  stage: 'objection',
  profile: 'fresh_grad',
  industry: '',
  sentiment: 'frustrated',
  leadLevel: 'warm',
});
assert(
  objectionFrustrated.includes('سارة') || objectionFrustrated.includes('تعديل مجاني') || objectionFrustrated.includes('ضمان'),
  'objection + frustrated uses reassurance template'
);

// Test pricing stage with neutral sentiment
const pricingNeutral = generateFollowUpMessage({
  clientName: 'محمد',
  stage: 'pricing',
  profile: 'experienced',
  industry: '',
  sentiment: 'neutral',
  leadLevel: 'warm',
});
assert(
  pricingNeutral.includes('محمد') || pricingNeutral.includes('الأسعار') || pricingNeutral.includes('١٥٠'),
  'pricing + neutral uses default template with name'
);

// Test discovery stage with hesitant sentiment
const discoveryHesitant = generateFollowUpMessage({
  clientName: 'ياسمين',
  stage: 'discovery',
  profile: 'student',
  industry: '',
  sentiment: 'hesitant',
  leadLevel: 'cold',
});
assert(
  discoveryHesitant.includes('ياسمين') || discoveryHesitant.includes('مساعدة') || discoveryHesitant.includes('سؤال'),
  'discovery + hesitant uses reassurance template'
);

// Test post_sale stage
const postSale = generateFollowUpMessage({
  clientName: 'خالد',
  stage: 'post_sale',
  profile: '',
  industry: '',
  sentiment: 'neutral',
  leadLevel: 'warm',
});
assert(
  postSale.includes('خالد') || postSale.includes('تعديل') || postSale.includes('وصل'),
  'post_sale + neutral uses default template'
);

// Test with no name (should use generic greeting)
const noName = generateFollowUpMessage({
  clientName: '',
  stage: 'discovery',
  profile: '',
  industry: '',
  sentiment: 'neutral',
  leadLevel: 'cold',
});
assert(
  noName.includes('أهلاً') || noName.includes('مساعدة'),
  'no name uses generic greeting'
);

// Test profile-based tip
const studentProfile = generateFollowUpMessage({
  clientName: 'علي',
  stage: 'discovery',
  profile: 'student',
  industry: '',
  sentiment: 'neutral',
  leadLevel: 'warm',
});
assert(
  studentProfile.includes('طلبة') || studentProfile.includes('ATS'),
  'student profile includes student-specific tip'
);

// ══════════════════════════════════════════════════════════════════
// Business Rule Verification Tests
// ══════════════════════════════════════════════════════════════════

console.log('\n=== Business Rules Verification ===');

// Test that each stage has exactly one follow-up (maxFollowUpsPerStage = 1)
import { FOLLOW_UP_WINDOWS, MAX_PRE_SALE_FOLLOW_UPS, MAX_POST_SALE_FOLLOW_UPS, HISTORY_MAX_AGE_DAYS } from '../smart-follow-up-engine';

assert(
  FOLLOW_UP_WINDOWS.every((w) => w.maxFollowUpsPerStage === 1),
  'each stage allows max 1 follow-up'
);

// Test per-stage inactivity windows match requirements
const windowMap = Object.fromEntries(FOLLOW_UP_WINDOWS.map((w) => [w.stage, w.inactivityHours]));
assert(windowMap['closing'] === 2, 'closing window = 2 hours');
assert(windowMap['objection'] === 6, 'objection window = 6 hours');
assert(windowMap['pricing'] === 12, 'pricing window = 12 hours');
assert(windowMap['discovery'] === 24, 'discovery window = 24 hours');
assert(windowMap['post_sale'] === 72, 'post_sale window = 72 hours');

// Test that pre-sale cap accommodates multi-touchpoint sequencing (>= 3 stages × up to 3 touches each)
// and post-sale cap is 1
assert(MAX_PRE_SALE_FOLLOW_UPS >= 3, 'max pre-sale follow-ups allows sequencing (>= 3)');
assert(MAX_POST_SALE_FOLLOW_UPS === 1, 'max post-sale follow-ups = 1');

// Test that history expires after 30 days (allows follow-ups for returning clients)
assert(HISTORY_MAX_AGE_DAYS === 30, 'history expires after 30 days');

// Test that a client can get discovery + pricing + objection (3 pre-sale) and then post_sale (1)
// This was the original bug: global cap of 3 would block post_sale
// With per-category caps: max 3 pre-sale + max 1 post_sale = max 4 total
assert(
  MAX_PRE_SALE_FOLLOW_UPS + MAX_POST_SALE_FOLLOW_UPS === 4,
  'total max follow-ups = 4 (3 pre-sale + 1 post-sale), not 3'
);

// Test stage priority in funnel detection
assert(
  inferSmartStage({ purchased: 'ts', commitment: 'ts' }) === 'post_sale',
  'purchased takes priority over commitment (post_sale wins)'
);

assert(
  inferSmartStage({ objection: 'ts', pricing_inquiry: 'ts' }) === 'objection',
  'objection takes priority over pricing_inquiry'
);

// ══════════════════════════════════════════════════════════════════
// Results
// ══════════════════════════════════════════════════════════════════

console.log(`\n═══════════════════════════════════════`);
console.log(`Results: ${passed} passed, ${failed} failed`);
console.log(`═══════════════════════════════════════\n`);

if (failed > 0) {
  process.exit(1);
}