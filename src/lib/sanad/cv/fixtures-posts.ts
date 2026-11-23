/** Entirely fictional public posts and annotated parser answers; never call a live provider. */
import type { SanadJobParsed } from '../jobs/schema';
interface PostFixture {
  id: string; title: string; description: string; employerName: string | null; confidential: boolean;
  roleId: string | null; track: string; golden: SanadJobParsed;
}
function post(id: string, title: string, description: string, roleId: string | null,
  track: 'engineering' | 'accounting' | 'other', language: 'en' | 'ar' | 'mixed',
  extra: Partial<SanadJobParsed> = {}): PostFixture {
  const employerName = extra.confidential ? null : 'Fictional Public Works';
  return { id, title, description, employerName, confidential: extra.confidential ?? false, roleId, track,
    golden: { employer: employerName, confidential: false, role: title, track, city: null, applyEmail: null,
      subjectInstruction: null, requestedFields: [], requirements: { residency: null, nationality: null, gender: null,
        militaryServiceRequired: false, minYears: null, maxYears: null, certificates: [] },
      postedDate: null, language, feeRequest: false, scamSignals: [], ...extra } };
}
export const JOB_POST_FIXTURES: readonly PostFixture[] = [
  post('site', 'Site Engineer', `Fictional Public Works seeks a Site Engineer for concrete inspection and quantity surveying.
AutoCAD and Microsoft Excel required. Subject: Site Engineer – Ref SE-12
Send to careers@example.com. State expected salary and notice period. Quote code SE-12.`, 'eng_site', 'engineering', 'en', {
    applyEmail: 'careers@example.com', subjectInstruction: 'Subject: Site Engineer – Ref SE-12',
    requestedFields: [{ kind: 'expected_salary', label: 'expected salary', value: null },
      { kind: 'notice_period', label: 'notice period', value: null }, { kind: 'code', label: 'Quote code SE-12', value: 'SE-12' }] }),
  post('accountant-ar', 'محاسب عام', `تعلن شركة الحسابات الوهمية عن وظيفة محاسب عام لمتابعة الضرائب والفاتورة الإلكترونية.
يشترط إجادة اكسل. اكتب في عنوان الإيميل اسم الوظيفة.
يرجى كتابة الراتب المتوقع وفترة الإخطار. أرسل إلى jobs@example.com.`, 'acc_general', 'accounting', 'ar', {
    subjectInstruction: 'اكتب في عنوان الإيميل اسم الوظيفة', applyEmail: 'jobs@example.com',
    requestedFields: [{ kind: 'expected_salary', label: 'الراتب المتوقع', value: null },
      { kind: 'notice_period', label: 'فترة الإخطار', value: null }] }),
  post('cost', 'Cost Accountant', `Fictional Public Works is hiring a Cost Accountant for inventory and cost accounting.
SAP, Excel and CMA preferred. Subject: Cost Accountant / CA-7.`, 'acc_cost', 'accounting', 'en', {
    subjectInstruction: 'Subject: Cost Accountant / CA-7' }),
  post('mechanical', 'Mechanical Engineer', `Fictional Public Works needs a Mechanical Engineer for manufacturing maintenance.
SolidWorks, preventive maintenance and pumps.`, 'eng_mechanical', 'engineering', 'en'),
  post('electrical-ar', 'Electrical Engineer', `مطلوب مهندس كهرباء لدى شركة الطاقة الافتراضية لتصميم الإضاءة وحساب الأحمال.
يشترط تنسيق الموقع ومراجعة اللوحات الكهربائية وإجادة اوتوكاد.`, 'eng_electrical', 'engineering', 'ar'),
  post('confidential', 'Internal Auditor', `Confidential employer seeks an Internal Auditor with CPA or CIA and IFRS.
Review controls and financial statements.`, 'acc_audit', 'accounting', 'en', { confidential: true }),
  post('mixed', 'مهندس مدني Civil Engineer', `مطلوب مهندس مدني لمشروعات افتراضية. Civil Engineer for concrete inspection.
AutoCAD and quantity surveying. يرجى إرسال السيرة الذاتية لمراجعة الخبرات.`, 'eng_civil', 'engineering', 'mixed', {
    // Deliberately fabricated: the brief must drop all three invented pieces.
    subjectInstruction: 'Subject: Perfect Candidate', requestedFields: [
      { kind: 'current_salary', label: 'current salary', value: null },
      { kind: 'code', label: 'AutoCAD', value: 'INVENTED-99' }] }),
  post('unrelated', 'Marine Biologist', `Fictional Ocean Laboratory seeks a Marine Biologist for coral genomics,
plankton taxonomy, underwater acoustics and pelagic ecosystem research.`, null, 'other', 'en'),
];
