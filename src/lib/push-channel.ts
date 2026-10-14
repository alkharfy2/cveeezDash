// Which Android notification channel a push goes to.
//
// A channel's sound/importance is frozen on the phone the first time it is created, so the loud
// 2-second WhatsApp alert is a NEW channel (`whatsapp_urgent`, created natively in MainActivity with
// the bundled `new_message_alert` sound) — not an edit of `whatsapp_messages`. Phones still running
// an APK from before that channel existed would fall back to Android's silent-ish "Miscellaneous"
// channel if we pointed them at an id they don't have, so the app reports `alertChannel` on its
// device doc (see `src/lib/native/push.ts`) and we only use the loud channel for devices that have it.
import type { NotificationEvent } from './notification-prefs';

export const URGENT_CHANNEL_ID = 'whatsapp_urgent';
/** Name of the file in android/app/src/main/res/raw (no extension) — only used by pre-Android-8 phones. */
export const URGENT_SOUND_NAME = 'new_message_alert';

/** Every WhatsApp event is "a customer is waiting" — those get the loud alert. Tasks/payments stay normal. */
export function isLoudEvent(event?: NotificationEvent | string | null): boolean {
  return typeof event === 'string' && event.startsWith('whatsapp_');
}

/**
 * `direct` = the push names this user (their conversation / their escalation).
 * `admin`  = the copy `includeAdmins` adds so an admin can watch the whole company.
 */
export type PushAudience = 'direct' | 'admin';

/**
 * Should this push ring loudly for this audience? The admin copy of a ROUTINE customer message does
 * not: every message in the company would blast the owner's phone for 2 s all day. Admins still get
 * the loud alert for anything a human must act on (escalation, low-confidence AI, assignment), and
 * for their own conversations.
 */
export function shouldRingLoud(event: NotificationEvent | string | undefined, audience: PushAudience): boolean {
  if (!isLoudEvent(event)) return false;
  return audience === 'direct' || event !== 'whatsapp_message';
}

/** The `android.notification` block for one device. */
export function androidNotificationFor(
  event: NotificationEvent | string | undefined,
  deviceAlertChannel: unknown,
  audience: PushAudience = 'direct',
) {
  if (shouldRingLoud(event, audience) && deviceAlertChannel === URGENT_CHANNEL_ID) {
    return {
      channelId: URGENT_CHANNEL_ID,
      sound: URGENT_SOUND_NAME,
      priority: 'max' as const,
      visibility: 'public' as const,
    };
  }
  return { channelId: event?.startsWith('task') ? 'tasks' : 'whatsapp_messages', sound: 'default' };
}
