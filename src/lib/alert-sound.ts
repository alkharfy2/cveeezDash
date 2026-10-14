'use client';

// The loud 2-second «customer is waiting» alert, played from the dashboard (browser tab or the
// Capacitor WebView while the app is open). The old `/notification.mp3` was a ~50 ms silent
// placeholder at 50% volume; this is a real file (`scripts/make-alert-sound.mjs`) at full volume.
//
// Browsers refuse `audio.play()` until the user has interacted with the page once, so
// `installAlertSoundUnlock()` (mounted in the dashboard layout) primes the element on the first
// click/tap/key. After that it can play from a background tab. A tab the browser has frozen or
// discarded can't play anything — only the native app's push (FCM channel) covers a closed app.

const SRC = '/sounds/new-message.wav';
const STORAGE_KEY = 'cveeez.alertSound';
/** One alert covers a burst of messages, and de-dupes the Firestore listener against the app push. */
const MIN_GAP_MS = 2500;

let audio: HTMLAudioElement | null = null;
let lastPlayedAt = 0;

function element(): HTMLAudioElement | null {
  if (typeof window === 'undefined') return null;
  if (!audio) {
    audio = new Audio(SRC);
    audio.preload = 'auto';
    audio.volume = 1;
  }
  return audio;
}

/** Per-device switch (a moderator who mutes the tab shouldn't mute anyone else). On unless set to 'off'. */
export function isAlertSoundEnabled(): boolean {
  try { return window.localStorage.getItem(STORAGE_KEY) !== 'off'; } catch { return true; }
}

export function setAlertSoundEnabled(on: boolean): void {
  try { window.localStorage.setItem(STORAGE_KEY, on ? 'on' : 'off'); } catch { /* private mode — stays on */ }
}

/** Has the user clicked/typed on this page yet? Without that the browser will block the sound. */
export function isAlertSoundUnlocked(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation;
  return ua ? ua.hasBeenActive : true;
}

/**
 * Plays the alert. Resolves true when the browser actually started it, false when it was skipped
 * (muted on this device, inside the burst window) or blocked (no user interaction yet).
 * `force` is for the "test the sound" button: ignores the mute switch and the burst window.
 */
export async function playAlertSound(opts: { force?: boolean } = {}): Promise<boolean> {
  const a = element();
  if (!a) return false;
  if (!opts.force) {
    if (!isAlertSoundEnabled()) return false;
    if (Date.now() - lastPlayedAt < MIN_GAP_MS) return false;
  }
  try {
    a.muted = false;
    a.volume = 1;
    a.currentTime = 0;
    await a.play();
    lastPlayedAt = Date.now();
    return true;
  } catch {
    return false;
  }
}

/** Primes the audio element on the first user gesture so later alerts are allowed to play. */
export function installAlertSoundUnlock(): () => void {
  if (typeof window === 'undefined') return () => {};
  const events = ['pointerdown', 'keydown', 'touchstart'] as const;
  const unlock = () => {
    cleanup();
    const a = element();
    if (!a) return;
    a.muted = true;
    a.play()
      .then(() => { a.pause(); a.currentTime = 0; })
      .catch(() => { /* still blocked — the next gesture can't help either, nothing to do */ })
      .finally(() => { a.muted = false; });
  };
  const cleanup = () => events.forEach((e) => window.removeEventListener(e, unlock, true));
  events.forEach((e) => window.addEventListener(e, unlock, { capture: true, passive: true }));
  element(); // start downloading the file now so the first alert isn't late
  return cleanup;
}
