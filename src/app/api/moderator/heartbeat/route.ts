import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp, FieldValue } from 'firebase-admin/firestore';
import { getShiftConfig, getCurrentShiftSlot } from '@/lib/shift-service';
import { isFirestoreQuotaError, FIRESTORE_QUOTA_MESSAGE } from '@/lib/firestore-errors';
import { businessYmd } from '@/lib/tz';
import { ATTENDANCE_COLLECTION } from '@/lib/attendance/employee-checkin';
import { minuteMarksByDay, PRESENCE_MINUTES_COLLECTION } from '@/lib/attendance/presence-minutes';
import type { WeekSchedule } from '@/lib/shift-types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function getAdmin() {
  if (getApps().length > 0) return getApps()[0];
  const json = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (json) return initializeApp({ credential: cert(JSON.parse(json)) });
  let privateKey = process.env.FIREBASE_PRIVATE_KEY || '';
  if (privateKey.includes('\\n')) privateKey = privateKey.replace(/\\n/g, '\n');
  privateKey = privateKey.replace(/^["']|["']$/g, '');
  return initializeApp({
    credential: cert({
      projectId: process.env.FIREBASE_PROJECT_ID!,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL!,
      privateKey,
    }),
  });
}

interface HeartbeatBody {
  tabVisible: boolean;
  currentPage: string;
  activeConversationId?: string | null;
  /** Client signals offline (e.g. beforeunload via sendBeacon). */
  goingOffline?: boolean;
  /** مفيش أي حركة من المستخدم من ربع ساعة (قرار المالك، أغسطس 2026). */
  idle?: boolean;
  /**
   * عيّنة لوكيشن خام أثناء الشيفت (كل ساعة). الحكم «ده مكانه ولا لأ» بيتاخد هنا
   * على السيرفر — المتصفح بيبعت إحداثيات وبس، زي مسار تسجيل الحضور بالظبط.
   */
  location?: { lat?: unknown; lng?: unknown; accuracy?: unknown } | null;
}

const TRACKED_ROLES = new Set(['moderator', 'team_leader', 'moderator_manager']);

/**
 * أقصى فجوة بين نبضتين لسه بتتحسب «قعدة متصلة» — النبضة كل ~3 دقايق، فالسقف ده
 * بيسمح بنبضة ضايعة واحدة. لاب توب اتقفل ساعتين بيرجع بنبضة فجوتها ساعتين، ومن
 * غير السقف كان هياخد الساعتين دول وجود على الشاشة.
 */
const MAX_PRESENCE_GAP_MS = 6 * 60_000;

// Per-user cache of the (rarely changing) identity fields this route needs. Without it every beat
// paid a `users/{uid}` read on top of the presence read+write — and with one beat per moderator per
// few minutes all day, that read was pure repetition of the same answer. A role change takes up to
// TTL to affect presence tracking, which is harmless.
interface CachedUser {
  role: string;
  name: string;
  email: string;
  shiftSchedule?: WeekSchedule;
  /**
   * مطلوب لعيّنة اللوكيشن كل ساعة — `requireLocation` و`allowedLocationIds`
   * جوّاه. من غيره `resolveEmployeeConfig` بترجّع requireLocation:false لكل حد،
   * والتحقق كان هيتخطى بالسكوت وهو شغّال في الإعدادات.
   */
  attendanceProfile?: Record<string, unknown> | null;
}
const userCache = new Map<string, { at: number; value: CachedUser | null }>();
const USER_TTL_MS = 5 * 60_000;

async function loadUser(
  db: FirebaseFirestore.Firestore,
  uid: string,
  fallbackEmail: string,
): Promise<CachedUser | null> {
  const hit = userCache.get(uid);
  if (hit && Date.now() - hit.at < USER_TTL_MS) return hit.value;

  const snap = await db.collection('users').doc(uid).get();
  if (!snap.exists) {
    userCache.set(uid, { at: Date.now(), value: null });
    return null;
  }
  const d = snap.data() || {};
  const value: CachedUser = {
    role: String(d.role || ''),
    name: String(d.name || d.displayName || fallbackEmail || ''),
    email: String(d.email || fallbackEmail || ''),
    shiftSchedule: d.shiftSchedule as WeekSchedule | undefined,
    attendanceProfile: (d.attendanceProfile as Record<string, unknown> | undefined) ?? null,
  };
  userCache.set(uid, { at: Date.now(), value });
  return value;
}

export async function POST(req: NextRequest) {
  try {
    const authHeader = req.headers.get('authorization') || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (!token) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

    const app = getAdmin();
    const decoded = await getAuth(app).verifyIdToken(token);
    if (!decoded?.uid) return NextResponse.json({ error: 'invalid_token' }, { status: 401 });

    const db = getFirestore(app);

    // Load user doc to enforce role + cache name/email (memoised — see loadUser)
    const userData = await loadUser(db, decoded.uid, decoded.email || '');
    if (!userData) return NextResponse.json({ error: 'user_not_found' }, { status: 404 });
    const role = userData.role;
    if (!TRACKED_ROLES.has(role)) {
      // Silently accept but don't track non-moderator users
      return NextResponse.json({ ok: true, tracked: false });
    }

    const body = (await req.json().catch(() => ({}))) as HeartbeatBody;
    const tabVisible = !!body.tabVisible;
    const currentPage = String(body.currentPage || '');
    const isOnWhatsappPage = currentPage.startsWith('/dashboard/whatsapp');

    // Determine scheduled shift now
    const config = await getShiftConfig();
    const { day, shift } = getCurrentShiftSlot(config);
    const schedule = userData.shiftSchedule;
    const isOnScheduledShift = !!(shift && schedule?.[day]?.[shift]);

    const now = Timestamp.now();
    const presenceRef = db.collection('moderator_presence').doc(decoded.uid);
    const presenceSnap = await presenceRef.get();
    const prev = presenceSnap.exists ? presenceSnap.data() || {} : {};

    let status: 'online' | 'away' | 'offline';
    if (body.goingOffline) {
      status = 'offline';
    } else if (!tabVisible) {
      status = 'away';
    } else {
      status = 'online';
    }

    // Preserve session start when staying online; reset when coming back from offline
    const wasOffline = (prev.status as string | undefined) !== 'online' && (prev.status as string | undefined) !== 'away';
    const sessionStartedAt = wasOffline ? now : (prev.sessionStartedAt || now);

    await presenceRef.set({
      uid: decoded.uid,
      name: userData.name || decoded.email || '',
      email: userData.email || decoded.email || '',
      role,
      status,
      lastHeartbeatAt: now,
      // آخر نبضة والتاب ظاهر — مقياس «دقايق الوجود» تحت (التاب المخفي مابيلمسهاش).
      ...(status === 'online' ? { lastOnlineBeatAt: now } : {}),
      tabVisible,
      currentPage,
      isOnWhatsappPage,
      scheduledShift: shift,
      isOnScheduledShift,
      sessionStartedAt,
      activeConversationId: body.activeConversationId ?? prev.activeConversationId ?? null,
      updatedAt: now,
    }, { merge: true });

    // ── وجود على الشاشة (الشيفت المسائي) ──────────────────────────────────────
    // بنجمّع دقايق «التاب مفتوح والشاشة ظاهرة» على مستند حضور اليوم نفسه، لأن
    // moderator_presence بيحمل الحالة اللحظية بس — مفيش سجل تاريخي نقدر نبني منه
    // ساعات شهر فات. الزيادة ذرّية (increment) فنبضتين متوازيتين مش هيدوسوا بعض،
    // والدقايق دي هي مدخل خصم «نقص الساعات».
    const prevBeatMs = (prev.lastHeartbeatAt as Timestamp | undefined)?.toMillis?.() ?? 0;
    const nowMs = now.toMillis();
    const idle = body.idle === true;
    if (status === 'online' && prevBeatMs > 0) {
      const gap = nowMs - prevBeatMs;
      // نفس اليوم بالقاهرة فقط — نبضة عابرة لمنتصف الليل مش هنوزّعها على يومين.
      if (gap > 0 && gap <= MAX_PRESENCE_GAP_MS && businessYmd(prevBeatMs) === businessYmd(nowMs)) {
        const ymd = businessYmd(nowMs);
        // ⚠️ الخمول بيوقّف عدّاد الساعات، مش بينبّه وبس (قرار المالك، أغسطس 2026).
        //
        // `onScreenMinutes` هو مدخل خصم «نقص الساعات» — يعني رقم بنخصم عليه فلوس.
        // وهو كان بيتحسب من «التاب ظاهر» بس، فتاب مفتوح على شاشة تانية كان بيجيب
        // 7 ساعات كاملة من غير ما حد يشتغل. لو خلّينا الخمول إشعار بس، الرقم كان
        // هيفضل قابل للتزوير بإنك تسيب الصفحة مفتوحة — والتنبيه يبقى إزعاج بلا أثر.
        //
        // الدقايق الخاملة بتتسجّل في `idleMinutes` مش بتتلغي: المدير محتاج يشوف
        // الفرق بين «قاعد 3 ساعات نصهم خمول» و«قعد ساعة ونص بس» — دول حالتين
        // مختلفتين تماماً وبنفس الرقم لو رمينا الخمول.
        const minutes = gap / 60_000;
        await db.collection(ATTENDANCE_COLLECTION).doc(`${ymd}_${decoded.uid}`).set(
          {
            uid: decoded.uid,
            ymd,
            ...(idle
              ? { idleMinutes: FieldValue.increment(minutes) }
              : { onScreenMinutes: FieldValue.increment(minutes) }),
            onScreenUpdatedAt: now,
          },
          { merge: true },
        );
      }
    }

    // ── دقايق الوجود بالدقيقة (دليل «الوقت النشط» — ق12/ق43، المرحلة 6) ─────────
    // `onScreenMinutes` فوق بيتقاس من آخر نبضة من **أي** تاب، فتاب مخفي بينبض «away»
    // بيسرق دقايق من التاب الظاهر. هنا بنقيس من آخر نبضة «online» بس، وبنسجّل أرقام
    // الدقايق نفسها بـ arrayUnion، فتابين ظاهرين بيسجلوا نفس الدقيقة مرة واحدة.
    // best-effort: فشل التسجيل ده مايوقّفش النبضة.
    if (status === 'online') {
      try {
        const prevOnlineMs = (prev.lastOnlineBeatAt as Timestamp | undefined)?.toMillis?.() ?? 0;
        const onlineGap = nowMs - prevOnlineMs;
        const fromMs = prevOnlineMs > 0 && onlineGap > 0 && onlineGap <= MAX_PRESENCE_GAP_MS ? prevOnlineMs : nowMs;
        const kind = idle ? 'idle' : 'open';
        await Promise.all([...minuteMarksByDay(fromMs, nowMs)].map(([ymd, marks]) =>
          db.collection(PRESENCE_MINUTES_COLLECTION).doc(`${ymd}_${decoded.uid}`).set(
            {
              uid: decoded.uid,
              ymd,
              [kind]: FieldValue.arrayUnion(...marks),
              ...(!idle && isOnWhatsappPage ? { inbox: FieldValue.arrayUnion(...marks) } : {}),
              updatedAt: now,
            },
            { merge: true },
          ),
        ));
      } catch (e) {
        console.warn('[heartbeat] presence_minutes write failed:', e);
      }
    }

    // ── عيّنة اللوكيشن أثناء الشيفت ───────────────────────────────────────────
    // الحكم بيتاخد على السيرفر من إحداثيات الشركة المسجّلة، والمتصفح بيبعت
    // الإحداثيات الخام بس — نفس قاعدة مسار تسجيل الحضور. لو المتصفح هو اللي
    // بيقرر «أنا في المكتب»، أي حد يزوّرها بطلب HTTP واحد.
    //
    // best-effort عن قصد: النبضة وظيفتها الأساسية «مين أونلاين»، وفشل قراءة
    // إعدادات الحضور ما يصحّش يخلّي الموظف يبان offline.
    const fix = parseFix(body.location);
    if (fix && !idle) {
      try {
        const { getAttendanceSettings } = await import('@/lib/attendance/settings-service');
        const { resolveEmployeeConfig } = await import('@/lib/attendance/employee-config');
        const { verifyLocation } = await import('@/lib/attendance/settings-types');
        const settings = await getAttendanceSettings();
        const cfg = resolveEmployeeConfig(
          {
            uid: decoded.uid,
            role,
            attendanceProfile: userData.attendanceProfile as Parameters<typeof resolveEmployeeConfig>[0]['attendanceProfile'],
          },
          settings,
        );
        if (cfg.requireLocation) {
          const verdict = verifyLocation(fix, settings, cfg.allowedLocationIds);
          const ymd = businessYmd(nowMs);
          await db.collection(ATTENDANCE_COLLECTION).doc(`${ymd}_${decoded.uid}`).set(
            {
              uid: decoded.uid,
              ymd,
              // آخر عيّنة + عدّاد العيّنات اللي طلعت بره النطاق. العدّاد هو اللي
              // بيفرّق بين قراءة GPS وحشة مرة واحدة وبين حد سايب الشيفت فعلاً —
              // آخر عيّنة لوحدها كانت هتدين أو تبرّي على أساس لحظة واحدة.
              lastLocationAt: now,
              lastLocationVerified: verdict.verified,
              lastLocationReason: verdict.reason,
              lastLocationDistanceMeters: verdict.distanceMeters,
              locationSamples: FieldValue.increment(1),
              ...(verdict.verified ? {} : { locationMisses: FieldValue.increment(1) }),
            },
            { merge: true },
          );
        }
      } catch (locErr) {
        console.error('[heartbeat] location sample failed (non-fatal)', locErr);
      }
    }

    return NextResponse.json({ ok: true, tracked: true, status, scheduledShift: shift, isOnScheduledShift });
  } catch (err) {
    console.error('[moderator/heartbeat] error', err);
    // A quota outage here is infrastructure, not a bug in the request: answer 503 so it is
    // distinguishable in logs, and never echo the raw gRPC string back to the browser.
    const quota = isFirestoreQuotaError(err);
    return NextResponse.json(
      { error: quota ? FIRESTORE_QUOTA_MESSAGE : 'heartbeat failed', code: quota ? 'firestore_quota' : undefined },
      { status: quota ? 503 : 500 },
    );
  }
}

/** إحداثيات خام بس — أي حكم على «ده مكانه ولا لأ» بيتاخد في السيرفر. */
function parseFix(raw: HeartbeatBody['location']): { lat: number; lng: number; accuracy: number | null } | null {
  if (!raw) return null;
  const lat = Number(raw.lat);
  const lng = Number(raw.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  const acc = Number(raw.accuracy);
  return { lat, lng, accuracy: Number.isFinite(acc) ? acc : null };
}
