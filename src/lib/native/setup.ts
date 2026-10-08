'use client';

import { Capacitor } from '@capacitor/core';
import { App, type BackButtonListenerEvent } from '@capacitor/app';
import { StatusBar, Style } from '@capacitor/status-bar';
import { SplashScreen } from '@capacitor/splash-screen';

let setupDone = false;

type BackHandler = () => boolean | Promise<boolean>;
const backStack: BackHandler[] = [];

export function pushBackHandler(handler: BackHandler): () => void {
  backStack.push(handler);
  return () => {
    const i = backStack.lastIndexOf(handler);
    if (i >= 0) backStack.splice(i, 1);
  };
}

export async function setupNative(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  if (setupDone) return;
  setupDone = true;

  // Status bar: dark theme matching app
  try {
    await StatusBar.setStyle({ style: Style.Dark });
    await StatusBar.setBackgroundColor({ color: '#020617' });
    await StatusBar.setOverlaysWebView({ overlay: false });
  } catch (err) {
    console.warn('[native] status bar setup failed', err);
  }

  // Hide splash after setup
  try {
    await SplashScreen.hide({ fadeOutDuration: 300 });
  } catch (err) {
    console.warn('[native] splash hide failed', err);
  }

  // Android back button: run top-most handler, exit only if stack empty + at root
  App.addListener('backButton', async (event: BackButtonListenerEvent) => {
    for (let i = backStack.length - 1; i >= 0; i--) {
      const handler = backStack[i];
      try {
        const handled = await handler();
        if (handled) return;
      } catch (err) {
        console.warn('[native] back handler error', err);
      }
    }

    if (event.canGoBack) {
      window.history.back();
    } else {
      App.exitApp();
    }
  });
}
