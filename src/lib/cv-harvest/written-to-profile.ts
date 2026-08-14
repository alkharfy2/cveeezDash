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
  };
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

  // Structured skills first (they came from the client's own words), then the
  // writer's new suggestions, deduped case-insensitively on the English side.
  const seen = new Set<string>();
  const skills: Profile['skills'] = [];
  const pushSkill = (en: string, ar: string) => {
    const key = (en || ar).trim().toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    skills.push({ id: genId('skill'), name: filled(bi(en, ar)), level: 'none' as const });
  };
  for (const s of structured.skills || []) pushSkill(s, s);
  for (const s of written.skills || []) pushSkill(s.en, s.ar);

  const languages = (structured.languages || [])
    .filter((l) => l.name?.trim())
    .map((l) => ({
      id: genId('lang'),
      name: filled(bi(l.name, l.name)),
      proficiency: filled(bi(l.proficiency, l.proficiency)),
    }));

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
    languages,
    contact: {
      ...base.contact,
      email: (input.contact?.email || '').trim(),
      phone: (input.contact?.phone || '').trim(),
      location: filled(bi(input.contact?.location, input.contact?.location)),
      linkedin: (input.contact?.linkedin || '').trim(),
    },
  });
}
