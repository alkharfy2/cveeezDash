/**
 * تصنيف أخطاء WAHA عن الجلسة + الجملة اللي بتوصل للمودريتور.
 *
 * Run: npx tsx src/lib/__tests__/session-heal.test.ts
 *
 * 19 سبتمبر 2026: رقم 63 خرج من واتساب (SCAN_QR_CODE) و39 رسالة فشلت بـ«send failed»
 * لحد ما مودريتور اشتكت بالليل. التصنيف هنا هو اللي بيحوّل الـ422 لجملة بتقول
 * الرقم مين وحالته إيه وإيه اللي يتعمل.
 */

import assert from 'node:assert';
import {
  isSessionMissingError,
  isSessionNotWorkingError,
  isSessionUnusableError,
  sessionStatusFromError,
  describeUnusableSession,
  describeMediaSendFailure,
} from '../gateway/session-heal';
import { isAttentionStatus } from '../gateway/session-alerts';

let passed = 0;
function ok(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

// الأخطاء زي ما waha-client.ts بيرميها حرفيًا (من لوج الإنتاج 19-09-2026).
const QR = new Error('sendText failed: HTTP 422 — {"error":"Session status is not as expected. Try again later or restart the session","session":"gw_cveeez_c26e4851","status":"SCAN_QR_CODE","expected":["WORKING"]}');
const FAILED = new Error('sendText failed: HTTP 422 — {"error":"Session status is not as expected. Try again later or restart the session","session":"gw_cveeez_169079f5","status":"FAILED","expected":["WORKING"]}');
const MISSING = new Error('sendText failed: HTTP 422 — {"error":"Session \\"gw_cveeez_45f977a6\\" does not exist","session":"gw_cveeez_45f977a6"}');
const OTHER = new Error('sendText failed: HTTP 500');

console.log('\nالتصنيف');

ok('SCAN_QR_CODE و FAILED = «مش WORKING»، مش «مش موجودة»', () => {
  assert.strictEqual(isSessionNotWorkingError(QR), true);
  assert.strictEqual(isSessionNotWorkingError(FAILED), true);
  assert.strictEqual(isSessionMissingError(QR), false);
  assert.strictEqual(isSessionMissingError(FAILED), false);
});

ok('does not exist = «مش موجودة» بس', () => {
  assert.strictEqual(isSessionMissingError(MISSING), true);
  assert.strictEqual(isSessionNotWorkingError(MISSING), false);
});

ok('الاتنين «مش نافعة»؛ الـ500 العادي لأ', () => {
  assert.strictEqual(isSessionUnusableError(QR), true);
  assert.strictEqual(isSessionUnusableError(MISSING), true);
  assert.strictEqual(isSessionUnusableError(OTHER), false);
  assert.strictEqual(isSessionUnusableError(null), false);
});

ok('الحالة بتتقرا من جوه الرسالة', () => {
  assert.strictEqual(sessionStatusFromError(QR), 'SCAN_QR_CODE');
  assert.strictEqual(sessionStatusFromError(FAILED), 'FAILED');
  assert.strictEqual(sessionStatusFromError(MISSING), null);
  assert.strictEqual(sessionStatusFromError(OTHER), null);
});

console.log('\nالجملة للمودريتور');

ok('خروج من واتساب → بيقول الرقم بالليبل + مسح QR', () => {
  const m = describeUnusableSession('63', 'gw_cveeez_c26e4851', QR);
  assert.ok(m.includes('63'), m);
  assert.ok(m.includes('QR'), m);
  assert.ok(m.includes('أرقام وبراندات البوابة'), m);
  assert.ok(!m.includes('gw_cveeez_c26e4851'), 'اسم الجلسة مش للمودريتور');
});

ok('FAILED → إعادة تشغيل/ربط', () => {
  const m = describeUnusableSession('501', 'gw_cveeez_169079f5', FAILED);
  assert.ok(m.includes('501') && m.includes('FAILED'), m);
});

ok('مش موجودة → نفس جملة الإرجاع القديمة (بالجلسة عشان الإدارة)', () => {
  const m = describeUnusableSession('501', 'gw_cveeez_45f977a6', MISSING);
  assert.ok(m.includes('مش موجودة') && m.includes('gw_cveeez_45f977a6'), m);
});

ok('من غير ليبل → اسم الجلسة بدل الفراغ', () => {
  const m = describeUnusableSession(null, 'gw_x', QR);
  assert.ok(m.includes('gw_x'), m);
});

console.log('\nمسار الملفات');

// زي ما sendWahaMedia بيرميها بعد ما بقت شايلة جسم رد WAHA (قبلها: «HTTP 422» بس →
// التصنيف كان مستحيل يشتغل على الملفات).
const MEDIA_QR = new Error('/api/sendFile failed: HTTP 422 — {"error":"Session status is not as expected. Try again later or restart the session","session":"gw_cveeez_c26e4851","status":"SCAN_QR_CODE","expected":["WORKING"]}');
const MEDIA_500 = new Error('/api/sendFile failed: HTTP 500 — {"statusCode":500,"exception":{"message":"Data passed to getter must include an id property"}}');

ok('رقم خارج على مسار الملفات بيتصنّف زي النص', () => {
  assert.strictEqual(isSessionUnusableError(MEDIA_QR), true);
  assert.strictEqual(sessionStatusFromError(MEDIA_QR), 'SCAN_QR_CODE');
  assert.strictEqual(isSessionUnusableError(MEDIA_500), false);
});

ok('فشل المحرّك في الملف → جملة بالرقم وكود HTTP، مش «send failed»', () => {
  const m = describeMediaSendFailure('99', 'gw_cveeez_9b887060', MEDIA_500);
  assert.ok(m.includes('99') && m.includes('HTTP 500') && m.includes('الملف'), m);
  assert.ok(!m.includes('gw_cveeez_9b887060'), 'اسم الجلسة مش للمودريتور');
  assert.ok(!describeMediaSendFailure('99', 'gw', new Error('network')).includes('HTTP'));
});

console.log('\nحالات الانتباه');

ok('SCAN_QR_CODE/FAILED/STOPPED محتاجين انتباه؛ WORKING/STARTING لأ', () => {
  assert.strictEqual(isAttentionStatus('SCAN_QR_CODE'), true);
  assert.strictEqual(isAttentionStatus('FAILED'), true);
  assert.strictEqual(isAttentionStatus('STOPPED'), true);
  assert.strictEqual(isAttentionStatus('WORKING'), false);
  assert.strictEqual(isAttentionStatus('STARTING'), false);
  assert.strictEqual(isAttentionStatus(null), false);
});

ok('PASSKEY_REQUIRED محتاج تأكيد من الموبايل وانتباه الإدارة', () => {
  const error = new Error('Session status is not as expected {"status":"PASSKEY_REQUIRED"}');
  assert.equal(isAttentionStatus('PASSKEY_REQUIRED'), true);
  const message = describeUnusableSession('63', 'gw', error);
  assert(message.includes('مفتاح المرور') && message.includes('من الموبايل'));
  assert(message.includes('من غير إعادة تشغيل أو إعادة ربط'));
});

console.log(`\n${passed} حالات نجحت ✓\n`);
