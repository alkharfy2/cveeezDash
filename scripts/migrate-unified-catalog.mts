// Dry-run by default. Review the counts/conflicts before passing --apply. No deletes.
import * as adminNs from '../src/lib/firebase-admin';
import * as dbNs from '../src/lib/catalog/unified-catalog-db';
import * as migrationNs from '../src/lib/catalog/migration';
import { FieldPath } from 'firebase-admin/firestore';
import type { UnifiedDocument } from '../src/lib/catalog/unified-catalog';

const cjs = <T,>(ns: T): T => ((ns as { default?: T }).default ?? ns);
const { getAdminDb } = cjs(adminNs);
const { unifiedCatalogDependencies } = cjs(dbNs);
const { migrateUnifiedCatalog } = cjs(migrationNs);
const args = process.argv.slice(2);
if (args.some(a => !['--apply', '--dry-run'].includes(a)) || args.includes('--apply') && args.includes('--dry-run')) throw new Error('استخدم --dry-run أو --apply فقط');
const db = getAdminDb();
async function* catalogPages(): AsyncGenerator<UnifiedDocument[]> {
  // Catalog brand parent documents may not exist. A bounded collection-group scan also
  // discovers their subcollections; unrelated `items` collections are ignored by path.
  let last: FirebaseFirestore.QueryDocumentSnapshot | undefined;
  do {
    let query = db.collectionGroup('items').orderBy(FieldPath.documentId()).limit(500);
    if (last) query = query.startAfter(last);
    const snap = await query.get();
    yield snap.docs.map(d => ({ id: d.id, path: d.ref.path, data: d.data() }));
    last = snap.size === 500 ? snap.docs[snap.size - 1] : undefined;
  } while (last);
}
const apply = args.includes('--apply');
const counts = await migrateUnifiedCatalog(unifiedCatalogDependencies(db), catalogPages(), apply);
console.log(apply ? 'apply' : 'dry-run');
console.table(counts); // JavaScript numbers print with Western digits.
if (counts.conflicts) console.log('راجع تعارضات المعرّفات أو البراندات غير المسجلة قبل أي تطبيق آخر.');
