/**
 * Which Gemini model writes a client's CV, and why.
 *
 * ── Measured, not assumed ──────────────────────────────────────────────────
 * Queried against this project's PRODUCTION keys. What they can actually call:
 * gemini-3.1-pro-preview, gemini-3.6-flash, gemini-3.5-flash — plus the moving
 * aliases gemini-pro-latest / gemini-flash-latest, which each ladder ends with
 * so a pinned version going dead can never leave it with nothing.
 *
 * The whole 2.5 line is retired for keys created after it: models.list still
 * returns it, generateContent answers 404. Verify with a real call, never with
 * the catalogue.
 *
 * ── The cost argument, in the only units that matter here ──────────────────
 * A CV order sells for 250-450 EGP. One CV costs roughly 12K input + 5K output
 * tokens across the two calls (structure, then write). At published August-2026
 * rates that is on the order of a few US cents even on a Pro model — well under
 * 2% of the sale price. Model cost is not the constraint on this product;
 * quality is, because a CV the client rejects costs a revision cycle and, on
 * the third one, the margin.
 *
 * So the models are chosen PER TASK rather than one default for both:
 *
 *   STRUCTURE — mechanical extraction. It decides which roles exist and what
 *   their dates are; it invents nothing and writes no prose. A Flash model does
 *   this accurately and cheaply, and this is the call that runs on every
 *   retry and every re-harvest.
 *
 *   WRITE — the product itself. The professional summary and the achievement
 *   bullets ARE what the client is buying, and they are also where a weaker
 *   model reaches for a cliché or an invented number. Pro here.
 *
 * ── Free tier ──────────────────────────────────────────────────────────────
 * Since April 2026, Pro models are NOT on the free tier — only Flash and
 * Flash-Lite, at reduced quotas. That is why this project keeps hitting
 * `generate_content_free_tier_requests, limit: 20`: rotating keys cannot help,
 * because the quota belongs to the project. Enabling billing is what unlocks
 * both the Pro write path and a workable daily volume. Until then the ladders
 * below degrade to Flash automatically — the rotation walks down them.
 *
 * Every value is env-overridable so a model can be changed without a deploy.
 */

/** Comma-separated env override → a model ladder, strongest first. */
function ladder(envVar: string, fallback: string[]): string[] {
  const raw = process.env[envVar]?.trim();
  if (!raw) return fallback;
  const list = raw.split(',').map((s) => s.trim()).filter(Boolean);
  return list.length ? list : fallback;
}

/**
 * Extraction ladder. Flash-first and deliberately not Pro: this call is
 * repeated on every retry, and its job is transcription, not judgement.
 */
export const CV_STRUCTURE_MODELS = ladder('CV_STRUCTURE_MODELS', [
  /**
   * 3.6-flash FIRST, and the 2.5 line is gone. Google's own 404 says why:
   *
   *   "This model models/gemini-2.5-flash is no longer available to new users.
   *    Please update your code to use models/gemini-3.6-flash"
   *
   * This looked contradictory for an hour. Measured against a LOCAL key — an
   * old one — dropping 3.6 took the call from 39.5 s to 8.8 s, so I dropped it,
   * and removed the only model production's six (newer) keys can reach. The
   * 503s that followed were mine.
   *
   * Note that `models.list` still RETURNS 2.5-flash for those keys. Listing a
   * model proves nothing about being allowed to call it.
   */
  'googleai/gemini-3.6-flash',
  'googleai/gemini-3.5-flash',
  // A MOVING alias, deliberately last: it always points at Google's current
  // flash model, so this ladder cannot go fully dead the way a pinned version
  // did. 2.5-flash is gone from here entirely — it is still LISTED for these
  // keys but generateContent answers 404 'no longer available to new users',
  // so listing it proves nothing.
  'googleai/gemini-flash-latest',
]);

/**
 * Writing ladder. Pro first — this is the deliverable.
 *
 * The Flash entries below it are not a preference, they are what keeps the
 * feature alive on a free-tier key where Pro returns 429 immediately. The
 * rotation walks down automatically, so a paid key silently upgrades the output
 * with no code change.
 */
export const CV_WRITE_MODELS = ladder('CV_WRITE_MODELS', [
  'googleai/gemini-3.1-pro-preview',
  'googleai/gemini-pro-latest',
  // Flash below Pro is not a preference, it is what keeps the feature alive
  // when the Pro quota is spent — and the moving alias is the floor.
  'googleai/gemini-3.6-flash',
  'googleai/gemini-flash-latest',
]);
