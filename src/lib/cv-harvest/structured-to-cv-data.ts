/**
 * The vendored structured CV extraction → this pipeline's `CvDataInput`.
 *
 * ── Why this file exists ───────────────────────────────────────────────────
 *
 * The repo carries TWO ways to read a client's CV, and harvest was using the
 * worse one. `importCvFromFile` (written for the WhatsApp funnel) flattens a
 * résumé into `clientSkills: string`, `clientExperience: string` — strings
 * shaped for a moderator typing into a task form. The site's own engine, sat
 * right next to it, already returns `skills: string[]`, `responsibilities:
 * string[]` per role, and the summary transcribed in full.
 *
 * Measured on a real client's CV, the flat path produced:
 *   - "rules" and "and specifications" as separate SKILLS, because the model
 *     was asked for a comma-separated string and real skills contain commas
 *   - ~25 accomplishment bullets discarded outright, leaving an experience
 *     section that listed employers and said nothing about the work
 *   - no summary at all
 *
 * None of that is recoverable downstream: the structure is destroyed at
 * extraction, and every later "fix" is guesswork over a shredded value.
 *
 * ── Why it converts to strings instead of carrying the Profile ─────────────
 *
 * The moderator's review dialog, the apply route, the completeness gate and
 * the AI writer all read the task's string fields. Rewriting that chain to
 * carry a Profile is a much larger change with a much larger blast radius.
 *
 * So this writes the structure into the string conventions the pipeline ALREADY
 * parses losslessly — one skill per line, and "Title | Company | Dates"
 * followed by "- " bullets, which `to-profile`'s role parser turns back into
 * separate experiences with their bullets attached. Nothing is lost in the
 * round trip, and the review UI keeps working unchanged.
 */

import type { PDFImportOutput } from '@/lib/cv-v2/import/types';
import type { CvDataInput } from '@/lib/funnel/completeness';

const clean = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** "Jan 2020 - Present", "2018", or '' — whatever the CV actually said. */
function dateRange(start: unknown, end: unknown): string {
  const s = clean(start);
  const e = clean(end);
  if (s && e) return `${s} - ${e}`;
  return s || e;
}

/**
 * Roles as "Title | Company | Dates" with "- " bullets beneath.
 *
 * The pipe is the separator on purpose: a job title contains commas, slashes
 * and dashes ("Engineer Supervisor & Technical Office Engineer, UTC") but never
 * a pipe, so the header stays unambiguously parseable.
 */
function formatExperience(p: PDFImportOutput): string {
  const blocks: string[] = [];
  for (const e of p.experiences || []) {
    const title = clean(e.jobTitle);
    const company = clean(e.company);
    if (!title && !company) continue;
    const dates = dateRange(e.startDate, e.endDate);
    // The header keeps all three slots even when one is unknown, so the parser
    // never mistakes a two-field line for something else.
    blocks.push([title || '—', company || '—', dates || '—'].join(' | '));
    for (const r of e.responsibilities || []) {
      const line = clean(r);
      // A bullet that already starts with a marker would come out as "- - x".
      if (line) blocks.push(`- ${line.replace(/^[-•*‣·]\s*/, '')}`);
    }
  }
  return blocks.join('\n');
}

/** One qualification per line — what to-profile and the writer both expect. */
function formatEducation(p: PDFImportOutput): string {
  return (p.education || [])
    .map((e) => {
      const head = [clean(e.degree), clean(e.field), clean(e.institution)]
        .filter(Boolean)
        .join(' – ');
      // Grade and graduation year ride on the same line rather than becoming
      // separate "qualifications", which is how one degree became four rows.
      const tail = [dateRange(e.startDate, e.endDate), clean(e.gpa), clean(e.description)]
        .filter(Boolean)
        .join(', ');
      return [head, tail].filter(Boolean).join(' — ');
    })
    .filter(Boolean)
    .join('\n');
}

/**
 * English level from the languages list.
 *
 * Only English, and only when the CV names it. Inferring "Good" from the fact
 * that the CV is written in English would be putting a claim on the page that
 * the client never made.
 */
function englishLevel(p: PDFImportOutput): string {
  const en = (p.languages || []).find((l) => /english|إنجليزي|انجليزي/i.test(clean(l.name)));
  return en ? clean(en.proficiency) : '';
}

/**
 * Is this actually a CV?
 *
 * Replaces the flat extractor's `isCv` flag, which the structured schema has no
 * equivalent for. A name alone is NOT enough — a payment receipt, a national ID
 * and a certificate photo all carry a name, and letting one through means
 * another document's details land on this client's CV. Demanding at least one
 * CV-shaped section is the same bar the old flag was defending.
 */
export function looksLikeCvExtraction(p: PDFImportOutput): boolean {
  const roles = (p.experiences || []).filter((e) => clean(e.jobTitle) || clean(e.company));
  const edu = (p.education || []).filter((e) => clean(e.degree) || clean(e.institution));
  const skills = (p.skills || []).filter((s) => clean(s));
  return roles.length > 0 || edu.length > 0 || skills.length > 0;
}

export function structuredToCvData(p: PDFImportOutput): CvDataInput {
  const out: CvDataInput = {};
  // Only the STRING fields. CvDataInput also carries clientExperienceList
  // (Experience[]), and a generic keyof setter would claim to write that too.
  type StringField = {
    [K in keyof CvDataInput]: CvDataInput[K] extends string | undefined ? K : never;
  }[keyof CvDataInput];
  const set = (k: StringField, v: string) => {
    if (v) (out as Record<string, string>)[k as string] = v;
  };

  set('clientName', clean(p.fullName));
  set('clientJobTitle', clean(p.jobTitle));
  set('clientSummary', clean(p.summary));
  set('clientEmail', clean(p.contactInfo?.email));
  set('clientPhone', clean(p.contactInfo?.phone));
  set('clientCountry', clean(p.contactInfo?.location));
  set('clientLinkedIn', clean(p.contactInfo?.linkedin));
  set('clientExperience', formatExperience(p));
  set('clientEducation', formatEducation(p));
  // ONE PER LINE. Joining with commas is what shredded these in the first
  // place — the model returns clean phrases and a comma join throws the
  // boundaries away again on the way out.
  set('clientSkills', (p.skills || []).map(clean).filter(Boolean).join('\n'));
  set('englishLevel', englishLevel(p));

  return out;
}
