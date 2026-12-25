/** A job posting as a source gave it, before any normalisation (B2/B7). Public data only. */
export type SanadSource = 'jsearch' | 'serpapi' | 'telegram' | 'apify' | 'wuzzuf' | 'bayt' | 'tanqeeb' | 'forward' | 'egywork' | 'bulletin' | 'indeed';

export interface RawPosting {
  /** Public image transcription: any extracted email always requires customer approval. */
  flags?: 'ocr_text'[];
  source: SanadSource;
  /** The source's own id — unique per source (B3: `sanad_postings` is keyed on source + this). */
  sourceJobId: string;
  /** Original allowlisted detail URL, retained for bounded source revalidation. */
  sourceUrl?: string | null;
  /** When WE saw it. Relative ages are anchored here and never re-anchored (B4). */
  observedAtMs: number;
  title: string;
  employerName: string | null;
  /** The employer's website as the source reports it. A fake post controls this too (review W2). */
  employerWebsite: string | null;
  /** Where the authorised feed found it (publisher metadata, not a collector). */
  publisher: string | null;
  locationText: string | null;
  description: string;
  /** Public employer contact supplied separately from the job text; subject to all recipient checks. */
  contactEmail?: string | null;
  /** Relative age exactly as written («قبل يومين»), when the source gives no absolute time. */
  ageLabel: string | null;
  /** Absolute publication time, when the source gives one. */
  postedAtMs: number | null;
  /** The source's stated application deadline (Tanqeeb validThrough), kept to the vacancy (S2#11). */
  validThroughMs?: number | null;
  applyOptions: { publisher: string | null; url: string }[];
  applyLink: string | null;
}
