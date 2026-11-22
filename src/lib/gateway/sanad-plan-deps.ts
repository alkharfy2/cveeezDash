import type { Firestore } from 'firebase-admin/firestore';
import { privateR2Store } from '@/lib/sanad/storage/r2-private';
import type { SanadRuntime } from '@/lib/sanad/config';
import type { FunnelTurnDeps } from '@/lib/sanad/funnel/runner';
import { hasActiveHuman } from '@/lib/whatsapp/ai-policy';

/** Control turns normally need no blobs; do not require R2 configuration until a file is used. */
export function sanadPlanDeps(db: Firestore, runtime: SanadRuntime, brandId?: string): FunnelTurnDeps {
  let blobs: ReturnType<typeof privateR2Store> | undefined;
  const store = () => blobs ??= privateR2Store();
  return { db, runtime, blobStore: {
    put: (key, bytes, type) => store().put(key, bytes, type),
    get: key => store().get(key), delete: key => store().delete(key),
  }, ...(brandId ? { moderatorActive: () => hasActiveHuman(brandId) } : {}) };
}
