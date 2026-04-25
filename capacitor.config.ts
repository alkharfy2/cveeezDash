import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'net.cveeez.whatsapp',
  appName: 'cveeez',
  webDir: 'public',
  server: {
    url: 'https://cveeez-dashboard.vercel.app',
    cleartext: false,
    androidScheme: 'https',
    allowNavigation: [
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
      launchShowDuration: 2000,
      launchAutoHide: true,
      backgroundColor: '#000000',
      androidSplashResourceName: 'splash',
      androidScaleType: 'CENTER_CROP',
      showSpinner: false,
    },
  },
};

export default config;
