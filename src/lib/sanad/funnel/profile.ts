import { normalizeDigits } from '../../funnel/arabic';
import { parseCvDateRange } from '../cv/dates-cv';
import type { MasterCv, MasterSections } from '../cv/types';
import { normalizeCompany } from '../jobs/fingerprint';
import { extractCertificateMentions, extractSkills } from '../jobs/requirements-extract';
import { titleSpecializations } from '../jobs/specializations';
import { SANAD_SKILL_IDS, type SanadCertificateId, type SanadSkillId } from '../jobs/vocab';
import { SANAD_ROLES } from '../jobs/roles';
import { CERTIFICATE_LABEL_AR, GOVERNORATE_LABEL_AR, METRO_LABEL_AR, ROLE_LABEL_AR, SKILL_LABEL, formatYearsAr } from '../match/reasons';
import { SanadMatchProfileSchema, type SanadMatchProfile } from '../match/types';
import { avoidsRole, namedRoles, searchChoices, yearsOfWork } from './job-search';
import { customerPlace } from './customer-place';
import type { CvPart, ExtractedProfile, FunnelState, HandoffReason, JobSearch } from './types';
import type { PaymentMethodId } from '../plans/types';
import { sanadLog } from '../redact';
import { SANAD_TRACK_LABEL_AR } from '../tracks';

export function demographicsShown(state: FunnelState): boolean {
  const shown = state.profileDemographics, profile = state.profile;
  return !!shown && !!profile && shown.gender === profile.gender
    && shown.militaryStatus === profile.militaryStatus && shown.nationality === profile.nationality;
}
export function demographicsConfirmed(state: FunnelState): boolean {
  return state.profileConfirmedAtMs !== null && state.profileDemographics?.confirmed === true && demographicsShown(state);
}

export function currentMasterEmployers(experiences: Pick<MasterSections['experiences'][number], 'company' | 'end' | 'dates'>[]) {
  return experiences.flatMap(x => x.company && (x.end === 'present' || parseCvDateRange(x.dates ?? '').end === 'present')
    ? [x.company] : []);
}

/** Audit #16 (Dec 21): what the approved master still evidences for matching — every clause, so a skill named only
 * in a bullet still counts. Tools/standards come from the requirement vocabulary; programming stacks and working
 * languages (title-only ids) from the specialization detector, clause by clause. */
export function masterMatchFacts(master: Pick<MasterCv, 'clauses'>): { skills: SanadSkillId[]; certificates: SanadCertificateId[] } {
  const text = master.clauses.map(c => c.text).join('\n');
  const found = new Set<string>([...extractSkills(text), ...master.clauses.flatMap(c => titleSpecializations(c.text))]);
  return { skills: SANAD_SKILL_IDS.filter(id => found.has(id)), certificates: extractCertificateMentions(text) };
}
/** Matching reads profile.skills/certificates. After approval they follow the master, deletions included (Python removed
 * from the master stops Python vacancies). Certificates are marked incomplete in the match profile, so one the
 * detector misses only widens matching. */
export function refreshMatchFacts(_profile: Pick<ExtractedProfile, 'skills' | 'certificates'>,
  facts: { skills: SanadSkillId[]; certificates: SanadCertificateId[] }): { skills: SanadSkillId[]; certificates: SanadCertificateId[] } {
  return { skills: [...new Set(facts.skills)], certificates: [...new Set(facts.certificates)] };
}

export function toMatchProfile(state: FunnelState, id: string): SanadMatchProfile | null {
  const p = state.profile;
  if (!p || state.profileConfirmedAtMs === null || p.track === null) return null;
  const a = state.onboarding?.answers ?? {};
  const own = [...new Set(p.roleIds)].filter((role) => SANAD_ROLES[role]?.track === p.track), wanted = own.filter(role => !avoidsRole(state.avoid, role));
  // Never an empty profile: a subscriber without one would silently drop out of the daily lists.
  const roleIds = (wanted.length ? wanted : own).slice(0, 4);
  if (!roleIds.length) return null;
  const currentEmployer = a.currentEmployer !== undefined ? a.currentEmployer : p.currentEmployer;
  const excludedEmployers = [...a.excludedEmployers ?? []];
  // S2#15: Sanad's own protection is kept apart, so it can never push the customer's list past its limit.
  const protectedEmployers: string[] = [];
  const keys = new Set([currentEmployer, ...excludedEmployers].map(name => normalizeCompany(name).key));
  for (const name of [p.currentEmployer, ...state.masterEmployers ?? []]) {
    const key = normalizeCompany(name).key;
    if (name && key && !keys.has(key)) { protectedEmployers.push(name); keys.add(key); }
  }
  const result = SanadMatchProfileSchema.safeParse({
    id, track: p.track, roleIds, years: p.years,
    city: a.residency ?? { governorate: p.governorate, metro: p.metro },
    restrictToGovernorate: a.restrictToGovernorate === true,
    gender: demographicsConfirmed(state) ? p.gender : null,
    militaryStatus: a.militaryStatus !== undefined ? a.militaryStatus : demographicsConfirmed(state) ? p.militaryStatus : null,
    nationality: demographicsConfirmed(state) ? p.nationality : null,
    certificates: p.certificates, certificatesComplete: false, skills: p.skills,
    currentEmployer, excludedEmployers, ...(protectedEmployers.length ? { protectedEmployers: protectedEmployers.slice(0, 40) } : {}), ...(state.avoid?.english ? { avoidEnglish: true } : {}), answers: {},
  });
  // S2#15: a confirmed customer whose profile fails the schema would silently drop out of allocation; say which
  // fields (paths only, never values) so the owner sees it in the logs.
  if (!result.success) sanadLog.warn('funnel:profile', 'invalid match profile', { paths: result.error.issues.map(i => i.path.join('.')).slice(0, 5) });
  return result.success ? result.data : null;
}

// Previously extracted profiles may still have a rounded duration in the generated summary suffix.
function displaySummaryAr(profile: ExtractedProfile): string {
  if (profile.years === null) return profile.summaryAr;
  const years = '(?:أقل من سنة|سنة|سنتين|\\d+ (?:سنين|سنة|شهور))(?: ونص)?';
  return profile.summaryAr.replace(new RegExp(`(عنده|عندها) ${years} خبرة$`, 'u'), `$1 ${formatYearsAr(profile.years)} خبرة`)
    .replace(new RegExp(`، خبرة ${years}$`, 'u'), `، خبرة ${formatYearsAr(profile.years)}`);
}

/** `edited`: they corrected the card, usually because the search categories are not their own job title. */
export const CARD_HEAD = 'راجع بياناتك قبل ما أدوّرلك 👇';
export const CARD_CHOICES = '1️⃣ صح   2️⃣ عدّل';
export function cardTextAr(profile: ExtractedProfile, edited = false): string {
  const lines = [CARD_HEAD, displaySummaryAr(profile)];
  const details: string[] = [];
  if (profile.gender) details.push(`النوع: ${profile.gender === 'female' ? 'أنثى' : 'ذكر'}`);
  if (profile.nationality) details.push(`الجنسية: ${profile.nationality === 'EG' ? 'مصري' : profile.nationality}`);
  const military = { completed: 'أديت الخدمة', exempted: 'إعفاء نهائي', temporary_exemption: 'إعفاء مؤقت', postponed: 'مؤجل', not_applicable: 'مش منطبق' };
  if (profile.militaryStatus) details.push(`موقف الجيش: ${military[profile.militaryStatus]}`);
  if (profile.years !== null) lines.push(`• الخبرة: ${formatYearsAr(profile.years)}`);
  const city = profile.cityText ?? (profile.governorate ? GOVERNORATE_LABEL_AR[profile.governorate] : null);
  const metro = profile.metro && METRO_LABEL_AR[profile.metro];
  if (city || metro) lines.push(`• المكان: ${city && metro && city !== metro ? `${city} (${metro})` : city || metro}`);
  if (profile.certificates.length) lines.push(`• الشهادات: ${profile.certificates.slice(0, 5).map((id) => CERTIFICATE_LABEL_AR[id]).join('، ')}`);
  const seen = new Set<string>();
  const skillTexts = profile.facts.filter((f) => f.type === 'skill').flatMap((f) => f.valueAr.split(/[,،;؛\n|]+/u))
    .map((s) => s.trim()).filter((s) => {
      const key = s.toLowerCase().replace(/\s+/gu, ' ');
      if (!key || seen.has(key)) return false;
      seen.add(key); return true;
    });
  let skills = skillTexts.length ? skillTexts.join('، ') : profile.skills.slice(0, 6).map((id) => SKILL_LABEL[id]).join('، ');
  if (skills.length > 120) {
    const head = skills.slice(0, 119), separator = head.lastIndexOf('، ');
    skills = (separator > 0 ? head.slice(0, separator) : head.replace(/\s+\S*$/u, '')).trimEnd() + '…';
  }
  if (skills) lines.push(`• المهارات: ${skills}`);
  if (details.length) lines.push('• ' + details.join(' · '));
  lines.push(`• هدوّرلك في إعلانات: ${profile.roleIds.map((id) => ROLE_LABEL_AR[id]).join('، ')}`);
  if (edited) lines.push('دي فئات الإعلانات اللي ببحث فيها، ومسماك زي ما هو مكتوب فوق.');
  return lines.join('\n') + '\n\n' + CARD_CHOICES;
}

const REASON_LABELS: Record<HandoffReason, string> = {
  moderator: 'رد من الفريق',
  human_request: 'العميل طلب يكلم موظف',
  ad_lead: 'إعلان CVeeez', cv_request: 'طلب عمل CV', linkedin_request: 'طلب LinkedIn', both: 'شغل وCV', no_cv: 'مفيش CV',
  price_cv: 'سعر CV', mixed: 'طلب شغل وعمل CV', no_track: 'خارج التخصصات المتاحة',
  subscribe: 'طلب اشتراك', price: 'سعر الاشتراك', payment: 'الدفع', paywall_media: 'مرفق بعد المعاينة',
  distress: 'عاجل: كلام عن الموت أو إيذاء النفس — كلّمه بنفسك دلوقتي', unclassified: 'ردود غير مفهومة', edit_rounds: 'استنفاد التعديلات', extraction_failed: 'تعذر قراءة CV',
  master_edit_failed: 'تعديل الـ CV ماتمش (عطل)', master_edit_unclear: 'طلب تعديل CV مش واضح',
  master_pdf_gate: 'تعذر التحقق من ملف CV',
  preview_failed: 'تعذر تجهيز المعاينة',
};
function noteSummary(state: FunnelState): string {
  let summary = normalizeDigits(state.profile ? displaySummaryAr(state.profile) : '')
    .replace(/(?:https?:\/\/|www\.)\S+/giu, '')
    .replace(/[^\s@]+@[^\s@]+/gu, '')
    .replace(/@[^\s،,;؛]+/gu, '')
    .replace(/\+?\d(?:[\s()./-]*\d){7,}/gu, '');
  for (const part of [...state.cvParts, ...state.cvSource ?? []]) if (part.fileId) summary = summary.split(part.fileId).join('');
  return summary.trim().slice(0, 200);
}
const METHOD_LABELS: Record<PaymentMethodId, string> = { vodafone_cash: 'فودافون كاش', instapay: 'إنستاباي', card: 'فيزا أو ماستركارد', bank: 'تحويل بنكي' };
export function handoffNoteAr(state: FunnelState, reason: HandoffReason): string {
  const lines = [`سند — سبب التحويل: ${REASON_LABELS[reason]}`];
  if (state.profile) {
    lines.push(`العميل: ${noteSummary(state)}`);
    lines.push(`الوظايف: ${state.profile.roleIds.map((id) => ROLE_LABEL_AR[id]).join('، ')}`);
  }
  const chat = state.guided, job = chat?.chosen;
  if (chat && !state.profile) {
    const { field: wants, place: where } = state.jobSearch ?? {};
    const said = [chat.closed, wants && (wants.roleId ? ROLE_LABEL_AR[wants.roleId] : SANAD_TRACK_LABEL_AR[wants.track]), chat.years !== undefined && `خبرة ${chat.years ? formatYearsAr(chat.years) : 'مفيش'}`,
      where?.governorate ? GOVERNORATE_LABEL_AR[where.governorate] : where?.metro ? METRO_LABEL_AR[where.metro] : null].filter(Boolean).join('، ');
    if (said) lines.push(`العميل: ${said}`);
  }
  if (chat?.cv?.name) lines.push(`الاسم: ${chat.cv.name}`);
  if (job) lines.push(`الوظيفة اللي اختارها: ${[job.titleAr, job.employerAr].filter(Boolean).join('، ')}`);
  if (state.preview?.status === 'shown') lines.push(`المعاينة: اتعرض عليه ${state.preview.vacancyIds.length} وظايف`);
  if (state.payment?.method) lines.push(state.payment.either ? `اتبعتله رقم التحويل: ${METHOD_LABELS.vodafone_cash} أو ${METHOD_LABELS.instapay}`
    : `طريقة الدفع اللي اختارها: ${METHOD_LABELS[state.payment.method]}`);
  if (state.payment?.plan) lines.push(`اختار: ${state.payment.plan === 'trial' ? 'أسبوع التجربة' : 'الشهر'}`);
  const { field, place } = state.offerSearch ?? {};
  const asked = [field && (field.roleId ? ROLE_LABEL_AR[field.roleId] : SANAD_TRACK_LABEL_AR[field.track]),
    place?.governorate ? GOVERNORATE_LABEL_AR[place.governorate] : place?.metro ? METRO_LABEL_AR[place.metro] : null].filter(Boolean).join(' في ');
  if (asked) lines.push(`آخر بحث طلبه بنفسه: ${asked} (القوايم اليومية ماشية على بياناته اللي فوق، راجعها معاه)`);
  const avoided = [...(state.avoid?.tracks ?? []).map(track => SANAD_TRACK_LABEL_AR[track]), ...(state.avoid?.roleIds ?? []).filter(id => !state.avoid?.tracks?.includes(SANAD_ROLES[id].track)).map(id => ROLE_LABEL_AR[id])];
  if (avoided.length) lines.push(`قال مش عايز: ${avoided.join('، ')}${state.profile?.roleIds.length && state.profile.roleIds.every(id => avoidsRole(state.avoid, id)) ? ' — وده كل اللي في بياناته، اتفق معاه على مجال بديل قبل التفعيل' : ''}`);
  lines.push(`الموافقة: ${state.consent ? 'موجودة' : 'مش موجودة'}`);
  return lines.join('\n').slice(0, 1200);
}

/** No model answers, and what they wrote names the work: the card from their own words, which they check before anything else happens
 * (2026-12-23: with the AI balance empty nobody could get past this step). Null when a file or a field without a clear role needs the model. */
export function profileFromWords(parts: readonly CvPart[], wanted: JobSearch['field'] | null): ExtractedProfile | null {
  const texts = parts.map(part => part.kind === 'text' || part.kind === 'voice_transcript' ? part.text?.trim() : null);
  if (!texts.length || texts.some(text => !text)) return null;
  const text = texts.join('\n'), field = wanted ?? searchChoices(text).field;
  if (!field) return null;
  const roleIds = namedRoles(field);
  if (!roleIds.length) return null;
  const years = yearsOfWork(text), place = customerPlace(text).place;
  return {
    track: field.track, roleIds, years, cityText: null, governorate: place?.governorate ?? null, metro: place?.metro ?? null,
    gender: null, militaryStatus: null, nationality: null, certificates: [], skills: [], currentEmployer: null,
    summaryAr: ROLE_LABEL_AR[roleIds[0]] + (years ? `، خبرة ${formatYearsAr(years)}` : ''),
    facts: [{ id: 'f1', type: 'other', valueAr: text.slice(0, 300), source: 'cv_text', confirmed: false }],
  };
}
