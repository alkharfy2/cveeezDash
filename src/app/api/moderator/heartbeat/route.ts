import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { getShiftConfig, getCurrentShiftSlot } from '@/lib/shift-service';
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
}

const TRACKED_ROLES = new Set(['moderator', 'team_leader', 'moderator_manager']);

export async function POST(req: NextRequest) {
  try {
    const authHeader = req.headers.get('authorization') || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (!token) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

    const app = getAdmin();
    const decoded = await getAuth(app).verifyIdToken(token);
    if (!decoded?.uid) return NextResponse.json({ error: 'invalid_token' }, { status: 401 });

    const db = getFirestore(app);

    // Load user doc to enforce role + cache name/email
    const userSnap = await db.collection('users').doc(decoded.uid).get();
    if (!userSnap.exists) return NextResponse.json({ error: 'user_not_found' }, { status: 404 });
    const userData = userSnap.data() || {};
    const role = String(userData.role || '');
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
    const schedule = userData.shiftSchedule as WeekSchedule | undefined;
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
      name: userData.name || userData.displayName || decoded.email || '',
      email: userData.email || decoded.email || '',
      role,
      status,
      lastHeartbeatAt: now,
      tabVisible,
      currentPage,
      isOnWhatsappPage,
      scheduledShift: shift,
      isOnScheduledShift,
      sessionStartedAt,
      activeConversationId: body.activeConversationId ?? prev.activeConversationId ?? null,
      updatedAt: now,
    }, { merge: true });

    return NextResponse.json({ ok: true, tracked: true, status, scheduledShift: shift, isOnScheduledShift });
  } catch (err) {
    console.error('[moderator/heartbeat] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
