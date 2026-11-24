import { MASTER_CV_FIXTURES } from '../cv/fixtures';
/** Deliberately fictional: safe built-in text fixtures for public-data simulator calls. */
export const SYNTHETIC_CVS = [
  { labelAr: 'محاسب تكاليف تجريبي', text: `سيرة ذاتية وهمية بالكامل للاختبار — أحمد تجريبي
محاسب تكاليف، ساكن في مدينة نصر، القاهرة. خبرة خمس سنوات في محاسبة المصانع وإعداد تقارير التكاليف وتحليل الانحرافات ومتابعة المخزون. حاصل على بكالوريوس تجارة قسم محاسبة من جامعة افتراضية. اشتغلت في مصنع تجريبي من سنة 2021 حتى الآن، وبستخدم SAP وExcel يومياً لإعداد الموازنات ومراجعة تكلفة الإنتاج والتسويات الشهرية. اللغة العربية ممتازة والإنجليزية جيدة. كل أسماء الأشخاص والشركات والجامعة هنا وهمية، ومفيش أي بيانات تواصل حقيقية في السيرة دي.` },
  { labelAr: 'مهندس مدني تجريبي', text: `SYNTHETIC CV — Omar Testperson, a fictional civil engineer for internal testing only.
Location: 6th of October, Giza, Egypt. Four years of civil engineering experience with Fictional Construction Company. Bachelor of Civil Engineering from Example University. Experience includes site supervision, quantity surveying, concrete inspection, preparing technical reports and coordinating drawings with the design team. Software: AutoCAD and ETABS. Arabic native, English good. All names and employment details are invented. This is not a real applicant and contains no real email address or phone number.` },
  { labelAr: 'مهندسة معمارية تجريبية', text: `سيرة وهمية للتجربة فقط — سارة تجريبية، مهندسة معمارية في الإسكندرية.
Architect with two years of experience at Imaginary Design Studio, a fictional employer. بكالوريوس هندسة معمارية من جامعة تجريبية غير حقيقية. بشتغل على التصميم المعماري وإعداد الرسومات التنفيذية ومراجعة توزيع المساحات والتنسيق مع فرق الإنشاءات. Software: Revit. بستخدم Revit في بناء نماذج المباني ومراجعة اللوحات وإعداد العروض للمشاريع السكنية. Arabic native and English good. كل المعلومات والأسماء هنا مصطنعة بالكامل للاختبار، ومفيش رقم موبايل أو بريد إلكتروني حقيقي.` },
  ...MASTER_CV_FIXTURES.map(cv => ({ labelAr: `سيرة كاملة تجريبية — ${cv.id}`, text: cv.text })),
] as const;

export function isSyntheticFixtureText(text: string): boolean {
  return SYNTHETIC_CVS.some(cv => text.trim() === cv.text.trim());
}
