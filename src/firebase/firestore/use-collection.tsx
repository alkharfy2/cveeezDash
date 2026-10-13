'use client';

import { useState, useEffect } from 'react';
import {
  onSnapshot,
  Query,
  DocumentData,
  FirestoreError,
  QuerySnapshot,
} from 'firebase/firestore';
import { collectionLabel, meterSnapshot } from '@/lib/read-meter-client';

interface UseCollectionResponse<T> {
  data: T[] | null;
  loading: boolean;
  error: FirestoreError | null;
  isOffline: boolean;
}

export function useCollection<T>(q: Query | null): UseCollectionResponse<T> {
  const [data, setData] = useState<T[] | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<FirestoreError | null>(null);
  const [isOffline, setIsOffline] = useState<boolean>(false);

  useEffect(() => {
    if (!q) {
      setLoading(false);
      setData([]);
      return;
    }

    setLoading(true);
    const label = collectionLabel(q);
    const unsubscribe = onSnapshot(
      q,
      { includeMetadataChanges: true },
      (querySnapshot: QuerySnapshot<DocumentData>) => {
        meterSnapshot(label, querySnapshot);
        const items: T[] = [];
        querySnapshot.forEach((doc) => {
          items.push({ id: doc.id, ...doc.data() } as T);
        });
        setData(items);
        setLoading(false);
        setError(null);
        // Check if data is from cache (offline)
        setIsOffline(querySnapshot.metadata.fromCache);
      },
      (err: FirestoreError) => {
        // Handle offline errors silently
        if (err.code === 'unavailable') {
          console.warn('Firestore offline, using cached data');
          setIsOffline(true);
        } else {
          console.error("Error fetching collection:", err);
          setError(err);
        }
        setLoading(false);
      }
    );

    return () => unsubscribe();
  }, [q]);

  return { data, loading, error, isOffline };
}
