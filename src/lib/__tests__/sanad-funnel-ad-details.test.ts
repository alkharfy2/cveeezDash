/** What an ad says about itself, and the duties Sanad may write (#171): read by rules, and missing whenever it is not clearly there. Invented ads. */
import './sanad-test-guard';
import assert from 'node:assert/strict';
import { licenceFits, personFits, readJobAd } from '../sanad/funnel/ad-details';
import { usableDuties } from '../sanad/funnel/duties';

const ad = (...lines: string[]) => readJobAd(lines.join('\n'));

// The pay: a sum, a range, «لحد»; never a bonus, a foreign salary or a phone number.
assert.deepEqual(ad('المرتب: 7000 جنيه + حافز'), { salaryAr: '7000 جنيه', salaryMax: 7000 });
assert.deepEqual(ad('الراتب من ٨٠٠٠ إلى ١٠٬٠٠٠ جنيه'), { salaryAr: 'من 8000 لـ10000 جنيه', salaryMax: 10000 });
assert.deepEqual(ad('مطلوب عامل إنتاج (7500 جنيه)'), { salaryAr: '7500 جنيه', salaryMax: 7500 });
assert.deepEqual(ad('المرتب يبدأ من 6000 جنيه'), { salaryAr: 'من أول 6000 جنيه' }, 'no highest: a wish for more does not leave it out');
for (const none of ['حوافز 7000 جنيه', 'الراتب المتوقع 9000', 'المرتب 3000 ريال', 'المرتب يحدد بعد المقابلة', 'للتواصل 01000000001', 'خبرة 2015']) assert.equal(ad(none).salaryAr, undefined, none);

// The age, the degree and the hours.
assert.deepEqual(ad('السن من 21 إلى 35 سنة'), { ageAr: 'من 21 لـ35 سنة', ageMin: 21, ageMax: 35 });
assert.deepEqual(ad('السن لا يزيد عن 40 سنة'), { ageAr: 'لحد 40 سنة', ageMax: 40 }); assert.deepEqual(ad('السن لا يقل عن 25'), { ageAr: 'من 25 سنة', ageMin: 25 });
assert.equal(ad('المؤهل: متوسط أو فوق المتوسط').degreeAr, 'فوق المتوسط أو متوسط'); assert.equal(ad('لا يشترط مؤهل').degreeAr, 'مش شرط'); assert.equal(ad('المؤهل: عال - متوسط حسب المهنة المطلوبة').degreeAr, undefined);
assert.equal(ad('مواعيد العمل من 9 ص إلى 5 م').hoursAr, 'من 9 الصبح لـ5 العصر'); assert.equal(ad('8 ساعات عمل').hoursAr, '8 ساعات في اليوم');
assert.equal(ad('المقابلات من 10 ص إلى 2 م').hoursAr, undefined, 'the hours of an interview are not the hours of the job');

// The licence: the lowest one that is enough.
assert.equal(ad('سائق رخصة أولى أو ثانية').licence, 'second'); assert.equal(ad('رخصة مهنية سارية').licence, 'third'); assert.equal(ad('مطلوب سائق').licence, undefined);
assert.ok(licenceFits('first', { licence: 'third' })); assert.ok(!licenceFits('private', { licence: 'third' })); assert.ok(licenceFits('private', {}));

// The address, and the date only when the source states one. Nothing with a number to call is ever repeated.
assert.equal(ad('العنوان: شارع النصر، مدينة نصر').addressAr, 'شارع النصر، مدينة نصر'); assert.equal(ad('المكان: Remote').addressAr, undefined);
// #182: the ad's own age and degree against the customer's. What the ad does not say hides nothing, except from somebody under 18.
for (const [one, who, fits] of [[{ ageMax: 30 }, { age: 42 }, false], [{ ageMin: 21, ageMax: 50 }, { age: 42 }, true], [{ ageMin: 21 }, { age: 19 }, false], [{}, { age: 42 }, true], [{}, {}, true], [{ ageMax: 30 }, {}, true],
  [{}, { age: 15 }, false], [{ ageMax: 30 }, { age: 17 }, false], [{ ageMin: 16 }, { age: 17 }, true], [{ ageMin: 18 }, { age: 17 }, false], [{}, { age: 18 }, true],
  [{ degreeAr: 'بكالوريوس' }, { degree: 2 }, false], [{ degreeAr: 'عالي أو متوسط' }, { degree: 2 }, true], [{ degreeAr: 'متوسط على الأقل' }, { degree: 1 }, false], [{ degreeAr: 'متوسط على الأقل' }, { degree: 4 }, true], [{ degreeAr: 'مش شرط' }, { degree: 0 }, true], [{ degreeAr: 'عالي' }, { degree: null }, true]] as const)
  assert.equal(personFits(one, who), fits, JSON.stringify([one, who]));
assert.deepEqual(readJobAd(null), {}); assert.deepEqual(readJobAd('', 5), { deadlineMs: 5 });

// Ordinary duties may be new, a fact may not.
const plain = ['استقبال العملاء والرد على أسئلتهم', 'ترتيب البضاعة على الرفوف', 'تحصيل الحساب وتسليم الباقي'];
assert.deepEqual(usableDuties(plain.map(line => `• ${line}.`), 'كاشير'), plain);
for (const fact of ['زيادة المبيعات 20%', 'الحصول على شهادة معتمدة', 'العمل على برنامج SAP', 'للتواصل 01000000001', 'موظف ممتاز في الشغل']) assert.equal(usableDuties([...plain.slice(0, 2), fact], 'كاشير'), null, fact);
assert.ok(usableDuties([...plain.slice(0, 2), 'تسجيل الفواتير على SAP'], 'محاسب على SAP'), 'a name they wrote themselves is theirs'); assert.equal(usableDuties(plain.slice(0, 2), 'كاشير'), null);
console.log('✓ the ad says it or it is missing, and a written duty is never a fact');
