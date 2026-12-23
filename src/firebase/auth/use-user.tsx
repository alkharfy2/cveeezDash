'use client';

import { useState, useEffect } from 'react';
import { onAuthStateChanged, User as FirebaseUser } from 'firebase/auth';
import { doc, onSnapshot } from 'firebase/firestore';
import { meterSnapshot } from '@/lib/read-meter-client';
import { Capacitor } from '@capacitor/core';
import { useAuth, useFirestore } from '../provider';
import { isFirestoreCacheLost, reloadForLostCache } from '../firestore/cache-lost';
import type { User } from '@/lib/types';

interface UseUserResponse {
  user: (FirebaseUser & Partial<User>) | null;
  loading: boolean;
}

const USER_CACHE_KEY = 'cveeez_user_cache_v1';

function readCachedUser(): (FirebaseUser & Partial<User>) | null {
  if (typeof window === 'undefined') return null;
  try {
    const cached = localStorage.getItem(USER_CACHE_KEY);
    if (!cached) return null;
    const parsed = JSON.parse(cached);
    if (parsed?.uid && parsed?.role) return parsed;
  } catch { /* ignore */ }
  return null;
}

function writeCachedUser(user: (FirebaseUser & Partial<User>) | null) {
  if (typeof window === 'undefined') return;
  try {
    if (user) {
      // Strip non-serializable bits and keep only the fields the app actually uses
      const slim = {
        uid: user.uid,
        email: user.email,
        displayName: user.displayName,
        name: user.name,
        role: user.role,
        presetId: user.presetId,
        grants: user.grants,
        revokes: user.revokes,
        photoURL: user.photoURL,
        // Cache the active flag so a deactivated user stays locked out on a hard
        // reload (no dashboard flash before the Firestore snapshot arrives).
        isActive: user.isActive,
        // Cache brand scope so a scoped moderator doesn't briefly see ALL brands on a hard
        // reload before the live snapshot lands (Phase-6 per-brand access).
        allowedBrands: (user as Partial<User> & { allowedBrands?: string[] }).allowedBrands,
      };
      localStorage.setItem(USER_CACHE_KEY, JSON.stringify(slim));
    } else {
      localStorage.removeItem(USER_CACHE_KEY);
    }
  } catch { /* ignore */ }
}

export function useUser(): UseUserResponse {
  const auth = useAuth();
  const firestore = useFirestore();
  // Initial state matches SSR (null + loading) to avoid hydration mismatch
  const [user, setUser] = useState<(FirebaseUser & Partial<User>) | null>(null);
  const [loading, setLoading] = useState(true);
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);

  // Hydrate from localStorage AFTER initial render (post-hydration) for fast first paint
  useEffect(() => {
    const cached = readCachedUser();
    if (cached) {
      setUser(cached);
      setLoading(false);
    }
    // Firestore listener below will refresh with live data
  }, []);

  // Listen to auth state changes — wait for native bridge first on Capacitor
  useEffect(() => {
    let unsubscribe: (() => void) | null = null;
    let cancelled = false;

    const setup = async () => {
      if (Capacitor.isNativePlatform()) {
        try {
          const { getBridgePromise } = await import('@/lib/native/auth-bridge');
          await getBridgePromise(); // wait for native → JS SDK sync attempt
        } catch { /* fall through to listener */ }
      }
      if (cancelled) return;

      unsubscribe = onAuthStateChanged(auth, (fbUser) => {
        setFirebaseUser(fbUser);
        if (!fbUser) {
          setUser(null);
          setLoading(false);
          writeCachedUser(null); // clear cache on signout
        }
      });
    };

    setup();

    return () => {
      cancelled = true;
      if (unsubscribe) unsubscribe();
    };
  }, [auth]);

  // Listen to user document in Firestore
  useEffect(() => {
    if (!firebaseUser) {
      return;
    }

    const userDocRef = doc(firestore, 'users', firebaseUser.uid);
    
    // Use onSnapshot for real-time updates and offline support.
    //
    // No includeMetadataChanges: `docSnap.metadata` is never read here, and the flag
    // doubled every write into a pending + acknowledged snapshot. This hook is mounted
    // SEVEN times on /dashboard/whatsapp (layout, QuickCreateContext, sidebar, header,
    // notifications dropdown, bottom nav, the page itself), and each snapshot runs a
    // synchronous JSON.stringify + localStorage.setItem on the main thread — so the
    // 2-minute presence heartbeat was costing 14 of those, twice over.
    const unsubscribe = onSnapshot(
      userDocRef,
      (docSnap) => {
        meterSnapshot('users-self', docSnap);
        if (docSnap.exists()) {
          const userData = docSnap.data() as User;
          const merged = {
            ...firebaseUser,
            ...userData,
            name: userData.name || firebaseUser.displayName || '',
            email: userData.email || firebaseUser.email || '',
          } as FirebaseUser & Partial<User>;
          setUser(merged);
          writeCachedUser(merged);
        } else {
          const fallback = {
            ...firebaseUser,
            name: firebaseUser.displayName || '',
            email: firebaseUser.email || '',
            role: 'client',
          } as any;
          setUser(fallback);
          writeCachedUser(fallback);
        }
        setLoading(false);
      },
      (error) => {
        // معالجة أخطاء الاتصال بشكل صامت
        if (error?.code === 'unavailable' || error?.message?.includes('offline')) {
          console.warn('Firestore offline, keeping last known profile');
        } else {
          console.error('Error fetching user data from Firestore:', error);
        }

        // Fresh login over a deleted Firestore cache: no profile is known and none can load in this
        // page any more, so the dashboard would sit on its skeleton with an empty menu. Reload once.
        if (isFirestoreCacheLost(error) && !readCachedUser()) reloadForLostCache();

        // NEVER downgrade the role here.
        //
        // This handler used to hard-set role:'client' on ANY listener error. A transient Firestore
        // failure (notably the RESOURCE_EXHAUSTED quota outage) therefore demoted every logged-in
        // moderator to a client mid-session: the inbox rejected them, they reloaded, and the reload
        // re-attached four limit()-ed conversation listeners — thousands of reads per eviction,
        // against the very quota that was already exhausted. The outage fed itself.
        //
        // A read failure tells us nothing about who this user is, so keep what we already know:
        // current state first, then the localStorage profile, and only as a last resort a bare Auth
        // identity with NO role — unknown, which callers gate on, rather than a wrong role.
        setUser((prev) => {
          if (prev) return prev;
          const cached = readCachedUser();
          if (cached && cached.uid === firebaseUser.uid) return cached;
          return {
            ...firebaseUser,
            name: firebaseUser.displayName || '',
            email: firebaseUser.email || '',
          } as FirebaseUser & Partial<User>;
        });
        setLoading(false);
      }
    );

    return () => unsubscribe();
  }, [firebaseUser, firestore]);

  return { user, loading };
}
