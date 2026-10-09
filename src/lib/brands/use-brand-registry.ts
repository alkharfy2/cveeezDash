'use client';
import { useState, useEffect } from 'react';
import { useFirestore } from '@/firebase';
import { collection, onSnapshot } from 'firebase/firestore';
import { FALLBACK_BRANDS, mergeBrands } from './registry';
export function useBrandRegistryState() {
  const db = useFirestore();
  const [brands, setBrands] = useState(FALLBACK_BRANDS);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => { setLoaded(false); if (!db) return;
    return onSnapshot(collection(db, 'gateway_brands'), snap => { setBrands(mergeBrands(snap.docs.map(d => ({ id: d.id, data: d.data() })))); setLoaded(true); }, () => {});
  }, [db]);
  return { brands, loaded };
}

export function useBrandRegistry() { return useBrandRegistryState().brands; }
