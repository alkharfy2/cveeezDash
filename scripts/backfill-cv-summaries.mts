/**
 * Write the missing professional summary into CVs that already exist.
 *
 *   DOTENV_CONFIG_PATH=.env.production.local npx tsx scripts/backfill-cv-summaries.mts          # dry run
 *   DOTENV_CONFIG_PATH=.env.production.local npx tsx scripts/backfill-cv-summaries.mts --apply
 *
 * 38 of 48 delivered CVs have no summary — the most prominent block on the
 * page, empty, on documents clients have already been shown. Every fix made
 * today changes what the pipeline produces NEXT; none of them touch a document
 * that already exists.
 *
 * ── Why this patches instead of rebuilding ────────────────────────────────
 *
 * Rebuilding would regenerate the whole document and REPLACE whatever a
 * moderator has since edited by hand. This writes exactly one field, and only
 * where that field is empty, so it cannot destroy anyone's work: the worst case
 * is a summary somebody then rewrites.
 *
 * ── Why it is slow on purpose ─────────────────────────────────────────────
 *
 * The Gemini free tier is five calls per day per model (measured). The script
 * is therefore RESUMABLE — it re-reads state each run and skips what is already
 * done — and stops cleanly the moment the pool is exhausted rather than
 * burning the CV pipeline's quota out from under the working day.
 */
import 'dotenv/config';

const APPLY = process.argv.includes('--apply');
const LIMIT = Number(process.argv.find((a) => a.startsWith('--max='))?.split('=')[1]) || 5;

const admin = await import('firebase-admin');
if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert({
      projectId: process.env.FIREBASE_PROJECT_ID,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
      privateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
    }),
  });
}
const db = admin.firestore();

/**
 * This job deliberately does NOT use the CV pipeline's model ladder.
 *
 * That ladder puts Gemini first, and Gemini's free tier is five calls per day
 * per model — the scarce resource that live client orders depend on. A backfill
 * has no user waiting on it, so spending that quota here would take the CV
 * feature down for the working day to repair CVs from last week.
 *
 * NVIDIA's diffusiongemma answers this in ~3s, measured, and is not the
 * pipeline's primary. Using it directly is the whole point: the background job
 * runs on the abundant provider, the live path keeps the scarce one.
 */
const { generateNvidiaReply } = await import('../src/lib/ai-fallback.ts');

/** Extract the first balanced JSON object; the model likes ```json fences. */
function parseJson(raw: string): { summaryEn?: string; summaryAr?: string } | null {
  const t = raw.replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
  try { return JSON.parse(t); } catch { /* fall through */ }
  const i = t.indexOf('{'); const j = t.lastIndexOf('}');
  if (i < 0 || j <= i) return null;
  try { return JSON.parse(t.slice(i, j + 1)); } catch { return null; }
}

interface Bi { en?: string; ar?: string }
interface Role { jobTitle?: Bi; company?: Bi; responsibilities?: Bi[] | string[]; startDate?: string; endDate?: string }
interface Profile {
  fullName?: Bi; jobTitle?: Bi; summary?: Bi | null;
  skills?: { name?: Bi }[]; experiences?: Role[];
}

const pick = (b: Bi | undefined | null, k: 'en' | 'ar') => String(b?.[k] || b?.[k === 'en' ? 'ar' : 'en'] || '').trim();
const bulletText = (r: Role) =>
  (r.responsibilities || []).map((x) => (typeof x === 'string' ? x : pick(x, 'en'))).filter(Boolean);

const snap = await db.collection('cv_documents').orderBy('updatedAt', 'desc').get();

/**
 * ONE document per task — the newest, which is the one that ships.
 *
 * `create` used to mint a fresh id on every rebuild, so tasks carry orphaned
 * copies (48 documents across 19 tasks when this was written). Only the newest
 * is reachable through the app, so writing a summary into the others spends a
 * paid model call on a CV nobody will ever open. The query is already ordered
 * newest-first, so the first sighting of a taskId is the live one.
 */
const seenTask = new Set<string>();
const live = snap.docs.filter((d) => {
  const t = String(d.data()?.taskId || d.id);
  if (seenTask.has(t)) return false;
  seenTask.add(t);
  return true;
});
console.log(`${snap.size} documents -> ${live.length} live (newest per task)`);

const candidates = live.filter((d) => {
  const p = (d.data()?.document?.profile ?? {}) as Profile;
  const hasSummary = Boolean(pick(p.summary ?? undefined, 'en') || pick(p.summary ?? undefined, 'ar'));
  // Nothing to write a summary FROM is not a candidate — that is a data
  // problem, and inventing a paragraph to cover it is the one thing this
  // pipeline refuses to do.
  const hasMaterial = (p.experiences?.length ?? 0) > 0 || (p.skills?.length ?? 0) > 0;
  return !hasSummary && hasMaterial;
});

console.log(`${snap.size} documents, ${candidates.length} missing a summary with enough to write one`);
console.log(APPLY ? `APPLYING to at most ${LIMIT}\n` : `DRY RUN — pass --apply to write (max ${LIMIT})\n`);

let done = 0, skipped = 0, failed = 0;
for (const doc of candidates) {
  if (done >= LIMIT) break;
  const data = doc.data();
  const p = (data?.document?.profile ?? {}) as Profile;
  const name = pick(p.fullName, 'en') || pick(p.fullName, 'ar');
  const roles = (p.experiences || []).slice(0, 5).map((r) => ({
    jobTitle: pick(r.jobTitle, 'en') || pick(r.jobTitle, 'ar') || 'Role',
    company: pick(r.company, 'en') || pick(r.company, 'ar') || '',
    topAccomplishments: bulletText(r).slice(0, 3),
  }));
  const skills = (p.skills || []).map((s) => pick(s.name, 'en') || pick(s.name, 'ar')).filter(Boolean).slice(0, 10);

  if (!roles.length && !skills.length) { skipped++; continue; }

  try {
    const facts = [
      `Job title: ${pick(p.jobTitle, 'en') || roles[0]?.jobTitle || ''}`,
      `Roles: ${roles.map((r) => `${r.jobTitle}${r.company ? ` at ${r.company}` : ''}`).join('; ')}`,
      `Accomplishments: ${roles.flatMap((r) => r.topAccomplishments).slice(0, 8).join(' | ')}`,
      `Skills: ${skills.join(', ')}`,
    ].join('\n');

    /**
     * Every FIGURE in the summary must appear in the facts.
     *
     * The prompt forbids invention, and a prompt is a request. This is the
     * check — the same rule verifyNoFabrication applies to the live writer,
     * because "6 years of experience" is exactly the kind of plausible number a
     * model supplies when the source implies a span without stating one, and it
     * would go onto a CV as the client's own claim.
     */
    const figuresGrounded = (text: string) => {
      const nums = text.match(/\d+(?:[.,]\d+)?/g) || [];
      return nums.every((n) => facts.includes(n));
    };

    const reply = await generateNvidiaReply({
      system:
        'You write CV professional summaries. Use ONLY the facts given. '
        // Stated as an absolute, because "do not invent" was not enough: on the
        // first real run the model volunteered "6 years of experience" for a
        // client whose facts contain no such figure, three times. Describe the
        // work qualitatively and the temptation goes away.
        + 'Do NOT state any NUMBER — no years of experience, no counts, no '
        + 'percentages — unless that exact figure appears in the facts below. '
        + 'Never invent an employer or a certification. '
        + 'Return ONLY JSON: {"summaryEn":"...","summaryAr":"..."}',
      user:
        `Write a 2-3 sentence professional summary for this person, in English `
        + `and in Modern Standard Arabic.\n\n${facts}`,
      maxTokens: 700,
      temperature: 0.4,
      timeoutMs: 40_000,
    });
    let out = reply ? parseJson(reply.text) : null;
    if (!out) {
      // Two in five replies miss the JSON shape — a diffusion model's habit,
      // not a failure to understand. Asking again costs about three seconds.
      const again = await generateNvidiaReply({
        system: 'Return ONLY a JSON object. No prose, no fence.',
        user: `Rewrite this as {"summaryEn":"...","summaryAr":"..."}:\n${reply?.text?.slice(0, 1200) ?? facts}`,
        maxTokens: 700, temperature: 0.2, timeoutMs: 40_000,
      });
      out = again ? parseJson(again.text) : null;
    }
    if (!out) { failed++; console.log(`  no-json  ${doc.id}  ${name}`); continue; }

    const summary = { en: String(out.summaryEn || '').trim(), ar: String(out.summaryAr || '').trim() };
    if (!summary.en && !summary.ar) { failed++; console.log(`  empty    ${doc.id}  ${name}`); continue; }
    if (!figuresGrounded(`${summary.en} ${summary.ar}`)) {
      failed++;
      console.log(`  UNGROUNDED NUMBER  ${doc.id}  ${name}  -> ${summary.en.slice(0, 70)}`);
      continue;
    }

    console.log(`  ${APPLY ? 'wrote ' : 'would '} ${doc.id}  ${name.slice(0, 26).padEnd(28)} ${summary.en.slice(0, 60)}…`);
    if (APPLY) {
      // ONE field. A dotted path leaves the rest of the document — including
      // anything a moderator edited — exactly as it is.
      await doc.ref.update({
        'document.profile.summary': summary,
        summaryBackfilledAt: admin.firestore.FieldValue.serverTimestamp(),
      });
    }
    done++;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    failed++;
    console.log(`  FAIL   ${doc.id}  ${msg.slice(0, 90)}`);
    // Quota is exhausted for the day; stop rather than spend the CV pipeline's
    // remaining calls proving it repeatedly.
    if (/exhausted|429|quota/i.test(msg)) { console.log('\n  quota gone — stopping. Re-run tomorrow; it resumes.'); break; }
  }
}

console.log(`\n${APPLY ? 'written' : 'would write'}: ${done} | skipped: ${skipped} | failed: ${failed} | remaining: ${candidates.length - done}`);
process.exit(0);
