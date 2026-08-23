/**
 * What did clients ALREADY receive, before today's fixes?
 *
 *   DOTENV_CONFIG_PATH=.env.production.local npx tsx scripts/audit-shipped-cvs.mts
 *
 * Every fix so far changes what the pipeline produces NEXT. None of them touch
 * a document that was already generated — /api/cv/create reuses an existing one
 * — so a CV built with shredded skills and no summary stays exactly as it was
 * until somebody rebuilds it.
 *
 * This counts how many of those exist and how bad each one is, because "we
 * fixed it" and "the clients have a good CV" are different claims, and only the
 * second one is worth anything to them.
 *
 * READ ONLY. It writes nothing.
 */
import 'dotenv/config';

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

interface Skill { name?: { en?: string; ar?: string } }
interface Role { jobTitle?: unknown; company?: unknown; responsibilities?: unknown[] }
interface Profile {
  fullName?: { en?: string; ar?: string };
  summary?: { en?: string; ar?: string } | null;
  skills?: Skill[];
  experiences?: Role[];
}

const all = await db.collection('cv_documents').orderBy('updatedAt', 'desc').limit(300).get();

/**
 * Count only the document that would actually be DELIVERED for each task.
 *
 * `create` used to mint a new id on every rebuild, so tasks carry orphaned
 * copies — 48 documents across 19 tasks when this was written. Only the newest
 * is reachable through the app, so counting the rest inflates every defect
 * figure with CVs nobody will open, and makes remediation look unfinished when
 * it is done. Ordered newest-first already, so the first sighting of a taskId
 * is the live one.
 */
const seen = new Set<string>();
const snap = {
  size: 0,
  docs: all.docs.filter((d) => {
    const t = String(d.data()?.taskId || d.id);
    if (seen.has(t)) return false;
    seen.add(t);
    return true;
  }),
};
snap.size = snap.docs.length;
console.log(`${all.size} documents -> ${snap.size} live (newest per task)\n`);

let noSummary = 0, shreddedSkills = 0, oneRoleDump = 0, noBullets = 0, placeholderName = 0, tooManySkills = 0;
const worst: string[] = [];

/** A skill that is really a fragment left by splitting a phrase on commas. */
const FRAGMENT = /^(and\b|or\b|rules?$|reviewing$|preparing$|specifications?$|initial$)/i;

for (const doc of snap.docs) {
  const p = (doc.data()?.document?.profile ?? {}) as Profile;
  const name = String(p.fullName?.en || p.fullName?.ar || '');
  const skills = (p.skills || []).map((s) => String(s?.name?.en || s?.name?.ar || '')).filter(Boolean);
  const roles = p.experiences || [];
  const bullets = roles.reduce((n, r) => n + (r.responsibilities?.length || 0), 0);

  const flags: string[] = [];
  if (!String(p.summary?.en || p.summary?.ar || '').trim()) { noSummary++; flags.push('no summary'); }
  if (skills.some((s) => FRAGMENT.test(s.trim()))) { shreddedSkills++; flags.push('shredded skills'); }
  if (skills.length > 20) { tooManySkills++; flags.push(`${skills.length} skills`); }
  // One "role" carrying a pile of bullets is the prose fallback: every job
  // collapsed into a single entry whose bullets are really employer names.
  if (roles.length === 1 && bullets >= 5) { oneRoleDump++; flags.push('all jobs in one entry'); }
  if (roles.length > 0 && bullets === 0) { noBullets++; flags.push('roles with no bullets'); }
  if (/^(your name|full name)$/i.test(name.trim())) { placeholderName++; flags.push('PLACEHOLDER NAME'); }

  if (flags.length >= 2 && worst.length < 12) {
    worst.push(`  ${doc.id}  ${name.slice(0, 28).padEnd(30)} ${flags.join(', ')}`);
  }
}

const pct = (n: number) => `${n} (${((n / snap.size) * 100).toFixed(0)}%)`;
console.log('== HOW MANY CARRY EACH DEFECT ==');
console.log('  no professional summary     ', pct(noSummary));
console.log('  skills shredded on commas   ', pct(shreddedSkills));
console.log('  more than 20 skills         ', pct(tooManySkills));
console.log('  every job in ONE entry      ', pct(oneRoleDump));
console.log('  roles with zero bullets     ', pct(noBullets));
console.log('  placeholder name            ', pct(placeholderName));
console.log('\n== WORST OFFENDERS (2+ defects) ==');
worst.forEach((w) => console.log(w));
process.exit(0);
