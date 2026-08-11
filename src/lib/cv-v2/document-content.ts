/**
 * Document content resolution — the single place that answers
 * "what content does THIS CV show?".
 *
 * Background (the "one CV, one document" fix, 2026-07-20): content used to live
 * in ONE global profile doc per user (`users/{uid}/cv-v2/profile`) that every
 * Document pointed at through a `profileId` that was never actually resolved.
 * Two different CVs therefore rendered byte-identical content, and editing any
 * CV rewrote all of them.
 *
 * A Document now owns its content (`document.profile`). Because that field is
 * OPTIONAL, every document written before the fix still resolves through the
 * global master profile — so legacy CVs render exactly what they rendered
 * before, and get their own copy stamped in on their first save
 * (copy-on-write migration).
 *
 * Precedence, everywhere (editor, render-pdf, DOCX, public view, bulk export):
 *     document.profile  →  the global master profile  →  emptyProfile
 *
 * This module is deliberately PURE (no 'use client', no Firebase imports) so
 * both the browser editor and the server render/export routes share one
 * implementation and can't drift apart.
 */

import type { Profile, Document } from './schema';
import { emptyProfile } from './fixtures/empty-profile';

/**
 * Backfill possibly-missing array collections on a Profile read from Firestore /
 * localStorage / version snapshots written by an older schema — the section
 * editors, counts, and DOCX export crash on `.map`/`.length` otherwise. Pure
 * defaulting; no behavior change for well-formed profiles.
 *
 * Lives here (not in the 'use client' editor store) so server routes can use it
 * too; the store re-exports it for its existing callers.
 */
export function normalizeProfileArrays(p: Profile): Profile {
  const arr = <T,>(v: T[] | undefined): T[] => (Array.isArray(v) ? v : []);
  return {
    ...p,
    experiences: arr(p.experiences), education: arr(p.education), skills: arr(p.skills),
    languages: arr(p.languages), certifications: arr(p.certifications), projects: arr(p.projects),
    awards: arr(p.awards), volunteer: arr(p.volunteer), references: arr(p.references),
    strengths: arr(p.strengths), interests: arr(p.interests), publications: arr(p.publications),
    courses: arr(p.courses), socialLinks: arr(p.socialLinks),
  };
}

/**
 * Resolve the content a document should render.
 *
 * @param document      the CV/portfolio document (may predate the `profile` field)
 * @param masterProfile the user's global master profile, or null when absent
 * @param uid           owner uid — only used to stamp the emptyProfile fallback
 *
 * Never returns null: a document with neither its own profile nor a master
 * profile renders an empty (but structurally valid) profile rather than
 * crashing the renderers.
 */
export function resolveDocumentProfile(
  document: Pick<Document, 'profile'> | null | undefined,
  masterProfile: Profile | null | undefined,
  uid: string,
): Profile {
  const own = document?.profile;
  if (own) return normalizeProfileArrays(own);
  if (masterProfile) return normalizeProfileArrays(masterProfile);
  return emptyProfile(uid);
}

/** True when the document carries its own content (i.e. already migrated). */
export function hasOwnProfile(document: Pick<Document, 'profile'> | null | undefined): boolean {
  return Boolean(document?.profile);
}

/**
 * Stamp the working content INTO a document, ready to save. This is the
 * copy-on-write migration step: a legacy document (no `profile`) gets its
 * resolved content embedded on its first save and is self-contained from then
 * on. Pure — returns a new object, never mutates.
 */
export function embedProfile(document: Document, profile: Profile): Document {
  return { ...document, profile };
}

/**
 * Drop the embedded content from a document. Used where the design recipe is
 * stored ALONGSIDE a separate content copy (version snapshots) — keeping both
 * would double the stored bytes and let the two halves of one snapshot drift.
 */
export function stripProfile(document: Document): Document {
  const { profile: _profile, ...rest } = document;
  void _profile;
  return rest as Document;
}

/**
 * Does this profile hold anything a user would recognize as "my CV"?
 *
 * Used by the editor to decide whether a no-?id session has earned a real
 * Firestore document yet. Browsing templates mutates only the DESIGN, which
 * used to count as "dirty" and minted a junk CV per preset viewed. Design
 * changes alone must never create a document — typed content (or an explicit
 * download/save/share) must.
 */
export function profileHasMeaningfulContent(profile: Profile | null | undefined): boolean {
  if (!profile) return false;
  const filled = (t: { ar?: string; en?: string } | undefined): boolean =>
    Boolean(t && ((t.ar ?? '').trim() || (t.en ?? '').trim()));
  if (filled(profile.fullName) || filled(profile.jobTitle) || filled(profile.summary)) return true;
  const c = profile.contact;
  if (c && ((c.email ?? '').trim() || (c.phone ?? '').trim() || (c.linkedin ?? '').trim()
    || (c.website ?? '').trim() || (c.github ?? '').trim() || (c.portfolio ?? '').trim()
    || filled(c.location))) return true;
  if ((profile.photoUrl ?? '').trim()) return true;
  // Any populated collection counts — a user who added one skill has content.
  const collections = [
    profile.experiences, profile.education, profile.skills, profile.languages,
    profile.certifications, profile.projects, profile.awards, profile.volunteer,
    profile.references, profile.strengths, profile.interests, profile.publications,
    profile.courses, profile.socialLinks,
  ];
  return collections.some((c2) => Array.isArray(c2) && c2.length > 0);
}

/**
 * Title for a brand-new CV.
 *
 * New CVs used to be titled after the PRESET ("Classic Professional — 12/07"),
 * so three CVs started from the same template were indistinguishable in My CVs.
 * Prefer the user's name; fall back to a neutral label.
 */
export function makeNewCvTitle(
  profile: Profile | null | undefined,
  lang: 'ar' | 'en',
  now: Date = new Date(),
): string {
  const isAr = lang === 'ar';
  const date = now.toLocaleDateString(isAr ? 'ar-EG' : 'en-GB');
  const name = isAr
    ? (profile?.fullName?.ar?.trim() || profile?.fullName?.en?.trim() || '')
    : (profile?.fullName?.en?.trim() || profile?.fullName?.ar?.trim() || '');
  if (name) return isAr ? `سيرة ${name} — ${date}` : `${name}'s CV — ${date}`;
  return isAr ? `سيرة جديدة — ${date}` : `New CV — ${date}`;
}

// ── Firestore 1MB document-size guard ───────────────────────────────────────
// A CV profile is a few KB — photos are stored as URLs (Profile.photoUrl is a
// string, uploaded to Firebase Storage), not as base64 blobs — so embedding the
// content in the document is comfortably safe. These constants exist so an
// unexpected outlier (e.g. a data: URI pasted into photoUrl) is LOGGED loudly
// before it can push a save past Firestore's hard 1MiB limit and start silently
// failing every subsequent save.

/** Firestore's hard per-document limit. */
export const FIRESTORE_DOC_LIMIT_BYTES = 1_048_576;
/** Warn well before the hard limit so there's room for design + blocks. */
export const PROFILE_SIZE_WARN_BYTES = 400_000;

/** Approximate serialized byte size of a profile (UTF-8, JSON). */
export function profileByteSize(profile: Profile): number {
  try {
    const json = JSON.stringify(profile);
    return typeof TextEncoder !== 'undefined'
      ? new TextEncoder().encode(json).length
      : json.length;
  } catch {
    return 0;
  }
}

/**
 * Defensive check before embedding a profile into a document. Returns the size
 * and whether it crossed the warn threshold — callers log, they never block the
 * save (losing the user's edit is worse than a large document).
 */
export function checkProfileSize(profile: Profile): { bytes: number; oversized: boolean } {
  const bytes = profileByteSize(profile);
  return { bytes, oversized: bytes > PROFILE_SIZE_WARN_BYTES };
}
