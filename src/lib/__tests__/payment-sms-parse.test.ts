/**
 * Unit tests for the payment-SMS extractors.
 *
 * Run: npx tsx src/lib/__tests__/payment-sms-parse.test.ts
 * (Project has no test runner configured; these are assertion-based scripts.)
 *
 * Every message below is a REAL shape taken from the live `sms_payments`
 * collection (July 2026), with the payer phone/name left as-is — they are the
 * two SMS layouts the business actually receives:
 *   Bank-AlAhly / InstaPay : "تم إضافة تحويل لحظي ... بمبلغ X جم من NAME رقم مرجعي REF يوم .."
 *   VF-Cash (old)          : "تم استلام مبلغ X جنيه من رقم PHONE المسجل بإسم NAME على رقم محفظتك .."
 *   VF-Cash (new, ~Jul-19) : "تم استلام مبلغ X جنيه من PHONE؛ المسجل بإسم NAME على رقم محفظتك .."
 */

import {
  extractAmount,
  extractSenderName,
  extractPayerPhone,
  extractReference,
  detectProvider,
} from '../payment-sms-parse';

let passed = 0;
let failed = 0;

function assert(condition: boolean, testName: string) {
  if (condition) {
    passed++;
    console.log(`  ✅ ${testName}`);
  } else {
    failed++;
    console.log(`  ❌ ${testName}`);
  }
}

function eq<T>(actual: T, expected: T, testName: string) {
  const ok = actual === expected;
  if (ok) {
    passed++;
    console.log(`  ✅ ${testName}`);
  } else {
    failed++;
    console.log(`  ❌ ${testName}\n       expected: ${JSON.stringify(expected)}\n       actual:   ${JSON.stringify(actual)}`);
  }
}

// ── Real message builders ────────────────────────────────────────────────────
const bank = (amount: string, name: string, ref = '559593129187') =>
  `From : BanK-AlAhly\nتم إضافة تحويل لحظي لحسابكم رقم 0180 بمبلغ ${amount} جم من ${name} رقم مرجعي ${ref} يوم 07-24 الساعة 22:57 للمزيد اتصل بـ 19623`;

const vfOld = (amount: string, phone: string, name: string) =>
  `From : VF-Cash\nتم استلام مبلغ ${amount} جنيه من رقم ${phone} المسجل بإسم ${name} على رقم محفظتك  01029010778. رصيدك الحالي: 3412.37 جنيه تاريخ العملية: 21:27 26-07-24 رقم العملية: 022024584003 تابع كل مصروفاتك من تاريخ المعاملات`;

const vfNew = (amount: string, phone: string, name: string) =>
  `From : VF-Cash\nتم استلام مبلغ ${amount} جنيه من ${phone}؛ المسجل بإسم ${name} على رقم محفظتك 01065236963 بتاريخ 18:24 26-07-20. رصيدك الحالي: 462.37 جنيه رقم العملية: 021895816576`;

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n=== extractAmount — 4+ digit truncation (bug C) ===');

// The regression that was silently under-recording money: the integer part used
// to be capped at 3 digits whenever the SMS carried no thousands separator.
eq(extractAmount(vfOld('5000', '01096745316', 'Moaz H Abdelrehim')), 5000, 'VF 5000 is not clipped to 500');
eq(extractAmount(vfOld('2500', '01020270181', 'Ayman A Elmorsy')), 2500, 'VF 2500 is not clipped to 250');
eq(extractAmount(vfOld('1000', '01017668648', 'Amira A Ali')), 1000, 'VF 1000 is not clipped to 100');
eq(extractAmount(bank('12000.00', 'اميره ابراهيم على')), 12000, 'bank 12000.00 is not clipped to 120');
eq(extractAmount(bank('1500.00', 'سوسن عاطف')), 1500, 'bank 1500.00 is not clipped to 150');

console.log('\n=== extractAmount — amounts that already worked (regression guard) ===');
eq(extractAmount(vfOld('250', '01094548142', 'Ahmed F Askar')), 250, 'VF 250 still parses');
eq(extractAmount(vfOld('50', '01090427747', 'HMDYH W Weheby')), 50, 'VF 50 still parses');
eq(extractAmount(vfOld('125.00', '01100067313', 'Yousra A Bassiouny')), 125, 'VF 125.00 still parses');
eq(extractAmount(vfOld('10.00', '01100067313', 'Yousra A Bassiouny')), 10, 'VF 10.00 still parses');
eq(extractAmount(bank('100.00', 'Ibrahim Abd Allah El Galy')), 100, 'bank 100.00 still parses');
eq(extractAmount(bank('150.00', 'سوسن عاطف سالم محمد')), 150, 'bank 150.00 still parses');
eq(extractAmount(vfNew('250.00', '01288611606', 'ISMAIL ABDELSAMEIA')), 250, 'VF new layout 250.00 parses');
eq(extractAmount(vfNew('2500.00', '01000650699', 'اسلام معوض علي عياد')), 2500, 'VF new layout 2500.00 parses');

console.log('\n=== extractAmount — thousands separators + edge cases ===');
eq(extractAmount(bank('1,500.00', 'Test Name')), 1500, 'latin thousands separator');
eq(extractAmount(bank('12,000.50', 'Test Name')), 12000.5, 'latin separator with decimals');
eq(extractAmount(bank('1،500', 'Test Name')), 1500, 'arabic thousands separator');
eq(extractAmount('no money here at all'), null, 'unparseable message returns null');
eq(extractAmount(''), null, 'empty message returns null');

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n=== extractSenderName — "رقم مرجعي" must not leak in (bug D) ===');

eq(
  extractSenderName(bank('100.00', 'Ibrahim Abd Allah El Galy')),
  'Ibrahim Abd Allah El Galy',
  'latin bank name stops before رقم مرجعي',
);
eq(
  extractSenderName(bank('150.00', 'سوسن عاطف سالم محمد')),
  'سوسن عاطف سالم محمد',
  'arabic bank name stops before رقم مرجعي',
);
eq(
  extractSenderName(bank('200.00', 'مى اسامه عبدالخالق فرج')),
  'مى اسامه عبدالخالق فرج',
  'arabic bank name (reported sample) is clean',
);
eq(
  extractSenderName(bank('300.00', 'MOHAMED MAHMOUD')),
  'MOHAMED MAHMOUD',
  'latin bank name (reported sample) is clean',
);

const polluted = /رقم مرجعي|رقم العملية|المسجل/;
assert(!polluted.test(extractSenderName(bank('100.00', 'Ibrahim Abd Allah El Galy')) || ''), 'no label token survives in the name');

console.log('\n=== extractSenderName — Vodafone (was returning null for 81/82 rows) ===');
eq(extractSenderName(vfOld('250', '01094548142', 'Ahmed F Askar')), 'Ahmed F Askar', 'VF old layout latin name');
eq(extractSenderName(vfOld('250', '01022980583', 'Moustafa A Abdo')), 'Moustafa A Abdo', 'VF old layout latin name 2');
eq(
  extractSenderName(vfNew('250.00', '01288611606', 'ISMAIL ABDELSAMEIA ABDELKADER MONTSER')),
  'ISMAIL ABDELSAMEIA ABDELKADER MONTSER',
  'VF new layout latin name',
);
eq(
  extractSenderName(vfNew('2500.00', '01000650699', 'اسلام معوض علي عياد')),
  'اسلام معوض علي عياد',
  'VF new layout arabic name',
);
eq(
  extractSenderName(
    'From : VF-Cash\nتم استلام مبلغ 251.97 جنيه من ؛ المسجل بإسم GAMAL GAMAL MOHAMED ABOUELKAMAL على رقم محفظتك 01065236963 بتاريخ 19:09 26-07-20. رصيدك الحالي: 4249.75 جنيه',
  ),
  'GAMAL GAMAL MOHAMED ABOUELKAMAL',
  'VF row with a missing payer phone still yields a clean name',
);
eq(extractSenderName(''), null, 'empty message returns null');

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n=== extractPayerPhone — both Vodafone layouts, never the receiver ===');

eq(extractPayerPhone(vfOld('250', '01094548142', 'Ahmed F Askar')), '01094548142', 'VF old layout payer phone');
eq(extractPayerPhone(vfNew('250.00', '01288611606', 'ISMAIL ABDELSAMEIA')), '01288611606', 'VF new layout payer phone (no "رقم", "؛" separator)');
eq(extractPayerPhone(vfNew('2500.00', '01000650699', 'اسلام معوض علي عياد')), '01000650699', 'VF new layout payer phone 2');

// The receiver wallet must never be mistaken for the payer.
assert(extractPayerPhone(vfOld('250', '01094548142', 'X Y')) !== '01029010778', 'receiver wallet is not returned (old layout)');
assert(extractPayerPhone(vfNew('250.00', '01288611606', 'X Y')) !== '01065236963', 'receiver wallet is not returned (new layout)');
eq(extractPayerPhone(bank('100.00', 'Ibrahim Abd Allah El Galy')), null, 'bank SMS carries no payer phone');

// ─────────────────────────────────────────────────────────────────────────────
console.log('\n=== unchanged behaviour (reference + provider) ===');
eq(extractReference(bank('100.00', 'Ibrahim', '485363134092')), '485363134092', 'bank reference');
eq(extractPayerPhone('') , null, 'empty message -> no phone');
eq(detectProvider('VF-Cash', vfOld('250', '01094548142', 'A B')), 'vodafone', 'provider detection: vodafone');
eq(detectProvider('BanK-AlAhly', bank('100.00', 'A B')), 'instapay', 'provider detection: instapay');

// ─────────────────────────────────────────────────────────────────────────────
console.log(`\n${'='.repeat(50)}`);
console.log(`  passed: ${passed}   failed: ${failed}`);
console.log('='.repeat(50));
if (failed > 0) process.exit(1);
