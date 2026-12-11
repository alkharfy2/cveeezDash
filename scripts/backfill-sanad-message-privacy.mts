// Run with the normal Admin credentials. No mutation unless --apply is passed.
import { getAdminDb } from '../src/lib/firebase-admin';
import { backfillSanadPrivacy } from '../src/lib/gateway/privacy-backfill';
try {
  const counts = await backfillSanadPrivacy(getAdminDb(), process.argv.includes('--apply'));
  console.log(JSON.stringify(counts));
} catch {
  console.error('Sanad privacy backfill failed'); process.exitCode = 1;
}
