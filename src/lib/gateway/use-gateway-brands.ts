'use client';
import { useState, useEffect } from 'react';
import { useFirestore } from '@/firebase';
import { collection, getDocs } from 'firebase/firestore';
import { GATEWAY_BRAND_SEEDS } from './brands';
import type { GatewayBrand } from '../types/gateway';

// Module-level cache so the merged list is fetched once per session (not per component mount).
let cache: GatewayBrand[] | null = null;

/**
 * Seed brands merged with owner-added ones (gateway_brands). Threaded into resolveBrand(id, list)
 * so runtime brands render with their real label/color instead of the raw slug (Phase-4 review).
 */
export function useGatewayBrands(): GatewayBrand[] {
  const firestore = useFirestore();
  const [brands, setBrands] = useState<GatewayBrand[]>(cache || GATEWAY_BRAND_SEEDS);
  useEffect(() => {
    if (!firestore || cache) return;
    let cancelled = false;
    getDocs(collection(firestore, 'gateway_brands'))
      .then((snap) => {
        if (cancelled) return;
        const byId = new Map<string, GatewayBrand>(GATEWAY_BRAND_SEEDS.map((b) => [b.id, b]));
        snap.docs.forEach((d) =>
          byId.set(d.id, { ...(byId.get(d.id) || ({} as GatewayBrand)), ...(d.data() as object), id: d.id } as GatewayBrand),
        );
        const merged = Array.from(byId.values());
        cache = merged;
        setBrands(merged);
      })
      .catch(() => {
        /* fall back to seeds */
      });
    return () => {
      cancelled = true;
    };
  }, [firestore]);
  return brands;
}
