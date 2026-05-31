// Server-only. Shift-start check-in for moderators.
//
// At each shift start, ping every scheduled moderator on WhatsApp:
//   "{greeting} يا {name} 🌟 — شيفت {shift} بدأ، جاهز تبدأ؟"  + 2 quick-reply buttons:
//     • هدخل دلوقتي  → records readiness (and, crucially, the inbound tap OPENS the
//       moderator's 24h window so every later team alert that shift is free-form/free)
//     • إجازة النهاردة → records a day-off + notifies admins and the rest of the shift.
//
// Because a shift-start ping is business-initiated while the window is usually
// CLOSED, it needs an approved Meta utility template (WHATSAPP_SHIFT_CHECKIN_TEMPLATE)
// with body {{1}} {{2}} + 2 quick-reply buttons. An FCM nudge is always sent too.
import { getDb, Timestamp } from './db';
import { getShiftConfig, getCurrentShiftSlot, getOnShiftModerators } from '@/lib/shift-service';
import { SHIFT_LABELS_AR } from '@/lib/shift-types';
import { sendTeamAlert, getTeamUser } from './team-alerts';
import { safeNormalizePhone, samePhoneNumber } from '@/lib/phone';
import { sendPushToUsers } from '@/lib/push-fcm';

// Only ping within the first 90 minutes of a shift start, so a cron run that
// first fires mid-shift doesn't ping people hours in. Dedup (one doc per
// uid+shift+day) guarantees a single ping regardless of cron cadence.
const CHECKIN_WINDOW_MIN = 90;

async function sendShiftCheckinMessage(
  phone: string,
  name: string,
  greeting: string,
  shiftLabel: string,
  readyId: string,
  offId: string
): Promise<void> {
  const bodyText = `${greeting} يا ${name} 🌟\nشيفت ${shiftLabel} بدأ — جاهز تبدأ؟`;
  const buttons = [
    { id: readyId, title: 'هدخل دلوقتي' },
    { id: offId, title: 'إجازة النهاردة' },
  ];
  const templateName = process.env.WHATSAPP_SHIFT_CHECKIN_TEMPLATE;
  await sendTeamAlert({
    phone,
    bodyText,
    buttons,
    template: templateName
      ? {
          name: templateName,
          lang: process.env.WHATSAPP_SHIFT_CHECKIN_TEMPLATE_LANG || 'ar',
          bodyParams: [`${greeting} يا ${name}`, shiftLabel],
        }
      : undefined,
  });
}

/**
 * Send the shift check-in to every scheduled moderator for the current shift,
 * once per moderator per shift per day. Called by the shift-checkin cron.
 */
export async function runShiftCheckin(): Promise<{ sent: number; shift: string | null; scheduled: number }> {
  const config = await getShiftConfig();
  const slot = getCurrentShiftSlot(config);
  if (!slot.shift) return { sent: 0, shift: null, scheduled: 0 };

  const tz = config.timezone || 'Africa/Cairo';
  const [hStr, mStr] = new Date()
    .toLocaleString('en-US', { timeZone: tz, hour: 'numeric', minute: 'numeric', hour12: false })
    .split(':');
  const minutesSinceStart = (Number(hStr) - config[slot.shift].startHour) * 60 + Number(mStr);
  if (minutesSinceStart < 0 || minutesSinceStart > CHECKIN_WINDOW_MIN) {
    return { sent: 0, shift: slot.shift, scheduled: 0 };
  }

  const dateKey = new Date().toLocaleDateString('en-CA', { timeZone: tz }); // YYYY-MM-DD
  const mods = await getOnShiftModerators(slot.day, slot.shift);
  const greeting = slot.shift === 'morning' ? 'صباح الخير' : 'مساء الخير';
  const shiftLabel = SHIFT_LABELS_AR[slot.shift];

  const db = getDb();
  let sent = 0;
  for (const uid of mods) {
    const docId = `${dateKey}_${slot.shift}_${uid}`;
    const ref = db.collection('shift_checkins').doc(docId);
    if ((await ref.get()).exists) continue; // already pinged this shift today

    const u = await getTeamUser(uid);
    // Write the record first so a send failure never causes a re-ping next run.
    await ref.set({ uid, date: dateKey, shift: slot.shift, status: 'pending', sentAt: Timestamp.now() });

    if (u?.phone) {
      try {
        await sendShiftCheckinMessage(u.phone, u.name, greeting, shiftLabel, `shift_ready_${docId}`, `shift_off_${docId}`);
        sent++;
      } catch (e) {
        console.error(`[shift-checkin] send failed for ${uid}:`, e);
      }
    }

    // FCM nudge regardless (covers closed window / missing phone / no template yet).
    await sendPushToUsers({
      userIds: [uid],
      title: '🕐 شيفتك بدأ',
      body: `${shiftLabel} — جاهز تبدأ؟`,
      event: 'moderator_late',
      link: '/dashboard',
    });
  }

  return { sent, shift: slot.shift, scheduled: mods.length };
}

/** Notify admins + the rest of the current shift that a moderator took a day off. */
async function notifyDayOff(offUid: string | undefined, modName?: string): Promise<void> {
  const db = getDb();

  let otherMods: string[] = [];
  try {
    const config = await getShiftConfig();
    const slot = getCurrentShiftSlot(config);
    if (slot.shift) {
      otherMods = (await getOnShiftModerators(slot.day, slot.shift)).filter((u) => u !== offUid);
    }
  } catch {
    /* non-fatal */
  }

  const admins: string[] = [];
  try {
    const snap = await db.collection('users').where('role', '==', 'admin').get();
    snap.forEach((d) => {
      const a = (d.data().uid as string) || d.id;
      if (a && a !== offUid) admins.push(a);
    });
  } catch {
    /* non-fatal */
  }

  const targets = [...new Set([...otherMods, ...admins])];
  if (targets.length === 0) return;

  const msg = `📅 ${modName || 'أحد المودريتورز'} أخد إجازة النهاردة — الشيفت محتاج تغطية.`;

  // WhatsApp (deduped by normalized phone).
  const seenPhones = new Set<string>();
  for (const t of targets) {
    const u = await getTeamUser(t);
    const norm = safeNormalizePhone(u?.phone);
    if (norm && !seenPhones.has(norm)) {
      seenPhones.add(norm);
      await sendTeamAlert({ phone: u?.phone, bodyText: msg });
    }
  }

  // FCM safety net (covers admins/mods without a phone or with a closed window).
  await sendPushToUsers({
    userIds: targets,
    includeAdmins: true,
    title: '📅 إجازة في الشيفت',
    body: msg,
    event: 'moderator_coverage_gap',
    link: '/dashboard/shifts',
  });
}

/**
 * Handle a moderator tapping هدخل دلوقتي / إجازة النهاردة (free-form button_reply id
 * OR template quick-reply payload). Returns true when it was a shift button (so the
 * webhook skips the client AI pipeline).
 */
export async function handleShiftCheckinButton(payloadOrId: string, senderWaId?: string): Promise<boolean> {
  const m = payloadOrId.match(/^shift_(ready|off)_(.+)$/);
  if (!m) return false;
  const action = m[1] as 'ready' | 'off';
  const docId = m[2]; // `${date}_${shift}_${uid}`
  const parts = docId.split('_');
  const uid = parts.length >= 3 ? parts.slice(2).join('_') : undefined;

  const db = getDb();
  const ref = db.collection('shift_checkins').doc(docId);

  // Verify the sender is the moderator the check-in was sent to.
  if (uid && senderWaId) {
    const u = await getTeamUser(uid);
    if (u?.phone && !samePhoneNumber(u.phone, senderWaId)) {
      console.warn(`[shift-checkin] sender ${senderWaId} is not moderator ${uid}; ignoring`);
      return true;
    }
  }

  const now = Timestamp.now();

  if (action === 'ready') {
    await ref.set({ status: 'ready', respondedAt: now }, { merge: true });
    if (senderWaId) await sendTeamAlert({ phone: senderWaId, bodyText: 'تمام! ✅ الشيفت بدأ، بالتوفيق 💪' });
    return true;
  }

  // off → record + notify admins and the rest of the shift
  await ref.set({ status: 'off', respondedAt: now }, { merge: true });
  const modName = uid ? (await getTeamUser(uid))?.name : undefined;
  await notifyDayOff(uid, modName);
  if (senderWaId) await sendTeamAlert({ phone: senderWaId, bodyText: 'تم تسجيل إجازتك النهاردة ✅. يوم سعيد!' });
  return true;
}
