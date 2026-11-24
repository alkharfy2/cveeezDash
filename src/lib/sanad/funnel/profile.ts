import { normalizeDigits } from '../../funnel/arabic';
import { SANAD_ROLES } from '../jobs/roles';
import { CERTIFICATE_LABEL_AR, GOVERNORATE_LABEL_AR, METRO_LABEL_AR, ROLE_LABEL_AR, SKILL_LABEL, formatYearsAr } from '../match/reasons';
import { SanadMatchProfileSchema, type SanadMatchProfile } from '../match/types';
import type { ExtractedProfile, FunnelState, HandoffReason } from './types';

export function toMatchProfile(state: FunnelState, id: string): SanadMatchProfile | null {
  const p = state.profile;
  if (!p || state.profileConfirmedAtMs === null || p.track === null) return null;
  const a = state.onboarding?.answers ?? {};
  const roleIds = [...new Set(p.roleIds)].filter((role) => SANAD_ROLES[role]?.track === p.track).slice(0, 4);
  if (!roleIds.length) return null;
  const result = SanadMatchProfileSchema.safeParse({
    id, track: p.track, roleIds, years: p.years,
    city: a.residency ?? { governorate: p.governorate, metro: p.metro },
    restrictToGovernorate: a.restrictToGovernorate === true,
    gender: p.gender, militaryStatus: a.militaryStatus ?? p.militaryStatus, nationality: p.nationality,
    certificates: p.certificates, certificatesComplete: false, skills: p.skills,
    currentEmployer: a.currentEmployer !== undefined ? a.currentEmployer : p.currentEmployer,
    excludedEmployers: a.excludedEmployers ?? [], answers: {},
  });
  return result.success ? result.data : null;
}

export function cardTextAr(profile: ExtractedProfile): string {
  const lines = [`انت: ${profile.summaryAr}`];
  if (profile.years !== null) lines.push(`• الخبرة: ${formatYearsAr(profile.years)}`);
  const city = profile.cityText ?? (profile.governorate ? GOVERNORATE_LABEL_AR[profile.governorate] : null);
  if (city || profile.metro) lines.push(`• المكان: ${city ?? ''}${profile.metro ? ` (${METRO_LABEL_AR[profile.metro]})` : ''}`);
  if (profile.certificates.length) lines.push(`• الشهادات: ${profile.certificates.slice(0, 5).map((id) => CERTIFICATE_LABEL_AR[id]).join('، ')}`);
  if (profile.skills.length) lines.push(`• المهارات: ${profile.skills.slice(0, 6).map((id) => SKILL_LABEL[id]).join('، ')}`);
  lines.push(`• الوظايف اللي تناسبك: ${profile.roleIds.map((id) => ROLE_LABEL_AR[id]).join('، ')}`);
  return lines.join('\n') + '\n\nالكلام ده صح؟\n1️⃣ صح\n2️⃣ عدّل';
}

const REASON_LABELS: Record<HandoffReason, string> = {
  moderator: 'رد من الفريق',
  ad_lead: 'إعلان CVeeez', cv_request: 'طلب عمل CV', both: 'شغل وCV', no_cv: 'مفيش CV',
  price_cv: 'سعر CV', mixed: 'طلب شغل وعمل CV', no_track: 'خارج التخصصات المتاحة',
  subscribe: 'طلب اشتراك', price: 'سعر الاشتراك', payment: 'الدفع', paywall_media: 'مرفق بعد المعاينة',
  unclassified: 'ردود غير مفهومة', edit_rounds: 'استنفاد التعديلات', extraction_failed: 'تعذر قراءة CV',
  master_pdf_gate: 'تعذر التحقق من ملف CV',
  preview_failed: 'تعذر تجهيز المعاينة',
};
function noteSummary(state: FunnelState): string {
  let summary = normalizeDigits(state.profile?.summaryAr ?? '')
    .replace(/(?:https?:\/\/|www\.)\S+/giu, '')
    .replace(/[^\s@]+@[^\s@]+/gu, '')
    .replace(/@[^\s،,;؛]+/gu, '')
    .replace(/\+?\d(?:[\s()./-]*\d){7,}/gu, '');
  for (const part of [...state.cvParts, ...state.cvSource ?? []]) if (part.fileId) summary = summary.split(part.fileId).join('');
  return summary.trim().slice(0, 200);
}
export function handoffNoteAr(state: FunnelState, reason: HandoffReason): string {
  const lines = [`سند — سبب التحويل: ${REASON_LABELS[reason]}`];
  if (state.profile) {
    lines.push(`انت: ${noteSummary(state)}`);
    lines.push(`الوظايف: ${state.profile.roleIds.map((id) => ROLE_LABEL_AR[id]).join('، ')}`);
  }
  if (state.preview?.status === 'shown') lines.push(`المعاينة: اتعرض عليه ${state.preview.vacancyIds.length} وظايف`);
  lines.push(`الموافقة: ${state.consent ? 'موجودة' : 'مش موجودة'}`);
  return lines.join('\n').slice(0, 1200);
}
