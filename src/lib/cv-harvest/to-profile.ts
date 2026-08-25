/**
 * Harvested client data → a cv-v2 `Profile` the renderer can draw.
 *
 * Deliberately routed through `mapPdfToProfile` rather than hand-built. That
 * mapper is what the site's WhatsApp bridge uses, and it carries fixes that
 * took production incidents to find: Arabic/Latin script detection (including
 * the Arabic presentation-forms range), which side of a bilingual field a value
 * belongs on, and dropping list entries that are entirely blank instead of
 * letting an empty row reach the page. Re-deriving any of that here would be a
 * second, worse copy of a solved problem.
 *
 * NO THIRD DATA SHAPE. `CvDataInput` is already the profile contract this
 * system agreed on — the funnel collects into it, the completeness gate scores
 * it, harvest fills it, and it mirrors `Task`'s own field names. This file is a
 * translation, not a new model.
 */

import { mapPdfToProfile } from '@/lib/cv-v2/import/map-pdf-to-profile';
import { emptyProfile } from '@/lib/cv-v2/fixtures/empty-profile';
import type { Profile } from '@/lib/cv-v2/schema';
import type { CvDataInput } from '@/lib/funnel/completeness';
import type { Experience } from '@/lib/types/task';

/**
 * Split a free-text list the way clients actually write one.
 *
 * Commas are the LAST resort, not the first, because a skill routinely contains
 * one. Splitting a real harvested value on every comma produced this, on a CV
 * that went to a client:
 *
 *   "Preparing bid documents, rules, and specifications"
 *     → "Preparing bid documents" · "rules" · "and specifications"
 *   "Preparing, reviewing, and checking invoices and price difference statements"
 *     → "Preparing" · "reviewing" · "and checking invoices…"
 *
 * A skills grid containing the single word "rules" is the clearest possible
 * signal that a machine wrote the CV. So: trust an explicit separator when the
 * writer gave one, and when only commas are available, glue the fragments that
 * are plainly continuations back onto the item they were torn from.
 */
function splitList(v: string | undefined, limit: number): string[] {
  if (!v) return [];

  // A newline, bullet, pipe or middot is an unambiguous "next item" — nobody
  // puts one mid-skill. If the writer used one, believe them and stop.
  const explicit = v.split(/[\n·|•]/).map((s) => s.trim()).filter(Boolean);
  if (explicit.length > 1) return explicit.slice(0, limit);

  const parts = v.split(/[،,]/).map((s) => s.trim()).filter(Boolean);
  if (parts.length < 2) return parts.slice(0, limit);

  // "autocad, excel, word" is a lowercase LIST, not a broken sentence — the
  // continuation rule below must not collapse it into one entry. Only treat
  // case as meaningful when the value actually mixes both.
  const mixedCase = parts.some((p) => /^[A-Z]/.test(p)) && parts.some((p) => /^[a-z]/.test(p));

  const out: string[] = [];
  for (const part of parts) {
    const isContinuation =
      out.length > 0 && (
        // "and specifications", "or equivalent", "و التسليم" — a conjunction
        // opening an item means the comma before it was serial, not a boundary.
        //
        // The SPACE is required, and that deliberately excludes Arabic's
        // attached waw ("والمواصفات"). Tempting to add, and wrong: the same
        // surface form carries both meanings, and the one this would break is
        // the commoner of the two.
        //
        //   «إعداد مستندات، والقواعد، والمواصفات»  -> ONE skill, split today
        //   «أوتوكاد، وإكسل، وبريمافيرا»            -> THREE skills, correct today
        //
        // English has case to tell them apart; Arabic has nothing here. Since
        // the structured extractor now emits one skill per LINE, comma-splitting
        // only ever sees legacy or hand-typed data — so the safe default is to
        // split, and merging would corrupt correct lists to rescue stale ones.
        /^(and|or|و|أو)\s/i.test(part)
        // "…, rules, …" — a lowercase start inside an otherwise capitalised
        // list is the tail of the previous phrase.
        || (mixedCase && /^[a-z]/.test(part))
      );
    if (isContinuation) out[out.length - 1] += `, ${part}`;
    else out.push(part);
  }
  return out.slice(0, limit);
}

/**
 * Is this line the client TALKING TO US, rather than describing their work?
 *
 * The harvest reads the WhatsApp thread, and a client's messages carry both —
 * their history and their revision requests, in the same breath. Nothing
 * separated them, so the requests were filed as job responsibilities and
 * PRINTED ON THE CV. Measured on live documents: 3 of 31 shipped this way,
 * with bullets reading
 *
 *   «و عايز السي في يركز علي شغل الاستيل»   (I want the CV to focus on steel)
 *   «و زودلي الكود السعودي»                  (add the Saudi code for me)
 *   «ده السي في»                             (this is the CV)
 *
 * under a real client's employment history.
 *
 * TWO NARROW RULES, deliberately not one broad one.
 *
 * The obvious rule — "drop any line mentioning a CV" — is wrong in this
 * business specifically. An HR or recruitment client has legitimate bullets
 * about screening CVs, and this company writes CVs for HR people. So a mention
 * of the document is only damning when the line is too short to be describing a
 * job at all («ده السي في» is ten characters).
 *
 * The other rule is the request itself: a first-person want, or an imperative
 * aimed at us. No responsibility on any CV has ever begun "I want" — that form
 * only appears when someone is talking to the person building it.
 */
const ASKS_US =
  /(^|\s)(عايز|عاوز|عازي|نفسي|ياريت|يا ريت|لو سمحت|من فضلك|رجاء|برجاء|ممكن تعمل|ممكن تحط|زودل|زوّدل|ضيفل|ضيّفل|شيلل|غيرل|غيّرل|عدلل|عدّلل|اعملل|حطل|راجعل)/;

const MENTIONS_THE_DOCUMENT =
  /(^|\s)(cv|c\.?v\.?|السي\s*في|السيره|السيرة|سيرتي|سيره ذاتيه|سيرة ذاتية)(\s|$)/i;

export function isInstructionToUs(line: string): boolean {
  const s = line.trim();
  if (ASKS_US.test(s)) return true;
  // A line about the document that is too short to be a job description.
  return s.length <= 30 && MENTIONS_THE_DOCUMENT.test(s);
}

/** `Experience` (month/year strings) → the mapper's date shape. */
function toDate(month?: string, year?: string): string | null {
  const m = (month || '').trim();
  const y = (year || '').trim();
  if (!m && !y) return null;
  return [m, y].filter(Boolean).join(' ');
}

export interface BuildProfileInput {
  ownerId: string;
  data: CvDataInput;
  /** Structured experience from the task, when a moderator entered it. */
  experienceList?: Experience[];
  /** Falls back into contact.phone when the data carries none. */
  fallbackPhone?: string;
}

export function buildProfileFromHarvest(input: BuildProfileInput): Profile {
  const d = input.data;

  const experiences = (input.experienceList || [])
    .filter((e) => e && (e.jobTitle || e.companyName))
    .map((e) => ({
      jobTitle: e.jobTitle || null,
      company: e.companyName || null,
      location: null,
      startDate: toDate(e.startMonth, e.startYear),
      endDate: e.isCurrent ? 'Present' : toDate(e.endMonth, e.endYear),
      responsibilities: e.notes ? [e.notes] : [],
    }));

  /**
   * FREE-TEXT EXPERIENCE MUST REACH THE PAGE.
   *
   * Most tasks have no `clientExperienceList` — they have a paragraph the
   * client typed or that was pulled out of their old CV. An earlier version
   * passed that text as `unmappedSections`, copying the site's bridge. It is a
   * NO-OP: `mapPdfToProfile` never reads that key and `Profile` has no such
   * field, so the text was silently dropped. Measured on a real task: 491
   * characters of genuine experience vanished, the CV rendered with an empty
   * experience section, and the ATS scorer said «سيرتك شبه فارغة» — 23/100.
   * The site's own bridge has the same hole.
   *
   * So the paragraph becomes ONE experience entry:
   *   - jobTitle from the task, because we actually know it
   *   - company, location and dates NULL — we do not know them, and guessing
   *     "title, company, from-to" out of prose produces confident nonsense
   *   - the lines as responsibilities, which is where prose renders correctly
   *
   * It is honest (nothing invented), it renders under the right heading, and
   * phase 3's editor is where a human splits it into real rows.
   */
  const freeLines = (text?: string): string[] =>
    (text || '')
      .split(/\r?\n|(?<=[.؟!])\s{2,}/)
      .map((s) => s.trim())
      .filter((s) => s.length > 1)
      .filter((s) => !isInstructionToUs(s))
      .slice(0, 30);

  /**
   * Recover SEPARATE roles from the extractor's "Title | Company | Dates"
   * header lines, with their "- " bullets attached to the role above them.
   *
   * Without this, seven jobs collapse into one entry whose responsibilities are
   * a list of employer names — which is how the first real CV came out. Returns
   * [] when the text has no headers, so genuinely shapeless prose still takes
   * the honest single-entry path below rather than being forced into a table.
   */
  const parseRoles = (text?: string): typeof experiences => {
    const lines = freeLines(text);
    const roles: typeof experiences = [];
    for (const line of lines) {
      const bullet = line.match(/^[-•*‣·]\s*(.+)$/);
      if (bullet) {
        // A bullet before any header has no role to belong to; the caller's
        // fallback will pick the text up as prose.
        if (roles.length) roles[roles.length - 1].responsibilities.push(bullet[1].trim());
        continue;
      }
      const parts = line.split('|').map((s) => s.trim()).filter(Boolean);
      // One field means no header structure at all — not a role, just a line.
      if (parts.length < 2) continue;
      /**
       * '—' is the writer's POSITIONAL placeholder for a field the CV did not
       * state, and it must not survive into the profile.
       *
       * It exists so "Title | — | Dates" cannot be misread as "Title |
       * Company"; keeping the slot is what makes the header unambiguous. But it
       * was rendering literally, so a client's CV printed a bare dash where
       * every date after the first job should be — which reads exactly like the
       * software failed, because it did.
       */
      const [jobTitle, company, dates] = parts.map((p) => (p === '—' || p === '-' ? '' : p));
      // Dates stay as written. Parsing "Nov 2018 - Present" into start/end here
      // would guess at formats the renderer already handles as free text, and a
      // wrong date on a CV is worse than an unparsed one.
      roles.push({
        jobTitle: jobTitle || null,
        company: company || null,
        location: null,
        startDate: dates || null,
        endDate: null,
        responsibilities: [],
      });
    }
    // A header with nothing under it and no company is not worth a row.
    return roles.filter((r) => r.jobTitle || r.company);
  };

  if (!experiences.length) experiences.push(...parseRoles(d.clientExperience));

  if (!experiences.length) {
    const bullets = [...freeLines(d.clientExperience), ...freeLines(d.achievements)];
    if (bullets.length) {
      experiences.push({
        jobTitle: d.clientJobTitle || null,
        company: null,
        location: null,
        startDate: null,
        endDate: null,
        responsibilities: bullets,
      });
    }
  } else if (d.achievements?.trim()) {
    // Structured roles already exist — achievements ride on the most recent one
    // rather than becoming a phantom job with no dates.
    experiences[0].responsibilities = [
      ...experiences[0].responsibilities,
      ...freeLines(d.achievements),
    ];
  }

  const education = d.clientEducation?.trim()
    ? [{
        degree: d.clientEducation.trim(),
        institution: null,
        field: null,
        startDate: null,
        endDate: null,
        gpa: null,
        description: null,
      }]
    : [];

  const languages = d.englishLevel?.trim()
    ? [{ name: 'English', proficiency: d.englishLevel.trim() }]
    : [];

  const partial = mapPdfToProfile({
    fullName: d.clientName || null,
    jobTitle: d.clientJobTitle || null,
    // NEVER fabricated. A summary invented here would be the one part of the CV
    // no human ever said, printed in the most prominent block on the page. The
    // AI writer (phase 3) composes it from the collected facts, with the
    // moderator approving.
    summary: null,
    contactInfo: {
      email: d.clientEmail || null,
      phone: d.clientPhone || input.fallbackPhone || null,
      location: d.clientCountry || null,
      linkedin: d.clientLinkedIn || null,
      // Not collected by any of our channels — null, never a guess.
      website: null,
      github: null,
    },
    experiences,
    education,
    skills: splitList(d.clientSkills, 40),
    projects: [],
    certifications: [],
    languages,
    // Collected by nothing upstream. Left empty for the editor rather than
    // inferred, so a blank section is an honest blank.
    awards: [],
    courses: [],
    volunteer: [],
    publications: [],
    references: [],
    interests: [],
    personalInfo: {
      nationality: null,
      dateOfBirth: null,
      dateOfBirthCalendar: 'unknown',
      maritalStatus: null,
      residence: d.clientCountry || null,
      visaStatus: null,
    },
    // 1.0 — these values were APPROVED by a moderator in the harvest dialog,
    // not guessed by an extractor. Confidence describes how the profile was
    // obtained, and a human tick is the strongest provenance we have.
    confidence: 1,
    // Required by the input type, and a DEAD FIELD in practice: the mapper
    // never reads it and Profile has no home for it. Empty, because the free
    // text it used to carry now becomes a real experience entry above — see the
    // long note there. Do not "restore" content here thinking it will render.
    unmappedSections: [],
  } as Parameters<typeof mapPdfToProfile>[0]);

  /**
   * No bilingual "mirroring", deliberately.
   *
   * mapPdfToProfile writes each value to ONE side by detected script
   * ({ ar: 'محمد', en: '' }), which looks like it would render an English CV
   * blank for an Arabic-speaking client — the most common case we have. It does
   * not: the render layer resolves bilingual text as `en || ar` and vice versa,
   * so the populated side is used whichever language the document is in.
   * Copying one side onto the other would add no content and would destroy the
   * signal about which script a value is natively in.
   */
  return {
    ...emptyProfile(input.ownerId),
    ...partial,
    id: `profile-${input.ownerId}`,
    userId: input.ownerId,
  } as Profile;
}
