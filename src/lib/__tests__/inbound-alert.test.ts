/**
 * الصوت العالي بيرنّ لمين؟ — ومنين الإشعار بيروح لأنهي قناة أندرويد.
 *
 * Run: npx tsx src/lib/__tests__/inbound-alert.test.ts
 */

import assert from 'node:assert';
import { detectInboundAlert, shouldSoundAlert } from '../whatsapp/inbound-alert';
import { androidNotificationFor, isLoudEvent, shouldRingLoud, URGENT_CHANNEL_ID, URGENT_SOUND_NAME } from '../push-channel';

let passed = 0;
function ok(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

const ME = { uid: 'me', role: 'moderator' };
const BOSS = { uid: 'boss', role: 'admin' };

console.log('\nالصوت العالي في المتصفح');

ok('رسالة جديدة على محادثتي → يرنّ', () => {
  assert.strictEqual(shouldSoundAlert({ assignedModerator: 'me' }, ME, 'cveeez', 0, 1), true);
});

ok('محادثة زميلي → ساكت (حتى لو الريد كاونت زاد)', () => {
  assert.strictEqual(shouldSoundAlert({ assignedModerator: 'other' }, ME, 'cveeez', 2, 3), false);
});

ok('محادثة بلا صاحب → يرنّ عشان حد يلقطها', () => {
  assert.strictEqual(shouldSoundAlert({}, ME, 'cveeez', 0, 1), true);
});

ok('محادثة الـAI → يرنّ', () => {
  assert.strictEqual(shouldSoundAlert({ assignedModerator: 'AI' }, ME, 'cveeez', 0, 1), true);
});

ok('الأدمن: محادثة مودريتور تاني → ساكت (بيشوفها لكن مش بتاعته)', () => {
  assert.strictEqual(shouldSoundAlert({ assignedModerator: 'other' }, BOSS, 'cveeez', 0, 1), false);
});

ok('العدّاد ما زادش (قرا أو ثبت) → ساكت', () => {
  assert.strictEqual(shouldSoundAlert({ assignedModerator: 'me' }, ME, 'cveeez', 3, 3), false);
  assert.strictEqual(shouldSoundAlert({ assignedModerator: 'me' }, ME, 'cveeez', 3, 0), false);
});

ok('محادثة مقفولة على صاحبها بعد بيع → تتبع المالك مش التعيين', () => {
  assert.strictEqual(shouldSoundAlert({ assignedModerator: 'me', ownerLocked: true, ownerModerator: 'other' }, ME, 'cveeez', 0, 1), false);
  assert.strictEqual(shouldSoundAlert({ assignedModerator: 'other', ownerLocked: true, ownerModerator: 'me' }, ME, 'cveeez', 0, 1), true);
});

ok('مودريتور محصور على براند تاني → ساكت حتى لو المحادثة بلا صاحب', () => {
  const scoped = { uid: 'me', role: 'moderator', allowedBrands: ['promptmaster'] };
  assert.strictEqual(shouldSoundAlert({}, scoped, 'cveeez', 0, 1), false);
});

console.log('\nاكتشاف الرسالة الجديدة من الـsnapshot');

const NOW = 1_800_000_000_000;
const fresh = { seconds: NOW / 1000 - 5 };
const stale = { seconds: NOW / 1000 - 600 };
type Doc = { id: string; data(): Record<string, unknown> };
const mk = (id: string, data: Record<string, unknown>): Doc => ({ id, data: () => data });
const snapOf = (docs: Doc[], changes: ['added' | 'modified' | 'removed', Doc][], fromCache = false) => ({
  metadata: { fromCache },
  docs,
  docChanges: () => changes.map(([type, doc]) => ({ type, doc })),
});

ok('أول snapshot = خط أساس بس، ساكت حتى لو فيه unread', () => {
  const d = mk('a', { assignedModerator: 'me', unreadCount: 4, lastMessageAt: fresh });
  const r = detectInboundAlert(snapOf([d], [['added', d]]), null, ME, 'cveeez', NOW);
  assert.strictEqual(r.alert, false);
  assert.strictEqual(r.seen.get('a'), 4);
});

ok('محادثة جديدة بتدخل بـunread=1 ورسالتها لسه طازة → يرنّ', () => {
  const d = mk('a', { assignedModerator: 'me', unreadCount: 1, lastMessageAt: fresh });
  assert.strictEqual(detectInboundAlert(snapOf([d], [['added', d]]), new Map(), ME, 'cveeez', NOW).alert, true);
});

ok('🔴 محادثة دخلت نافذة الـ50 بـunread قديم (رسالتها من 10 دقايق) → ساكت', () => {
  const d = mk('a', { assignedModerator: 'me', unreadCount: 6, lastMessageAt: stale });
  assert.strictEqual(detectInboundAlert(snapOf([d], [['added', d]]), new Map(), ME, 'cveeez', NOW).alert, false);
});

ok('الـunread زاد من 2 لـ3 على محادثتي → يرنّ', () => {
  const d = mk('a', { assignedModerator: 'me', unreadCount: 3, lastMessageAt: fresh });
  assert.strictEqual(detectInboundAlert(snapOf([d], [['modified', d]]), new Map([['a', 2]]), ME, 'cveeez', NOW).alert, true);
});

ok('عدّلت المحادثة من غير ما الـunread يزيد (حد قرا/رد) → ساكت', () => {
  const d = mk('a', { assignedModerator: 'me', unreadCount: 2, lastMessageAt: fresh });
  assert.strictEqual(detectInboundAlert(snapOf([d], [['modified', d]]), new Map([['a', 2]]), ME, 'cveeez', NOW).alert, false);
});

ok('snapshot من الكاش (رجوع اتصال) → ساكت ويحدّث الأساس', () => {
  const d = mk('a', { assignedModerator: 'me', unreadCount: 3, lastMessageAt: fresh });
  const r = detectInboundAlert(snapOf([d], [['modified', d]], true), new Map([['a', 2]]), ME, 'cveeez', NOW);
  assert.strictEqual(r.alert, false);
  assert.strictEqual(r.seen.get('a'), 3);
});

ok('رسالة طازة على محادثة زميلي → ساكت', () => {
  const d = mk('a', { assignedModerator: 'other', unreadCount: 1, lastMessageAt: fresh });
  assert.strictEqual(detectInboundAlert(snapOf([d], [['added', d]]), new Map(), ME, 'cveeez', NOW).alert, false);
});

ok('محادثة خرجت من النافذة (removed) → ساكت', () => {
  const d = mk('a', { assignedModerator: 'me', unreadCount: 0, lastMessageAt: fresh });
  assert.strictEqual(detectInboundAlert(snapOf([], [['removed', d]]), new Map([['a', 3]]), ME, 'cveeez', NOW).alert, false);
});

console.log('\nقناة الأندرويد');

ok('كل أحداث الواتساب = صوت عالي، والمهام لأ', () => {
  assert.strictEqual(isLoudEvent('whatsapp_message'), true);
  assert.strictEqual(isLoudEvent('whatsapp_escalation'), true);
  assert.strictEqual(isLoudEvent('task_assigned'), false);
  assert.strictEqual(isLoudEvent(undefined), false);
});

ok('جهاز بلغ عن القناة الجديدة → القناة العالية + الصوت', () => {
  const a = androidNotificationFor('whatsapp_message', URGENT_CHANNEL_ID);
  assert.strictEqual(a.channelId, URGENT_CHANNEL_ID);
  assert.strictEqual(a.sound, URGENT_SOUND_NAME);
});

ok('🔴 جهاز على APK قديم (مفيش alertChannel) → القناة القديمة، مش قناة مش موجودة عنده', () => {
  const a = androidNotificationFor('whatsapp_message', undefined);
  assert.strictEqual(a.channelId, 'whatsapp_messages');
  assert.strictEqual(a.sound, 'default');
});

ok('نسخة الأدمن من رسالة عميل روتينية → القناة العادية (مش صوت عالي على كل رسالة في الشركة)', () => {
  const a = androidNotificationFor('whatsapp_message', URGENT_CHANNEL_ID, 'admin');
  assert.strictEqual(a.channelId, 'whatsapp_messages');
});

ok('الأدمن لسه بيسمع الصوت العالي في التصعيد وطلب التدخّل البشري', () => {
  assert.strictEqual(androidNotificationFor('whatsapp_escalation', URGENT_CHANNEL_ID, 'admin').channelId, URGENT_CHANNEL_ID);
  assert.strictEqual(androidNotificationFor('whatsapp_low_confidence', URGENT_CHANNEL_ID, 'admin').channelId, URGENT_CHANNEL_ID);
  assert.strictEqual(shouldRingLoud('whatsapp_message', 'direct'), true);
  assert.strictEqual(shouldRingLoud('whatsapp_message', 'admin'), false);
  assert.strictEqual(shouldRingLoud('task_assigned', 'direct'), false);
});

ok('المهام بتفضل على قناة المهام حتى على جهاز جديد', () => {
  assert.strictEqual(androidNotificationFor('task_assigned', URGENT_CHANNEL_ID).channelId, 'tasks');
});

console.log(`\n${passed} passed`);
