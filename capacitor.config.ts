import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'net.cveeez.whatsapp',
  appName: 'cveeez',
  webDir: 'public',
  server: {
    // Moved to the VPS on 2026-09-15 (deploy/vps/CUTOVER.md). The old host is
    // kept in allowNavigation so an APK built before the move keeps working
    // through Vercel's redirect once phase 3 turns it into one.
    url: 'https://dash.cveeez.net',
    cleartext: false,
    androidScheme: 'https',
    allowNavigation: [
      'dash.cveeez.net',
      'cveeez-dashboard.vercel.app',
      '*.vercel.app',
      '*.firebaseapp.com',
      '*.googleapis.com',
      'graph.facebook.com',
      'lookaside.fbsbx.com',
      'mmg.whatsapp.net',
    ],
  },
  android: {
    backgroundColor: '#000000',
    allowMixedContent: false,
    webContentsDebuggingEnabled: false,
  },
  plugins: {
    PushNotifications: {
      presentationOptions: ['badge', 'sound', 'alert'],
    },
    SplashScreen: {
      launchShowDuration: 800,
      launchAutoHide: true,
      backgroundColor: '#000000',
      androidSplashResourceName: 'splash',
      androidScaleType: 'CENTER_CROP',
      showSpinner: false,
    },
    FirebaseAuthentication: {
      // Use native Android Firebase Auth (persists in Android Keystore — bulletproof)
      // Auto-syncs with JS SDK so Firestore queries continue to work
      skipNativeAuth: false,
      providers: ['password.provider'],
    },
  },
};

export default config;
