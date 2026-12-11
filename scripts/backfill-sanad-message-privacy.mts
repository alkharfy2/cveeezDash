// Run with the normal Admin credentials. No mutation unless --apply is passed.
import * as adminNs from '../src/lib/firebase-admin';
import * as backfillNs from '../src/lib/gateway/privacy-backfill';
// tsx loads src/ as CommonJS: take the exports from the default object (named ESM imports fail).
const cjs = <T>(ns: T): T => ((ns as { default?: T }).default ?? ns);
const { getAdminDb } = cjs(adminNs);
const { backfillSanadPrivacy } = cjs(backfillNs);
try {
  const counts = await backfillSanadPrivacy(getAdminDb(), process.argv.includes('--apply'));
  console.log(JSON.stringify(counts));
} catch (error) {
  // Code and index hint only: never print message bodies or identities.
  const e = error as { code?: unknown; message?: unknown };
  const needsIndex = typeof e.message === 'string' && /index/i.test(e.message);
  console.error('Sanad privacy backfill failed', JSON.stringify({ code: e.code ?? null, needsIndex })); process.exitCode = 1;
}
