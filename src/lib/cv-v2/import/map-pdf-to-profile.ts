/**
 * Maps the legacy PDF-import parsed output → cv-v2 Profile (Partial).
 *
 * The legacy schema (PDFImportOutput) is FLAT strings — no bilingual split.
 * cv-v2's Profile uses BilingualText everywhere. We detect each string's
 * language with a simple Arabic-script heuristic and place it on the right
 * side; the other side stays empty so the user can hit AR↔EN translate to
 * fill it in.
 *
 * This is pure data — no Firebase, no React. Safe to import from anywhere.
 */

/**
 * ⚠️ DASHBOARD PATCH — one import path.
 *
 * Upstream this type lives at `@/services/cv-import/types`, outside the mirrored
 * `src/lib/cv-v2` boundary. It is vendored alongside this file instead of
 * dragging a whole `services/` tree across, so only the specifier changes.
 */
import type { PDFImportOutput } from './types';
import type {
  Profile,
  BilingualText,
  Contact,
  ExperienceItem,
  EducationItem,
  SkillItem,
  LanguageItem,
  CertificationItem,
  ProjectItem,
  AwardItem,
  CourseItem,
  VolunteerItem,
  PublicationItem,
  ReferenceItem,
} from '@/lib/cv-v2';

/**
 * Arabic-script detection.
 *
 * Ranges, in order: Arabic (U+0600–U+06FF), Arabic Supplement (U+0750–U+077F),
 * Arabic Extended-A (U+08A0–U+08FF), **Arabic Presentation Forms-A
 * (U+FB50–U+FDFF)** and **Presentation Forms-B (U+FE70–U+FEFF)**.
 *
 * The two presentation-form blocks were missing and that was a real bug, not a
 * completeness nit: they are precisely the codepoints the pdf-parse/pdf2json
 * fallback emits (PDFs store Arabic as pre-shaped presentation glyphs). So on
 * exactly the path where text is most likely to be Arabic, every value was
 * classified as English and written to the `en` side of the bilingual field —
 * producing an editor full of Arabic text sitting in the English column.
 */
// Written with \u escapes rather than literal glyphs: the Presentation Forms-B
// range ends at U+FEFF, which is a zero-width no-break space — pasting it
// literally puts invisible irregular whitespace in the source.
const ARABIC = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

function detectLang(s: string | null | undefined): 'ar' | 'en' {
  if (!s) return 'en';
  // If any Arabic char appears, treat the field as Arabic.
  return ARABIC.test(s) ? 'ar' : 'en';
}

/** True when at least one of the supplied values survived `clean()`. */
function hasAny(...values: Array<string | null | undefined>): boolean {
  return values.some((v) => clean(v) !== null);
}

/** Some AI outputs leak the literal strings "null"/"undefined" instead of
 * returning a real null. Render-wise this then shows the word "null" in the
 * CV — exactly what we saw in the production import. Treat them as empty. */
function clean(s: string | null | undefined): string | null {
  if (s == null) return null;
  const t = String(s).trim();
  if (t === '' || t.toLowerCase() === 'null' || t.toLowerCase() === 'undefined') {
    return null;
  }
  return t;
}

function toBilingual(s: string | null | undefined): BilingualText {
  const v = clean(s);
  if (!v) return { ar: '', en: '' };
  const lang = detectLang(v);
  return lang === 'ar' ? { ar: v, en: '' } : { ar: '', en: v };
}

function genId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

/**
 * Is this extraction effectively empty?
 *
 * "Effectively" matters: the model can return a well-formed object full of
 * nulls, or one stray skill scraped off a letterhead, and the route used to hand
 * that back as HTTP 200 with a green confidence badge and an enabled "Apply"
 * button — the user pays an AI credit, clicks Apply, and wipes their editor with
 * nothing. A CV that yielded no name AND no experience AND no skills is a
 * failure, and the caller must surface it as one and refund the quota.
 *
 * Summary/education alone still count as content — a fresh-graduate CV with an
 * education block but no jobs is a legitimate import.
 */
export function isExtractionEmpty(p: PDFImportOutput): boolean {
  const name = clean(p.fullName);
  const summary = clean(p.summary);
  const experiences = (p.experiences ?? []).filter((e) =>
    hasAny(e.jobTitle, e.company) || (e.responsibilities ?? []).some((r) => clean(r)),
  );
  const education = (p.education ?? []).filter((e) => hasAny(e.degree, e.institution, e.field));
  const skills = (p.skills ?? []).filter((s) => clean(s));

  return (
    !name && !summary && experiences.length === 0 && education.length === 0 && skills.length === 0
  );
}

/**
 * Map the raw AI extraction to a Partial<Profile>. Returned fields can be
 * spread directly into the editor's Profile state — anything not present in
 * the source stays at its current Profile value (the caller decides whether
 * to overwrite empty vs. existing).
 */
export function mapPdfToProfile(p: PDFImportOutput): Partial<Profile> {
  const out: Partial<Profile> = {};

  if (p.fullName) out.fullName = toBilingual(p.fullName);
  if (p.jobTitle) out.jobTitle = toBilingual(p.jobTitle);
  if (p.summary) out.summary = toBilingual(p.summary);

  // Contact: linkedin/email/phone/website/github are plain strings; location is
  // bilingual. website + github are new landing fields — the prompt has always
  // asked the model to extract "personal website, GitHub" but the old schema had
  // nowhere to put them, so they were silently discarded.
  const c: Partial<Contact> = {};
  if (clean(p.contactInfo.email)) c.email = clean(p.contactInfo.email)!;
  if (clean(p.contactInfo.phone)) c.phone = clean(p.contactInfo.phone)!;
  if (clean(p.contactInfo.location)) c.location = toBilingual(p.contactInfo.location);
  if (clean(p.contactInfo.linkedin)) c.linkedin = clean(p.contactInfo.linkedin)!;
  if (clean(p.contactInfo.website)) c.website = clean(p.contactInfo.website)!;
  if (clean(p.contactInfo.github)) c.github = clean(p.contactInfo.github)!;
  if (Object.keys(c).length > 0) {
    // Cast: partial merge handled by caller via spread.
    out.contact = c as Contact;
  }

  // Every list below is filtered so an entry with NO usable field never reaches
  // the editor. The extraction schema is deliberately all-nullable now (so a
  // partial entry survives instead of being fabricated or dropped by the model);
  // discarding the fully-blank residue is this mapper's job.
  const experiences = (p.experiences ?? [])
    .filter((e) => hasAny(e.jobTitle, e.company, e.startDate, e.endDate) || (e.responsibilities ?? []).some((r) => clean(r)))
    .map<ExperienceItem>((e) => {
      const endDate = clean(e.endDate) ?? '';
      return {
        id: genId('exp'),
        jobTitle: toBilingual(e.jobTitle),
        company: toBilingual(e.company),
        location: toBilingual(e.location),
        startDate: clean(e.startDate) ?? '',
        endDate,
        // Recompute from the CLEANED endDate so a literal "null"/"undefined"
        // string (now stripped) can't get matched as a real end value.
        isCurrent: /present|current|الآن|حتى/i.test(endDate),
        responsibilities: (e.responsibilities ?? []).filter((r) => clean(r)).map(toBilingual),
      };
    });
  if (experiences.length) out.experiences = experiences;

  const education = (p.education ?? [])
    .filter((e) => hasAny(e.degree, e.institution, e.field, e.startDate, e.endDate, e.description))
    .map<EducationItem>((e) => ({
      id: genId('edu'),
      degree: toBilingual(e.degree),
      institution: toBilingual(e.institution),
      fieldOfStudy: toBilingual(e.field),
      startDate: clean(e.startDate) ?? '',
      endDate: clean(e.endDate) ?? '',
      gpa: clean(e.gpa) ?? '',
      // Carry the academic concentration / focus areas through — previously
      // the multimodal extraction surfaced this then we DROPPED it, so the
      // strongest content on the CV (what the candidate actually studied)
      // was invisible in the rendered output.
      description: toBilingual(e.description),
    }));
  if (education.length) out.education = education;

  const skills = (p.skills ?? []).filter((s) => clean(s));
  if (skills.length) {
    out.skills = skills.map<SkillItem>((s) => ({
      id: genId('skill'),
      name: toBilingual(s),
      level: 'none',
    }));
  }

  const languages = (p.languages ?? []).filter((l) => hasAny(l.name));
  if (languages.length) {
    out.languages = languages.map<LanguageItem>((l) => ({
      id: genId('lang'),
      name: toBilingual(l.name),
      proficiency: toBilingual(l.proficiency),
    }));
  }

  const certifications = (p.certifications ?? []).filter((x) => hasAny(x.name, x.issuer));
  if (certifications.length) {
    out.certifications = certifications.map<CertificationItem>((x) => ({
      id: genId('cert'),
      name: toBilingual(x.name),
      issuer: toBilingual(x.issuer),
      date: clean(x.date) ?? '',
      url: clean(x.url) ?? '',
    }));
  }

  const projects = (p.projects ?? []).filter((pr) => hasAny(pr.name, pr.description));
  if (projects.length) {
    out.projects = projects.map<ProjectItem>((pr) => ({
      id: genId('proj'),
      name: toBilingual(pr.name),
      description: toBilingual(pr.description),
      technologies: (pr.technologies ?? []).filter((t) => clean(t)),
      url: clean(pr.url) ?? '',
      date: clean(pr.date) ?? '',
    }));
  }

  // Newer detailed sections — guarded with ?? [] because the older text-only
  // flow shares this schema and may not populate them.
  const awards = (p.awards ?? []).filter((a) => hasAny(a.name, a.issuer));
  if (awards.length) {
    out.awards = awards.map<AwardItem>((a) => ({
      id: genId('award'),
      name: toBilingual(a.name),
      issuer: toBilingual(a.issuer),
      date: clean(a.date) ?? '',
      description: toBilingual(a.description),
    }));
  }

  const courses = (p.courses ?? []).filter((x) => hasAny(x.name, x.provider));
  if (courses.length) {
    out.courses = courses.map<CourseItem>((x) => ({
      id: genId('course'),
      name: toBilingual(x.name),
      provider: toBilingual(x.provider),
      date: clean(x.date) ?? '',
      url: clean(x.url) ?? '',
    }));
  }

  const volunteer = (p.volunteer ?? []).filter((v) => hasAny(v.role, v.organization));
  if (volunteer.length) {
    out.volunteer = volunteer.map<VolunteerItem>((v) => ({
      id: genId('vol'),
      role: toBilingual(v.role),
      organization: toBilingual(v.organization),
      startDate: clean(v.startDate) ?? '',
      endDate: clean(v.endDate) ?? '',
      description: toBilingual(v.description),
    }));
  }

  const publications = (p.publications ?? []).filter((pub) => hasAny(pub.title, pub.venue));
  if (publications.length) {
    out.publications = publications.map<PublicationItem>((pub) => ({
      id: genId('pub'),
      title: toBilingual(pub.title),
      venue: toBilingual(pub.venue),
      date: clean(pub.date) ?? '',
      url: clean(pub.url) ?? '',
      coAuthors: clean(pub.coAuthors) ?? '',
    }));
  }

  const references = (p.references ?? []).filter((r) => hasAny(r.name, r.email, r.phone));
  if (references.length) {
    out.references = references.map<ReferenceItem>((r) => ({
      id: genId('ref'),
      name: toBilingual(r.name),
      title: toBilingual(r.title),
      company: toBilingual(r.company),
      email: clean(r.email) ?? '',
      phone: clean(r.phone) ?? '',
    }));
  }

  const interests = (p.interests ?? []).filter((i) => clean(i));
  if (interests.length) {
    out.interests = interests.map(toBilingual);
  }

  // GCC personal info — common section in Saudi / Gulf CVs. The cv-v2
  // Profile schema already has a `gcc` block for this (rendered by
  // GCCInfoBlock); the import was simply dropping every field. Map any
  // values the AI found into it.
  const pi = p.personalInfo;
  if (pi) {
    const nationality = clean(pi.nationality);
    const maritalRaw = (clean(pi.maritalStatus) || '').toLowerCase();
    // cv-v2 gcc.maritalStatus enum only carries 'none' | 'single' | 'married'.
    // Divorced/widowed users would map to 'single' (the closest available
    // state) — but we leave that to a separate schema expansion. For now we
    // only set values we can faithfully represent.
    const maritalMap: Record<string, 'single' | 'married'> = {
      'متزوج': 'married', 'متزوجة': 'married', 'married': 'married',
      'أعزب': 'single', 'عزباء': 'single', 'single': 'single',
    };
    const dobStr = clean(pi.dateOfBirth);
    const isHijri = pi.dateOfBirthCalendar === 'hijri';
    const residence = clean(pi.residence);

    // Visa / Iqama status: free text on the page → the cv-v2 enum. Anything we
    // can't confidently classify stays 'none' rather than being guessed, and
    // the caller preserves a value the user already set (see ImportPdfPanel).
    const visaRaw = (clean(pi.visaStatus) || '').toLowerCase();
    const visaStatus: 'citizen' | 'resident' | 'visit' | 'work-visa' | 'none' =
      /citizen|مواطن|جنسية/.test(visaRaw) ? 'citizen'
      : /work.?visa|تأشيرة عمل|رخصة عمل|work permit/.test(visaRaw) ? 'work-visa'
      : /visit|زيارة/.test(visaRaw) ? 'visit'
      : /resident|iqama|إقامة|اقامة/.test(visaRaw) ? 'resident'
      : 'none';

    const hasPersonal = nationality || dobStr || maritalRaw || residence || visaRaw;
    if (hasPersonal) {
      const blank = { ar: '', en: '' };
      out.gcc = {
        nationality: nationality ? toBilingual(nationality) : blank,
        visaStatus,
        hijriDateOfBirth: isHijri && dobStr ? dobStr : '',
        gregorianDateOfBirth: !isHijri && dobStr ? dobStr : '',
        maritalStatus: maritalMap[maritalRaw] || 'none',
        saudizationCategory: nationality && /سعود|saudi/i.test(nationality) ? 'saudi' : 'none',
      };
    }

    // Residence maps to contact.location in the cv-v2 schema. Recover it (it
    // was previously extracted then dropped) — but only when the contact path
    // didn't already set a real location, so a genuine contactInfo.location is
    // never overwritten.
    if (residence && !clean(p.contactInfo.location)) {
      out.contact = { ...(out.contact ?? {}), location: toBilingual(residence) } as Contact;
    }
  }

  return out;
}
