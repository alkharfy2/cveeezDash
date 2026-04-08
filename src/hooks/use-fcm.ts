'use client';

import { useEffect, useState, useCallback, useRef } from 'react';
import { useFirebaseApp, useUser, useFirestore } from '@/firebase';
import {
  initializeFCM,
  setupForegroundMessageListener,
  requestNotificationPermission,
  hasNotificationPermission,
  getNotificationPermissionStatus,
  deleteFCMToken,
} from '@/lib/fcm-service';
import { useToast } from './use-toast';

interface UseFCMReturn {
  isSupported: boolean;
  hasPermission: boolean;
  token: string | null;
  isLoading: boolean;
  error: string | null;
  permissionStatus: {
    supported: boolean;
    permission: NotificationPermission | null;
    message: string;
  };
  requestPermission: () => Promise<boolean>;
  disableNotifications: () => Promise<boolean>;
}

export function useFCM(): UseFCMReturn {
  const firebaseApp = useFirebaseApp();
  const firestore = useFirestore();
  const { user } = useUser();
  const { toast } = useToast();

  const [isSupported, setIsSupported] = useState(false);
  const [hasPermission, setHasPermission] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [permissionStatus, setPermissionStatus] = useState(() =>
    getNotificationPermissionStatus()
  );

  // Track user.uid to avoid re-running on user object reference changes
  const userId = user?.uid;
  const initializedRef = useRef(false);

  // Initialize FCM when user is logged in
  useEffect(() => {
    // Reset when user changes (different uid)
    if (!userId) {
      initializedRef.current = false;
      setIsLoading(false);
      return;
    }

    // Prevent re-initialization (user object reference changes on Firestore snapshot)
    if (initializedRef.current) {
      return;
    }

    const initialize = async () => {
      if (!firebaseApp || !firestore) {
        setIsLoading(false);
        return;
      }

      try {
        setIsLoading(true);
        setError(null);

        // Check if browser supports notifications
        const supported = 'Notification' in window;
        setIsSupported(supported);

        if (!supported) {
          setError('المتصفح لا يدعم الإشعارات');
          setIsLoading(false);
          return;
        }

        // Check current permission
        const permission = hasNotificationPermission();
        setHasPermission(permission);

        // If permission granted, initialize FCM
        if (permission) {
          const fcmToken = await initializeFCM(firebaseApp, firestore, userId);
          setToken(fcmToken);

          if (fcmToken) {
            console.log('FCM initialized successfully');
          }
        }

        // Update permission status
        setPermissionStatus(getNotificationPermissionStatus());
        initializedRef.current = true;
      } catch (err: any) {
        console.error('Error initializing FCM:', err);
        setError(err.message || 'فشل تفعيل الإشعارات');
      } finally {
        setIsLoading(false);
      }
    };

    initialize();
  }, [userId, firebaseApp, firestore]);

  // Setup foreground message listener
  useEffect(() => {
    if (!firebaseApp || !hasPermission || !token) {
      return;
    }

    const unsubscribe = setupForegroundMessageListener(firebaseApp, (payload) => {
      // Show toast notification
      if (payload.notification) {
        toast({
          title: payload.notification.title || 'إشعار جديد',
          description: payload.notification.body || '',
        });
      }

      // Refresh notifications list (you can add custom logic here)
      console.log('New notification received:', payload);
    });

    return () => {
      if (unsubscribe) {
        unsubscribe();
      }
    };
  }, [firebaseApp, hasPermission, token, toast]);

  // Request notification permission
  const requestPermission = useCallback(async (): Promise<boolean> => {
    if (!userId || !firebaseApp || !firestore) {
      toast({
        variant: 'destructive',
        title: 'خطأ',
        description: 'يجب تسجيل الدخول أولاً',
      });
      return false;
    }

    try {
      setIsLoading(true);
      setError(null);

      const permission = await requestNotificationPermission();

      if (permission === 'granted') {
        setHasPermission(true);

        // Initialize FCM and get token
        const fcmToken = await initializeFCM(firebaseApp, firestore, userId);
        setToken(fcmToken);
        initializedRef.current = true;

        if (fcmToken) {
          toast({
            title: 'تم بنجاح',
            description: 'تم تفعيل الإشعارات بنجاح',
          });
          setPermissionStatus(getNotificationPermissionStatus());
          return true;
        } else {
          throw new Error('فشل الحصول على Token');
        }
      } else if (permission === 'denied') {
        setError('تم رفض الإشعارات. يرجى تفعيلها من إعدادات المتصفح');
        toast({
          variant: 'destructive',
          title: 'تم الرفض',
          description: 'يرجى تفعيل الإشعارات من إعدادات المتصفح',
        });
        setPermissionStatus(getNotificationPermissionStatus());
        return false;
      } else {
        setError('لم يتم تفعيل الإشعارات');
        return false;
      }
    } catch (err: any) {
      console.error('Error requesting permission:', err);
      setError(err.message || 'فشل تفعيل الإشعارات');
      toast({
        variant: 'destructive',
        title: 'خطأ',
        description: err.message || 'فشل تفعيل الإشعارات',
      });
      return false;
    } finally {
      setIsLoading(false);
    }
  }, [userId, firebaseApp, firestore, toast]);

  // Disable notifications
  const disableNotifications = useCallback(async (): Promise<boolean> => {
    if (!userId || !firestore) {
      return false;
    }

    try {
      setIsLoading(true);

      const success = await deleteFCMToken(firestore, userId);

      if (success) {
        setToken(null);
        setHasPermission(false);
        // Allow re-initialization if user enables again
        initializedRef.current = false;
        toast({
          title: 'تم',
          description: 'تم تعطيل الإشعارات',
        });
        return true;
      }

      return false;
    } catch (err: any) {
      console.error('Error disabling notifications:', err);
      toast({
        variant: 'destructive',
        title: 'خطأ',
        description: 'فشل تعطيل الإشعارات',
      });
      return false;
    } finally {
      setIsLoading(false);
    }
  }, [userId, firestore, toast]);

  return {
    isSupported,
    hasPermission,
    token,
    isLoading,
    error,
    permissionStatus,
    requestPermission,
    disableNotifications,
  };
}
