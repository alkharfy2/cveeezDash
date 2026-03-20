'use client';

import { useState, useEffect } from 'react';
import { onAuthStateChanged, User as FirebaseUser } from 'firebase/auth';
import { doc, onSnapshot } from 'firebase/firestore';
import { useAuth, useFirestore } from '../provider';
import type { User } from '@/lib/types';

interface UseUserResponse {
  user: (FirebaseUser & Partial<User>) | null;
  loading: boolean;
}

export function useUser(): UseUserResponse {
  const auth = useAuth();
  const firestore = useFirestore();
  const [user, setUser] = useState<(FirebaseUser & Partial<User>) | null>(null);
  const [loading, setLoading] = useState(true);
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);

  // Listen to auth state changes
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (fbUser) => {
      setFirebaseUser(fbUser);
      if (!fbUser) {
        setUser(null);
        setLoading(false);
      }
    });

    return () => unsubscribe();
  }, [auth]);

  // Listen to user document in Firestore
  useEffect(() => {
    if (!firebaseUser) {
      return;
    }

    const userDocRef = doc(firestore, 'users', firebaseUser.uid);
    
    // Use onSnapshot for real-time updates and offline support
    const unsubscribe = onSnapshot(
      userDocRef,
      { includeMetadataChanges: true },
      (docSnap) => {
        if (docSnap.exists()) {
          const userData = docSnap.data() as User;
          // دمج بيانات Firebase Auth مع بيانات Firestore
          setUser({
            ...firebaseUser,
            ...userData,
            // التأكد من تطابق الحقول
            name: userData.name || firebaseUser.displayName || '',
            email: userData.email || firebaseUser.email || '',
          } as FirebaseUser & Partial<User>);
        } else {
          // إذا لم يكن هناك مستند في Firestore، استخدم بيانات Auth فقط
          setUser({
            ...firebaseUser,
            name: firebaseUser.displayName || '',
            email: firebaseUser.email || '',
            role: 'client', // Default role
          } as any);
        }
        setLoading(false);
      },
      (error) => {
        // معالجة أخطاء الاتصال بشكل صامت
        if (error?.code === 'unavailable' || error?.message?.includes('offline')) {
          console.warn('Firestore offline, using Auth data only');
        } else {
          console.error('Error fetching user data from Firestore:', error);
        }
        // في حالة الخطأ، استخدم بيانات Auth فقط
        setUser({
          ...firebaseUser,
          name: firebaseUser.displayName || '',
          email: firebaseUser.email || '',
          role: 'client', // Default role
        } as any);
        setLoading(false);
      }
    );

    return () => unsubscribe();
  }, [firebaseUser, firestore]);

  return { user, loading };
}
