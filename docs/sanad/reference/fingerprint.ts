// Canonical job identity for de-duplication across sources (JSearch, Tanqeeb, Bayt, ...).
// Fixes four flaws of SHA256(company + title + country):
//   1. no delimiter ("ab"+"c" == "a"+"bc")
//   2. "Confidential" / "شركة كبرى" postings collapsed into one job per title
//   3. same title in two cities collapsed into one job
//   4. a re-opened role months later was blocked forever by the UNIQUE hash
// Cross-language duplicates ("Accountant" vs "محاسب") are NOT caught here; the
// per-employer cooldown in the database is the second safety net.
import { createHash } from "node:crypto";

export type Market = "EG" | "SA" | "AE" | "KW";

const AR_DIACRITICS = /[ً-ٰٟۖ-ۭ]/g;
const TATWEEL = /ـ/g;

export function normalizeArabic(s: string): string {
  return s
    .replace(AR_DIACRITICS, "")
    .replace(TATWEEL, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي");
}

export function normalizeText(s: string): string {
  return normalizeArabic(s.normalize("NFKC").toLowerCase())
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// legal-form words and generic nouns that differ between sources for the same employer
const COMPANY_NOISE = [
  "llc", "l l c", "ltd", "limited", "inc", "co", "company", "corp", "corporation", "group",
  "holding", "holdings", "sae", "s a e", "fze", "fzco", "fz llc", "wll", "w l l", "est",
  "شركة", "مؤسسة", "مجموعة", "القابضة", "ش م م", "ذ م م", "المحدودة", "ش م ع", "للتجارة",
].map(normalizeText);

const CONFIDENTIAL_MARKERS = [
  "confidential", "undisclosed", "leading company", "well known company", "reputable company",
  "our client", "شركة كبرى", "شركة رائدة", "شركة سرية", "جهة سرية", "كبرى الشركات",
].map(normalizeText);

export function normalizeCompany(name: string): { key: string | null; confidential: boolean } {
  let n = ` ${normalizeText(name)} `;
  if (n.trim() === "" || CONFIDENTIAL_MARKERS.some((m) => n.includes(` ${m} `) || n.trim() === m)) {
    return { key: null, confidential: true };
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const w of COMPANY_NOISE) {
      const next = n.replace(` ${w} `, " ");
      if (next !== n) {
        n = next;
        changed = true;
      }
    }
  }
  const key = n.replace(/(^| )ال(?=\p{L})/gu, "$1").trim(); // "المراعي" == "مراعي"
  return key ? { key, confidential: false } : { key: null, confidential: true };
}

export function isoWeek(d: Date): string {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = Date.UTC(t.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((t.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

export interface PostingIdentity {
  company: string;
  title: string;
  market: Market;
  city?: string | null;
  postedAt?: Date | null;
  source: string;
  sourceJobId: string;
}

export function jobFingerprint(p: PostingIdentity): string {
  const company = normalizeCompany(p.company);
  const parts = company.confidential
    ? ["v1-conf", p.source, p.sourceJobId] // never merge anonymous postings across sources
    : ["v1", company.key, normalizeText(p.title), p.market, normalizeText(p.city ?? ""),
       isoWeek(p.postedAt ?? new Date())];
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}
