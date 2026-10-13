// Read-only check: is Messenger being distributed like WhatsApp? (Oct-2026)
//   npx tsx scripts/messenger-distribution-check.mts [brandId=makkah-store]
// Prints the newest Messenger conversations of the brand with their owner/coverage, today's
// distribution counter for the brand, and who is eligible right now (same filters as
// readAssignmentRoster: active moderator, not trainee, on the current shift, heartbeat < 5 min,
// allowed on the brand, in the brand's «whoReplies» list when it has one). Writes nothing.
import nextEnv from '@next/env';
nextEnv.loadEnvConfig(process.cwd(), false, { info: () => {}, error: console.error });
import { cert, initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

const t = (k: string) => (process.env[k] || '').trim();
const brand = process.argv[2] || 'makkah-store';

if (!getApps().length) {
  initializeApp({
    credential: cert({
      projectId: t('FIREBASE_PROJECT_ID'),
      clientEmail: t('FIREBASE_CLIENT_EMAIL'),
      privateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n').replace(/^["']|["']$/g, ''),
    }),
  });
}
const db = getFirestore();
const cairo = (ms: number) => new Date(ms).toLocaleString('en-GB', { timeZone: 'Africa/Cairo', hour12: false });

const convs = await db.collection('messenger_conversations').orderBy('lastMessageAt', 'desc').limit(25).get();
console.log(`\n— newest Messenger conversations (brand ${brand}) —`);
for (const d of convs.docs) {
  const c = d.data();
  if ((c.brandId || 'cveeez') !== brand) continue;
  console.log(
    cairo(c.lastMessageAt?.toMillis?.() || 0).padEnd(21),
    String(c.clientName || '(no name)').slice(0, 18).padEnd(19),
    `owner=${c.assignedModeratorName || c.assignedModerator || '—'}`.padEnd(26),
    c.needsCoverage ? 'needsCoverage ' : '',
    c.lastMessageDirection || '',
  );
}

const state = (await db.collection('distribution_state').doc(brand).get()).data();
console.log(`\n— distribution_state/${brand} —\n`, state ? JSON.stringify({ ymd: state.ymd, counts: state.counts }) : '(none)');

const reg = (await db.collection('gateway_brands').doc(brand).get()).data();
console.log(`\n— gateway_brands/${brand} — status=${reg?.status ?? '(unset)'} whoReplies=${Array.isArray(reg?.whoReplies) ? reg!.whoReplies.length + ' uids' : 'everyone'}`);

const settings = (await db.collection('whatsapp_settings').doc('distribution').get()).data();
console.log('distributionEnabled =', settings?.distributionEnabled);

const now = Date.now();
// Current shift slot — same rule as src/lib/shift-slot.ts (per-day overrides not applied here).
const cfg = (await db.collection('shift_settings').doc('config').get()).data() || {};
const parts = new Intl.DateTimeFormat('en-US', { timeZone: cfg.timezone || 'Africa/Cairo', hour: '2-digit', hourCycle: 'h23', weekday: 'long' }).formatToParts(new Date(now));
const hour = Number(parts.find((p) => p.type === 'hour')!.value);
let day = parts.find((p) => p.type === 'weekday')!.value.toLowerCase();
let shift: string | null = null;
for (const name of ['morning', 'evening', 'night']) {
  const b = cfg[name];
  if (!b) continue;
  const overnight = b.endHour < b.startHour;
  if (overnight ? hour >= b.startHour || hour < b.endHour : hour >= b.startHour && hour < b.endHour) {
    shift = name;
    if (overnight && hour < b.endHour) {
      const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
      day = days[(days.indexOf(day) + 6) % 7];
    }
    break;
  }
}
console.log(`\n— shift now: ${day} ${shift ?? '(no shift)'} (hour ${hour}) · bounds ${JSON.stringify({ morning: cfg.morning, evening: cfg.evening, night: cfg.night })}`);
const [users, presence] = await Promise.all([
  db.collection('users').where('isActive', '==', true).where('role', '==', 'moderator').get(),
  db.collection('moderator_presence').where('lastHeartbeatAt', '>', Timestamp.fromMillis(now - 5 * 60_000)).get(),
]);
const live = new Set(presence.docs.map((d) => d.id));
console.log(`\n— moderators (active=${users.size}, heartbeat<5min=${live.size}) —`);
for (const d of users.docs) {
  const u = d.data();
  const brands: string[] = Array.isArray(u.allowedBrands) ? u.allowedBrands : [];
  const brandOk = brands.length === 0 || brands.includes(brand);
  const policyOk = !Array.isArray(reg?.whoReplies) || reg!.whoReplies.includes(d.id);
  console.log(
    String(u.name || d.id).slice(0, 20).padEnd(21),
    `brand=${brandOk ? 'yes' : 'no '}`,
    `whoReplies=${policyOk ? 'yes' : 'no '}`,
    `live=${live.has(d.id) ? 'yes' : 'no '}`,
    `trainee=${u.isTrainee ? 'yes' : 'no'}`,
    `onShiftNow=${shift && u.shiftSchedule?.[day]?.[shift] === true ? 'yes' : 'no '}`,
    `→ eligible=${brandOk && policyOk && live.has(d.id) && !u.isTrainee && shift && u.shiftSchedule?.[day]?.[shift] === true ? 'YES' : 'no'}`,
  );
}
process.exit(0);
