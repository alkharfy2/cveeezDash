/**
 * Auto-arrange — reorder a document's blocks into a recruiter-sensible sequence
 * that ADAPTS to the CV's actual data.
 *
 * The editor's "رتّب الأقسام حسب خبراتك / Auto-arrange" button calls this. Two
 * ideas drive the ordering:
 *
 *   1. Canonical importance — the order recruiters expect (header → summary →
 *      experience → education → skills → …).
 *   2. Data-adaptiveness —
 *        • Sections the user hasn't filled sink BELOW the filled ones, so the CV
 *          always leads with substance (an empty "Awards" never sits above a
 *          rich "Experience").
 *        • Among the three "lead" content sections (experience / education /
 *          projects) the RICHEST one is promoted to lead — so a fresh grad with
 *          strong education + projects but no jobs surfaces those first, while an
 *          experienced hire still leads with experience.
 *
 * Pure + deterministic (no Date/random) so it's unit-testable and safe to run
 * inside the zustand action. The header is always pinned first. Manual/layout
 * blocks (divider, spacer, qr-code, custom-text) are ANCHORED — they keep their
 * exact current slot so an auto-arrange never rips a user-placed separator out
 * from between two sections or drops a custom "Objective" paragraph to the
 * bottom. Only the data-backed sections shuffle around them.
 */

import type { Block, BlockType, Profile } from '../schema';

/**
 * Blocks whose POSITION the user chose deliberately and which carry no
 * section data to rank on. Auto-arrange keeps each of these in its current
 * slot and only reorders the data-backed sections in the gaps between them.
 */
const ANCHOR_TYPES = new Set<BlockType>(['divider', 'spacer', 'qr-code', 'custom-text']);

/** Canonical base rank per block type — lower renders higher up. */
const BASE_RANK: Record<BlockType, number> = {
  header: -1, // always first (pinned)
  'gcc-info': 12, // GCC personal info sits high for Saudi/Gulf CVs
  summary: 10,
  experience: 20,
  strengths: 24,
  education: 30,
  projects: 40,
  skills: 50,
  publications: 55,
  certifications: 60,
  courses: 65,
  languages: 70,
  awards: 75,
  volunteer: 80,
  'portfolio-link': 82,
  'social-links': 85,
  'qr-code': 88,
  interests: 90,
  references: 95,
  'custom-text': 100,
  divider: 110,
  spacer: 111,
};

/** Non-empty bilingual text? */
function hasBilingual(t: { ar?: string; en?: string } | undefined): boolean {
  return Boolean(t && ((t.ar && t.ar.trim()) || (t.en && t.en.trim())));
}

/**
 * How much data a block carries (0 = empty). Array sections use item count;
 * single fields use presence. Block-backed types (custom-text/qr) read the
 * block itself. Layout blocks (divider/spacer) and qr-code are always treated
 * as present so an auto-arrange never silently drops something the user added.
 */
export function blockDataAmount(block: Block, profile: Profile): number {
  switch (block.type) {
    case 'header':
      return 1; // pinned first regardless
    case 'summary':
      return hasBilingual(profile.summary) ? 1 : 0;
    case 'experience':
      return profile.experiences?.length ?? 0;
    case 'education':
      return profile.education?.length ?? 0;
    case 'skills':
      return profile.skills?.length ?? 0;
    case 'languages':
      return profile.languages?.length ?? 0;
    case 'certifications':
      return profile.certifications?.length ?? 0;
    case 'projects':
      return profile.projects?.length ?? 0;
    case 'awards':
      return profile.awards?.length ?? 0;
    case 'volunteer':
      return profile.volunteer?.length ?? 0;
    case 'references':
      return profile.references?.length ?? 0;
    case 'strengths':
      return profile.strengths?.length ?? 0;
    case 'interests':
      return profile.interests?.length ?? 0;
    case 'publications':
      return profile.publications?.length ?? 0;
    case 'courses':
      return profile.courses?.length ?? 0;
    case 'social-links':
      return profile.socialLinks?.length ?? 0;
    case 'gcc-info': {
      const g = profile.gcc;
      if (!g) return 0;
      let n = 0;
      if (hasBilingual(g.nationality)) n++;
      if (g.visaStatus && g.visaStatus !== 'none') n++;
      if (g.maritalStatus && g.maritalStatus !== 'none') n++;
      if (g.saudizationCategory && g.saudizationCategory !== 'none') n++;
      if (g.gregorianDateOfBirth || g.hijriDateOfBirth) n++;
      return n;
    }
    case 'portfolio-link':
      return profile.contact?.portfolio || profile.contact?.website || profile.contact?.github ? 1 : 0;
    case 'custom-text':
      return hasBilingual(block.customContent) ? 1 : 0;
    case 'qr-code':
      return 1; // deliberately added by the user — keep it
    case 'divider':
    case 'spacer':
      return 1; // layout blocks — never sink
    default:
      return 1;
  }
}

/**
 * Compute the arranged order of block ids. Returns EVERY input block id exactly
 * once (visible + hidden — hidden blocks keep their data and just re-sort). The
 * caller re-indexes `order` from this list.
 */
export function computeArrangedOrder(blocks: Block[], profile: Profile): string[] {
  const sorted = [...blocks].sort((a, b) => a.order - b.order);
  // Only the data-backed sections get reordered; anchors keep their slots.
  const movable = sorted.filter((b) => !ANCHOR_TYPES.has(b.type));

  // Data-adaptive promotion of the three lead content sections: sort them by
  // richness (desc) and hand out incremental ranks so the strongest leads.
  // Empty ones still sink via the +EMPTY_PENALTY below (their base < penalty).
  const LEAD: BlockType[] = ['experience', 'education', 'projects'];
  const leadAmount = new Map<BlockType, number>();
  for (const t of LEAD) {
    const b = movable.find((x) => x.type === t);
    leadAmount.set(t, b ? blockDataAmount(b, profile) : 0);
  }
  const leadRank = new Map<BlockType, number>();
  [...LEAD]
    .sort((a, z) => (leadAmount.get(z) ?? 0) - (leadAmount.get(a) ?? 0))
    .forEach((t, i) => leadRank.set(t, 20 + i * 6)); // 20, 26, 32

  const EMPTY_PENALTY = 1000;

  const rankFor = (block: Block): number => {
    if (block.type === 'header') return -1;
    const base = leadRank.get(block.type) ?? BASE_RANK[block.type] ?? 100;
    const empty = blockDataAmount(block, profile) === 0;
    return empty ? base + EMPTY_PENALTY : base;
  };

  // Rank the movable (data) blocks. Stable sort: rank asc, ties keep the current
  // relative order so a user's manual arrangement within one tier survives.
  const arrangedMovable = movable
    .map((b, i) => ({ b, i, rank: rankFor(b) }))
    .sort((a, z) => a.rank - z.rank || a.i - z.i)
    .map((x) => x.b.id);

  // Reweave: walk the original slot sequence; an anchor keeps its slot, every
  // other slot draws the next arranged data block. Anchor count === skipped
  // slots, so the queue is consumed exactly.
  const queue = arrangedMovable.slice();
  return sorted.map((b) => (ANCHOR_TYPES.has(b.type) ? b.id : queue.shift()!));
}

/**
 * True when applying computeArrangedOrder would actually change the order —
 * lets the UI show a "already tidy" affirmation instead of a no-op.
 */
export function wouldReorder(blocks: Block[], profile: Profile): boolean {
  const current = [...blocks].sort((a, b) => a.order - b.order).map((b) => b.id);
  const next = computeArrangedOrder([...blocks].sort((a, b) => a.order - b.order), profile);
  return current.some((id, i) => id !== next[i]);
}
