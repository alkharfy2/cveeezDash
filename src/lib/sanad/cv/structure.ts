import type { ClauseKind, MasterCv, MasterSections } from './types';
import { parseCvDateRange } from './dates-cv';

/** One registry owns both validation and correction destinations. Item targets include their code id. */
export interface ClauseSlot {
  section: string; kind: ClauseKind; ids: string[];
  set(ids: string[]): void;
  list: boolean;
}
export function clauseSlots(s: MasterSections): ClauseSlot[] {
  const out: ClauseSlot[] = [];
  const one = <K extends string>(obj: Record<K, string | null>, key: K, section: string, kind: ClauseKind) => {
    out.push({ section, kind, list: false, ids: obj[key] ? [obj[key]!] : [], set: ids => { obj[key] = ids[0] ?? null; } });
  };
  const many = <K extends string>(obj: Record<K, string[]>, key: K, section: string, kind: ClauseKind) => {
    out.push({ section, kind, list: true, ids: obj[key], set: ids => { obj[key] = ids; } });
  };
  one(s, 'name', 'name', 'name'); one(s, 'headline', 'headline', 'headline'); many(s, 'summary', 'summary', 'summary');
  one(s.contact, 'email', 'contact.email', 'email'); one(s.contact, 'phone', 'contact.phone', 'phone');
  one(s.contact, 'location', 'contact.location', 'location'); many(s.contact, 'links', 'contact.links', 'link');
  for (const x of s.experiences) {
    const p = `experiences.${x.id}`;
    one(x, 'title', `${p}.title`, 'exp_title'); one(x, 'company', `${p}.company`, 'exp_company');
    one(x, 'location', `${p}.location`, 'exp_location'); one(x, 'dates', `${p}.dates`, 'exp_dates');
    many(x, 'bullets', `${p}.bullets`, 'exp_bullet');
  }
  for (const x of s.education) {
    const p = `education.${x.id}`;
    one(x, 'degree', `${p}.degree`, 'edu_degree'); one(x, 'field', `${p}.field`, 'edu_field');
    one(x, 'institution', `${p}.institution`, 'edu_institution'); one(x, 'dates', `${p}.dates`, 'edu_dates');
    many(x, 'notes', `${p}.notes`, 'edu_note');
  }
  for (const x of s.certifications) {
    const p = `certifications.${x.id}`;
    one(x, 'name', `${p}.name`, 'cert_name'); one(x, 'issuer', `${p}.issuer`, 'cert_issuer'); one(x, 'date', `${p}.date`, 'cert_date');
  }
  for (const x of s.courses) {
    const p = `courses.${x.id}`;
    one(x, 'name', `${p}.name`, 'course_name'); one(x, 'provider', `${p}.provider`, 'course_provider'); one(x, 'date', `${p}.date`, 'course_date');
  }
  for (const x of s.activities ?? []) {
    const p = `activities.${x.id}`;
    one(x, 'name', `${p}.name`, 'activity_name'); one(x, 'organization', `${p}.organization`, 'activity_organization'); one(x, 'date', `${p}.date`, 'activity_date');
  }
  many(s, 'skills', 'skills', 'skill');
  for (const x of s.languages) {
    one(x, 'name', `languages.${x.id}.name`, 'language_name'); one(x, 'level', `languages.${x.id}.level`, 'language_level');
  }
  for (const x of s.projects) {
    one(x, 'name', `projects.${x.id}.name`, 'project_name'); one(x, 'description', `projects.${x.id}.description`, 'project_desc');
  }
  return out;
}
export function refreshDates(master: Pick<MasterCv, 'clauses' | 'sections'>): void {
  const text = (id: string | null) => master.clauses.find(c => c.id === id)?.text ?? '';
  for (const x of master.sections.experiences) Object.assign(x, parseCvDateRange(text(x.dates)));
  for (const x of master.sections.education) {
    const { start, end } = parseCvDateRange(text(x.dates));
    x.end = end === 'present' ? null : end ?? start;
  }
}
