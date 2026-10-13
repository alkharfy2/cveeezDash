import { FieldPath, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { getAdminDb } from '../firebase-admin';
import { getBrandRegistry } from '../brands/server';
import type { UnifiedCatalogDependencies } from './unified-catalog';

export function unifiedCatalogDependencies(db: Firestore = getAdminDb(), kind: UnifiedCatalogDependencies['kind'] = async brand => {
  const entry = (await getBrandRegistry()).find(b => b.id === brand);
  if (!entry) throw new Error('براند غير صحيح');
  return entry.kind;
}): UnifiedCatalogDependencies {
  return {
    newId: () => db.collection('gateway_media_folders').doc().id,
    now: () => Timestamp.now(),
    kind,
    get: async path => (await db.doc(path).get()).data(),
    transaction: work => db.runTransaction(tx => work({
      get: async path => (await tx.get(db.doc(path))).data(),
      // Shallow merge: each written field is replaced whole (a map like an item's `variants` must lose
      // removed keys); fields not written are kept.
      set: (path, data) => { tx.set(db.doc(path), data, { mergeFields: Object.keys(data) }); },
    })),
    page: async (collection, field, value, after) => {
      let query: FirebaseFirestore.Query = db.collection(collection);
      if (field) query = query.where(field, '==', value);
      query = query.orderBy(FieldPath.documentId()).limit(500);
      if (after) query = query.startAfter(after);
      return (await query.get()).docs.map(d => ({ id: d.id, path: d.ref.path, data: d.data() }));
    },
    write: async documents => {
      if (documents.length > 400) throw new Error('دفعة أكبر من الحد المسموح');
      const batch = db.batch();
      for (const doc of documents) batch.set(db.doc(doc.path), doc.data, { merge: true });
      await batch.commit();
    },
  };
}
