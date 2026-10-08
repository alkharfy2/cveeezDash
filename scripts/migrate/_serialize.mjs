// Firestore value (de)serialization for cross-project migration.
// Handles Timestamps, DocumentReferences, GeoPoints, and Bytes — the
// types JSON.stringify can't preserve faithfully.

import { Timestamp, GeoPoint } from 'firebase-admin/firestore';

const TAG = '__fs_type__';

export function serializeValue(v) {
  if (v === null || v === undefined) return v;
  if (typeof v !== 'object') return v;

  if (v instanceof Timestamp) {
    return { [TAG]: 'Timestamp', seconds: v.seconds, nanoseconds: v.nanoseconds };
  }
  if (v instanceof GeoPoint) {
    return { [TAG]: 'GeoPoint', latitude: v.latitude, longitude: v.longitude };
  }
  // DocumentReference detection — admin SDK marks them with a `_path` and `firestore` prop.
  if (typeof v.path === 'string' && typeof v.id === 'string' && typeof v.collection === 'function') {
    return { [TAG]: 'DocumentReference', path: v.path };
  }
  if (v instanceof Uint8Array || Buffer.isBuffer(v)) {
    return { [TAG]: 'Bytes', base64: Buffer.from(v).toString('base64') };
  }
  if (Array.isArray(v)) return v.map(serializeValue);
  const out = {};
  for (const [k, val] of Object.entries(v)) out[k] = serializeValue(val);
  return out;
}

export function deserializeValue(v, db) {
  if (v === null || v === undefined) return v;
  if (typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(x => deserializeValue(x, db));

  if (v[TAG] === 'Timestamp') return new Timestamp(v.seconds, v.nanoseconds);
  if (v[TAG] === 'GeoPoint') return new GeoPoint(v.latitude, v.longitude);
  if (v[TAG] === 'DocumentReference') return db.doc(v.path);
  if (v[TAG] === 'Bytes') return Buffer.from(v.base64, 'base64');

  const out = {};
  for (const [k, val] of Object.entries(v)) out[k] = deserializeValue(val, db);
  return out;
}
