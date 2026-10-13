'use client';

import { useState, useEffect } from 'react';
import {
  onSnapshot,
  DocumentReference,
  DocumentData,
  FirestoreError,
  DocumentSnapshot,
} from 'firebase/firestore';
import { collectionLabel, meterSnapshot } from '@/lib/read-meter-client';

interface UseDocResponse<T> {
  data: T | null;
  loading: boolean;
  error: FirestoreError | null;
  isOffline: boolean;
}

export function useDoc<T>(ref: DocumentReference | null): UseDocResponse<T> {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<FirestoreError | null>(null);
  const [isOffline, setIsOffline] = useState<boolean>(false);

  useEffect(() => {
    if (!ref) {
      setLoading(false);
      setData(null);
      return;
    }

    setLoading(true);
    const label = collectionLabel(ref);
    const unsubscribe = onSnapshot(
      ref,
      { includeMetadataChanges: true },
      (docSnap: DocumentSnapshot<DocumentData>) => {
        meterSnapshot(label, docSnap);
        if (docSnap.exists()) {
          setData({ id: docSnap.id, ...docSnap.data() } as T);
        } else {
          setData(null);
        }
        setLoading(false);
        setError(null);
        // Check if data is from cache (offline)
        setIsOffline(docSnap.metadata.fromCache);
      },
      (err: FirestoreError) => {
        // Handle offline errors silently
        if (err.code === 'unavailable') {
          console.warn('Firestore offline, using cached data');
          setIsOffline(true);
        } else {
          console.error("Error fetching document:", err);
          setError(err);
        }
        setLoading(false);
      }
    );

    return () => unsubscribe();
  }, [ref]);

  return { data, loading, error, isOffline };
}
