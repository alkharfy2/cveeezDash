/**
 * The AI writer's output → a bilingual cv-v2 `Profile`.
 *
 * ── Why this exists instead of reusing mapPdfToProfile ────────────────────
 *
 * `mapPdfToProfile` takes SINGLE-SCRIPT text and decides which side of a
 * bilingual field it belongs on by detecting whether it looks Arabic or Latin.
 * That is exactly right for an imported PDF, where each value exists once. It
 * is the wrong tool here, and it is the direct cause of the live bug in the
 * owner's delivered PDF: an Arabic-only value lands as `{ar: '…', en: ''}`, the
 * render layer resolves bilingual text as `en || ar`, so the Arabic is used
 * verbatim inside an ENGLISH document — and then printed in Poppins, which has
 * no Arabic glyphs, giving rows of ▯▯▯ on a host with no fallback fonts.
 *
 * The writer already returns both languages for every field. Filing them
 * directly means an English CV has English on the `en` side for everything,
 * and the failure mode disappears at its source rather than being papered over
 * by a font fallback.
 *
 * SKILLS ARE MERGED, not replaced. The writer is told "do NOT suggest existing
 * skills again", so its `skills` array holds only NEW suggestions — on the
 * measured run that was a single entry. The nine skills the structuring pass
 * had already extracted live in the structured result, and dropping them
 * silently is how a CV loses its whole Skills section.
 */

import { emptyProfile } from '@/lib/cv-v2/fixtures/empty-profile';
import { ProfileSchema, type BilingualText, type Profile } from '@/lib/cv-v2/schema';
import type { WriteOutput } from '@/ai/flows/cv-write-content';

let seq = 0;
/** Deterministic within a request; ids only need to be unique in the document. */
const genId = (p: string) => `${p}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

function bi(en?: string | null, ar?: string | null): BilingualText {
  return { en: (en || '').trim(), ar: (ar || '').trim() };
}

/**
 * Mirror a value onto an empty side.
 *
 * A blank side is not neutral: the renderer falls back `en || ar`, so an empty
 * `en` in an English CV silently prints the Arabic. Copying across is the
 * lesser evil — the reader sees the language they can read, in a font that can
 * draw it.
 */
function filled(v: BilingualText): BilingualText {
  return { en: v.en || v.ar, ar: v.ar || v.en };
}

/**
 * Normalise "still working here" markers to the document's language.
 *
 * The structuring prompt is told to match the entry's language, and on the
 * measured run it returned «الان» as the end date of a role inside an ENGLISH
 * CV. Prompts are asked; this is enforced — same principle as the fabrication
 * checker.
 */
const PRESENT_AR = /^\s*(الان|الآن|حتى\s*الان|حتى\s*الآن|حاليا|حالياً|present|current)\s*$/i;

export function normalizeEndDate(raw: string | null | undefined, language: 'en' | 'ar' | 'bilingual'): {
  endDate: string;
  isCurrent: boolean;
} {
  const v = (raw || '').trim();
  if (!v) return { endDate: '', isCurrent: false };
  if (PRESENT_AR.test(v)) {
    return { endDate: language === 'ar' ? 'حتى الآن' : 'Present', isCurrent: true };
  }
  return { endDate: v, isCurrent: false };
}


/** Does this string contain Arabic script? */
function hasArabic(s: string): boolean {
  return /[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/.test(s);
}

/**
 * A few place names the funnel stores in Arabic, mapped to what a reader of an
 * English CV expects. Deliberately tiny and explicit: a general translator here
 * would be another AI call on the delivery path, and a wrong guess about a place
 * name is worse than leaving it out.
 */
const AR_PLACE_EN: Record<string, string> = {
  'مصر': 'Egypt', 'القاهرة': 'Cairo', 'الجيزة': 'Giza',
  'الاسكندرية': 'Alexandria', 'الإسكندرية': 'Alexandria',
  'السعودية': 'Saudi Arabia', 'الرياض': 'Riyadh', 'جدة': 'Jeddah',
  'الامارات': 'UAE', 'الإمارات': 'UAE', 'دبي': 'Dubai',
  'ابوظبي': 'Abu Dhabi', 'أبوظبي': 'Abu Dhabi',
  'الكويت': 'Kuwait', 'قطر': 'Qatar', 'الدوحة': 'Doha',
  'الاردن': 'Jordan', 'الأردن': 'Jordan', 'عمان': 'Amman',
};

/**
 * Bilingual value for a place, given ONE source string.
 *
 * Mirroring blindly is what put «مصر» on the `.en` side of a real client's
 * ENGLISH CV. If the source is Arabic we look it up; an unknown Arabic place
 * leaves `.en` EMPTY rather than printing Arabic in a Latin font — a missing
 * city is a small loss, a row of ▯▯▯ is a broken document.
 */
function place(raw: string | null | undefined): BilingualText {
  const v = (raw || '').trim();
  if (!v) return bi();
  if (!hasArabic(v)) return { en: v, ar: v };
  return { en: AR_PLACE_EN[v] || '', ar: v };
}

/** Fragments a comma-split of a client's own dump produces that are not skills. */
const NOT_A_SKILL = /^(internships?|training|courses?|references?|available on request|تدريب|دورات)$/i;

/**
 * Is this a skill, or a sentence that fell out of a comma split?
 *
 * A skill is a NAME. A real client's CV printed 'Ability to stand on weaknesses
 * Points and rectify if any' and 'Internships' in its Skills grid, which is what
 * makes a document look machine-made. The word cap is generous on purpose —
 * 'Wide Knowledge of Retail Banking Industry (Assets - Liabilities)' is real.
 */
function looksLikeSkill(raw: string): boolean {
  const s = raw.trim();
  if (s.length < 2 || s.length > 70) return false;
  if (NOT_A_SKILL.test(s)) return false;
  if (s.split(/\s+/).length > 9) return false;
  // A sentence, not a label: punctuation with more words after it.
  if (/[.!?؟]\s*\S/.test(s)) return false;
  return true;
}

export interface AssembleInput {
  ownerId: string;
  language: 'en' | 'ar' | 'bilingual';
  /** The client's name and target title, as the structuring pass read them. */
  fullName: string;
  jobTitle: string;
  written: WriteOutput;
  /** The structuring pass's output — dates, education, and the real skill list. */
  structured: {
    roles: Array<{ id: string; startDate: string | null; endDate: string | null }>;
    skills: string[];
    education: Array<{ degree?: string | null; institution?: string | null; endDate?: string | null }>;
    languages?: Array<{ name: string; proficiency?: string | null }>;
    /**
     * Certifications and courses were being dropped on the floor here. A real
     * client's «I.C.D.L», «Judicial science Diploma from Tanta university» and
     * «Amaze Your Customer Workshop» never reached the profile, so they were
     * swept into Skills instead and the whole Certifications section rendered
     * empty on a CV the client had already paid for.
     */
    certifications?: Array<{ name?: string | null; issuer?: string | null; date?: string | null }>;
    courses?: Array<{ name?: string | null; provider?: string | null; date?: string | null }>;
  };
  /**
   * The client's English level as the TASK recorded it.
   *
   * Carried separately because the structuring pass only reports languages it
   * finds stated as a list, and a WhatsApp answer to «مستوى الإنجليزي؟» is not a
   * list — so without this the Languages section silently disappears even
   * though the answer is sitting on the task.
   */
  englishLevel?: string | null;
  contact?: {
    email?: string | null;
    phone?: string | null;
    location?: string | null;
    linkedin?: string | null;
  };
  /** Roles the moderator unticked in the review dialog. */
  excludeRoleIds?: string[];
  /** Bullet paths the moderator rejected, e.g. "roles[0].bullets[1]". */
  excludeBulletPaths?: string[];
}

export function assembleProfileFromWritten(input: AssembleInput): Profile {
  const { written, structured, language } = input;
  const excluded = new Set(input.excludeRoleIds || []);
  const rejectedBullets = new Set(input.excludeBulletPaths || []);

  // Dates live on the STRUCTURED result, not the written one — the writer is
  // never asked to echo them, precisely so it cannot alter a date.
  const dateById = new Map(structured.roles.map((r) => [r.id, r]));

  const experiences = written.roles
    .filter((r) => !excluded.has(r.id))
    .map((r, i) => {
      const src = dateById.get(r.id);
      const { endDate, isCurrent } = normalizeEndDate(src?.endDate, language);
      return {
        id: genId('exp'),
        jobTitle: filled(bi(r.jobTitle?.en, r.jobTitle?.ar)),
        // NOT mirrored. An unknown employer must stay blank in both languages —
        // filled() would copy an empty string onto an empty string anyway, but
        // being explicit here documents that a missing company is a real,
        // intended state and never something to fill in.
        company: bi(r.company?.en, r.company?.ar),
        location: bi(),
        startDate: (src?.startDate || '').trim(),
        endDate,
        isCurrent,
        responsibilities: (r.bullets || [])
          .filter((_, j) => !rejectedBullets.has(`roles[${i}].bullets[${j}]`))
          .map((b) => filled(bi(b.en, b.ar))),
      };
    });

  const education = (structured.education || [])
    .filter((e) => (e.degree || e.institution))
    .map((e) => ({
      id: genId('edu'),
      degree: filled(bi(e.degree, e.degree)),
      institution: filled(bi(e.institution, e.institution)),
      fieldOfStudy: bi(),
      startDate: '',
      endDate: (e.endDate || '').trim(),
      gpa: '',
      description: bi(),
    }));

  const certifications = (structured.certifications || [])
    .filter((c) => (c.name || '').trim())
    .map((c) => ({
      id: genId('cert'),
      name: filled(bi(c.name, c.name)),
      issuer: filled(bi(c.issuer, c.issuer)),
      date: (c.date || '').trim(),
      url: '',
    }));

  const courses = (structured.courses || [])
    .filter((c) => (c.name || '').trim())
    .map((c) => ({
      id: genId('course'),
      name: filled(bi(c.name, c.name)),
      provider: filled(bi(c.provider, c.provider)),
      date: (c.date || '').trim(),
      url: '',
    }));

  /**
   * WRITTEN skills first, and a hard cap.
   *
   * The writer returns 5-12 entries it can point to evidence for; the
   * structured pass returns whatever the source listed, duties included. Taking
   * the raw list first meant the curated entries queued behind it and the CV
   * came out with 23 skills — past the 20 an ATS scorer wants, and padded with
   * things like "Preparing bid documents", which is a duty, not a skill.
   *
   * So the evidenced ones lead, the raw list fills any gap, and the whole thing
   * stops at 20. A skills grid is read at a glance; a longer one is not a
   * fuller picture, it is a worse one.
   */
  const MAX_SKILLS = 20;
  const seen = new Set<string>();
  const skills: Profile['skills'] = [];
  const pushSkill = (en: string, ar: string) => {
    if (skills.length >= MAX_SKILLS) return;
    const key = (en || ar).trim().toLowerCase();
    if (!key || seen.has(key)) return;
    if (!looksLikeSkill(en || ar)) return;
    seen.add(key);
    skills.push({ id: genId('skill'), name: filled(bi(en, ar)), level: 'none' as const });
  };
  for (const s of written.skills || []) pushSkill(s.en, s.ar);
  for (const s of structured.skills || []) pushSkill(s, s);

  const languages = (structured.languages || [])
    .filter((l) => l.name?.trim())
    .map((l) => ({
      id: genId('lang'),
      name: filled(bi(l.name, l.name)),
      proficiency: filled(bi(l.proficiency, l.proficiency)),
    }));

  // English from the task, when the structuring pass did not already report it.
  const hasEnglish = languages.some((l) => /english|الانجليز|الإنجليز/i.test(l.name.en || l.name.ar));
  const lvl = (input.englishLevel || '').trim();
  if (!hasEnglish && lvl) {
    languages.push({
      id: genId('lang'),
      name: { en: 'English', ar: 'الإنجليزية' },
      proficiency: { en: hasArabic(lvl) ? '' : lvl, ar: lvl },
    });
  }

  const base = emptyProfile(input.ownerId);
  // Parsed through the REAL schema rather than cast. A cast let an `isCurrent`
  // and a `grade` that this schema has never had slip into the education rows,
  // and a Profile the renderer silently mis-draws is exactly the class of bug
  // this whole project keeps paying for.
  return ProfileSchema.parse({
    ...base,
    id: `profile-${input.ownerId}`,
    userId: input.ownerId,
    // Name and title are mirrored onto both sides: a person's name is the same
    // string in an English CV and an Arabic one, and leaving the other side
    // blank would make the header vanish when the language is switched.
    fullName: filled(bi(input.fullName, input.fullName)),
    jobTitle: filled(bi(input.jobTitle, input.jobTitle)),
    summary: filled(bi(written.summary?.en, written.summary?.ar)),
    experiences,
    education,
    skills,
    certifications,
    courses,
    languages,
    contact: {
      ...base.contact,
      email: (input.contact?.email || '').trim(),
      phone: (input.contact?.phone || '').trim(),
      location: place(input.contact?.location),
      linkedin: (input.contact?.linkedin || '').trim(),
    },
  });
}
