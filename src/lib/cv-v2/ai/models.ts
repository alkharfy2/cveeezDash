/**
 * Which Gemini model writes a client's CV, and why.
 *
 * ── Measured, not assumed ──────────────────────────────────────────────────
 * Queried against this project's own API key (36 models support
 * generateContent). The strongest available are gemini-3.1-pro-preview,
 * gemini-3.6-flash, gemini-3.5-flash, gemini-3-flash-preview and gemini-2.5-pro.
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
   * NO gemini-3.6-flash. It is not reachable on the DIRECT Google API this
   * project calls — it is a name from the Zen gateway's catalogue — and every
   * request spent ~31 s discovering that before falling through.
   *
   * Measured on the same 8-line fixture:
   *   [3.6-flash, 2.5-flash, 2.5-lite] → 39.5 s
   *   [2.5-flash]                      → 8.8 s   (identical output, conf 0.95)
   *
   * /api/cv/write runs TWO of these calls, so the phantom entry alone cost a
   * minute per CV. That is what pushed the route past its limit and returned
   * 504 — the models were working the whole time and the ladder was waiting on
   * one that could never answer.
   */
  'googleai/gemini-2.5-flash',
  'googleai/gemini-2.5-flash-lite',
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
  'googleai/gemini-2.5-pro',
  // gemini-3.6-flash removed here too — see the note in the structure ladder.
  // A phantom entry costs its ~31 s on THIS call as well, and this is the
  // second of the two the write route makes.
  'googleai/gemini-2.5-flash',
]);
