/**
 * Remove the client's own messages from CVs that printed them as work history.
 *
 *   DOTENV_CONFIG_PATH=.env.production.local npx tsx scripts/repair-instruction-bullets.mts
 *   DOTENV_CONFIG_PATH=.env.production.local npx tsx scripts/repair-instruction-bullets.mts --apply
 *
 * The harvest reads the WhatsApp thread, and a client writes their history and
 * their revision requests in the same breath. Nothing separated them, so lines
 * like «و عايز السي في يركز علي شغل الاستيل» were filed as job responsibilities
 * and printed under a real employment history. 3 of 31 live documents.
 *
 * `isInstructionToUs` is IMPORTED, never re-implemented. A cleanup that decides
 * for itself what counts as an instruction would drift from the filter that now
 * runs at build time, and the two would disagree about the same line.
 *
 * SAFETY, same rules as the earlier repairs:
 *   - documents nobody has hand-edited only (lastEditedBy === createdBy)
 *   - bullets are removed; ROLES are never deleted, even if emptied — a role
 *     still carries its title, employer and dates, and dropping it would lose
 *     real history to fix a formatting leak
 *   - dry run by default
 */
import 'dotenv/config';

const APPLY = process.argv.includes('--apply');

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

const { isInstructionToUs } = await import('../src/lib/cv-harvest/to-profile.ts');

/** A responsibility is either a plain string or a bilingual pair. */
const textOf = (r: unknown): string => {
  if (typeof r === 'string') return r;
  const o = (r ?? {}) as { en?: string; ar?: string };
  return (o.ar || o.en || '').trim();
};

const all = await db.collection('cv_documents').orderBy('updatedAt', 'desc').get();
const seen = new Set<string>();
const live = all.docs.filter((d) => {
  const t = String(d.data()?.taskId || d.id);
  if (seen.has(t)) return false;
  seen.add(t);
  return true;
});

console.log(`${all.size} documents -> ${live.length} live`);
console.log(APPLY ? 'APPLYING\n' : 'DRY RUN — pass --apply to write\n');

let repaired = 0, removed = 0, skippedEdited = 0;

for (const doc of live) {
  const data = doc.data();
  const experiences = (data?.document?.profile?.experiences ?? []) as {
    responsibilities?: unknown[];
  }[];
  if (!experiences.length) continue;

  const dropped: string[] = [];
  const next = experiences.map((exp) => {
    const kept = (exp.responsibilities ?? []).filter((r) => {
      const t = textOf(r);
      if (t && isInstructionToUs(t)) {
        dropped.push(t);
        return false;
      }
      return true;
    });
    return { ...exp, responsibilities: kept };
  });

  if (!dropped.length) continue;

  const name = String(data?.clientName || '').slice(0, 30);
  if (data?.lastEditedBy && data.lastEditedBy !== data.createdBy) {
    skippedEdited++;
    console.log(`  EDITED BY HAND — skipping  ${doc.id}  ${name}`);
    continue;
  }

  console.log(`  ${APPLY ? 'repaired' : 'would repair'}  ${doc.id}  ${name.padEnd(32)} -${dropped.length} bullets`);
  dropped.forEach((d) => console.log(`      removed: "${d.slice(0, 70)}"`));

  if (APPLY) {
    await doc.ref.update({
      'document.profile.experiences': next,
      instructionBulletsRepairedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  }
  repaired++;
  removed += dropped.length;
}

console.log(`\n${APPLY ? 'repaired' : 'would repair'}: ${repaired} documents | ${removed} bullets removed | skipped (hand-edited): ${skippedEdited}`);
process.exit(0);
