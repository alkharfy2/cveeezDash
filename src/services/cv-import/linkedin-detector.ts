/**
 * LinkedIn PDF detector — pure heuristic.
 *
 * LinkedIn's "Save to PDF" export has consistent markers we can match to give
 * the downstream AI a stronger structural hint. Detection is a soft signal,
 * not a gate — if uncertain we fall back to generic parsing.
 *
 * Markers we look for (>=2 required for confidence):
 * - "linkedin.com/in/" URL anywhere in text
 * - LinkedIn's standard section labels: "Top Skills", "Experience", "Education",
 *   "Languages", "Honors-Awards", "Certifications"
 * - The signature time-period format: "1 mo", "3 yrs 2 mos", "Present"
 * - LinkedIn's profile header pattern: "[Name]\n[Headline]\n[Location] | [Profile URL]"
 * - "View [Name]'s LinkedIn profile" footer text
 *
 * See EXECUTION_PLAN_2026.md → Phase 3 / Week 6.
 */

/** Result of LinkedIn detection — confidence is exposed so consumers can decide. */
export interface LinkedInDetectionResult {
  /** Whether to treat the input as a LinkedIn export. True when score >= 2. */
  isLinkedIn: boolean;
  /** Number of LinkedIn signals matched (0-5). */
  score: number;
  /** Which signals fired — useful for debugging and tests. */
  signals: string[];
}

/**
 * Detect whether the extracted CV text is from a LinkedIn PDF export.
 * Conservative — false positives are worse than misses (a wrongly-classified
 * non-LinkedIn CV gets confused by LinkedIn-specific extraction rules).
 */
export function detectLinkedInSource(text: string): LinkedInDetectionResult {
  const signals: string[] = [];

  // 1. linkedin.com/in/ URL
  if (/linkedin\.com\/in\/[a-z0-9-]+/i.test(text)) {
    signals.push('linkedin-url');
  }

  // 2. Standard LinkedIn section labels (need >=2 to count as one signal)
  const sectionLabels = [
    /\bTop Skills?\b/i,
    /\bExperience\b/,
    /\bEducation\b/,
    /\bLanguages\b/,
    /\bHonors[\s-]+Awards\b/i,
    /\bCertifications\b/,
    /\bRecommendations\b/,
    /\bVolunteer Experience\b/i,
  ];
  const labelHits = sectionLabels.filter(re => re.test(text)).length;
  if (labelHits >= 3) {
    signals.push('linkedin-sections');
  }

  // 3. LinkedIn duration format: "1 mo", "3 yrs 2 mos", "Present"
  // The "yrs" + "mos" combo is very distinctive.
  if (/\b\d+\s*(yrs?|years?)\s+\d+\s*(mos?|months?)\b/i.test(text)) {
    signals.push('linkedin-duration');
  }

  // 4. "View profile" / "Page 1 of N" footer pattern
  if (/Page \d+ of \d+/.test(text) && /linkedin/i.test(text)) {
    signals.push('linkedin-footer');
  }

  // 5. Contact section signature: "Contact" header followed by linkedin URL
  // (LinkedIn always puts contact info this way at the top)
  if (/\bContact\b[\s\S]{0,200}?linkedin\.com/i.test(text)) {
    signals.push('linkedin-contact');
  }

  const score = signals.length;
  return {
    isLinkedIn: score >= 2,
    score,
    signals,
  };
}

/**
 * Prompt hints injected when the source is a LinkedIn "Save to PDF" export.
 * Exported so both the orchestrator and the /api/cv-v2/import-pdf route use
 * the exact same guidance (single source of truth).
 */
export const LINKEDIN_HINTS = `**LinkedIn-specific tips** (the input is a LinkedIn "Save to PDF" export):

- LinkedIn duration strings ("3 yrs 2 mos", "1 yr 4 mos") describe the **length** of a role — convert to date ranges if start/end dates are visible elsewhere, otherwise keep the duration in endDate context.
- "Top Skills" section lists endorsed skills — treat as primary skills.
- "Page X of Y" / "View [Name]'s LinkedIn profile" footers are LinkedIn boilerplate — IGNORE these, don't put them in unmappedSections.
- The first line is typically the full name; the second line is the headline (use as jobTitle).
- "Contact" section at the top is a heading, not a label — extract its contents into contactInfo.
- LinkedIn dates use "Month Year - Month Year" or "Month Year - Present" formats — preserve as-written.

`;
