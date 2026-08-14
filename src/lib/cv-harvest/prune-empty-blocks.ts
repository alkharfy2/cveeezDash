/**
 * Hide the blocks whose section has no data.
 *
 * ── The bug this fixes ────────────────────────────────────────────────────
 *
 * A preset is a COMPLETE document: it ships every block it might ever need,
 * because on cveeez.net a user fills sections in as they go and a visible empty
 * "Certifications" heading is a useful prompt to add some. In the dashboard
 * nobody is filling anything in — the profile is assembled once from a WhatsApp
 * conversation and printed — so a section with no data is just a heading over
 * white space.
 *
 * On a real client's CV that meant `languages, certifications, projects, awards,
 * volunteer, interests` all rendered as empty headings, pushing the document
 * onto a SECOND PAGE that was ~80% blank. The client compared it against the
 * approved one-page CV and, correctly, called it broken.
 *
 * Blocks are hidden (`visible: false`), never deleted: the editor still lists
 * them, so a moderator who adds a certification by hand gets the section back
 * without having to rebuild the document.
 */

import type { Document as CvDoc, Profile } from '@/lib/cv-v2/schema';

/**
 * Block type → does the profile actually carry anything for it?
 *
 * Only DATA-BOUND sections appear here. `header`, `summary`, layout blocks
 * (`spacer`, `divider`, `custom-text`) and `qr-code` are deliberately absent —
 * they either always have content or carry their own, and hiding them would
 * silently break a template's design.
 */
const HAS_DATA: Record<string, (p: Profile) => boolean> = {
  experience: (p) => (p.experiences?.length ?? 0) > 0,
  education: (p) => (p.education?.length ?? 0) > 0,
  skills: (p) => (p.skills?.length ?? 0) > 0,
  languages: (p) => (p.languages?.length ?? 0) > 0,
  certifications: (p) => (p.certifications?.length ?? 0) > 0,
  projects: (p) => (p.projects?.length ?? 0) > 0,
  awards: (p) => (p.awards?.length ?? 0) > 0,
  volunteer: (p) => (p.volunteer?.length ?? 0) > 0,
  interests: (p) => (p.interests?.length ?? 0) > 0,
  references: (p) => (p.references?.length ?? 0) > 0,
  strengths: (p) => (p.strengths?.length ?? 0) > 0,
  publications: (p) => (p.publications?.length ?? 0) > 0,
  courses: (p) => (p.courses?.length ?? 0) > 0,
  'social-links': (p) => (p.socialLinks?.length ?? 0) > 0,
  // GCC block draws nationality / DOB / visa status, not an array.
  'gcc-info': (p) => Boolean(
    p.gcc?.nationality?.ar || p.gcc?.nationality?.en || p.gcc?.gregorianDateOfBirth
    || p.gcc?.hijriDateOfBirth || p.gcc?.visaStatus,
  ),
  'portfolio-link': (p) => Boolean(p.contact?.portfolio || p.contact?.website),
};

export interface PruneResult {
  document: CvDoc;
  /** Block types that were hidden, so the caller can report them. */
  hidden: string[];
}

export function pruneEmptyBlocks(document: CvDoc, profile: Profile): PruneResult {
  const hidden: string[] = [];

  const blocks = (document.blocks || []).map((b) => {
    const test = HAS_DATA[b.type];
    // Not data-bound, or already hidden by the moderator — leave it exactly as
    // it is. Re-showing a block someone deliberately turned off would be worse
    // than a blank section.
    if (!test || b.visible === false) return b;
    if (test(profile)) return b;
    hidden.push(b.type);
    return { ...b, visible: false };
  });

  return { document: { ...document, blocks }, hidden };
}
