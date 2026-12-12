import { isCronAuthorized } from '@/lib/server/cron-auth';
import { NextRequest, NextResponse } from 'next/server';
import { getAdminDb } from '@/lib/firebase-admin';
import { Timestamp, FieldValue } from 'firebase-admin/firestore';
import { wahaListChats, wahaFetchChatMessages } from '@/lib/gateway/waha-client';
import { saveHistoricalGatewayMessage } from '@/lib/gateway/save';
import { resolveAttendanceSessionNames } from '@/lib/attendance/employee-checkin';
import { parseGatewaySessions } from '@/lib/sanad/gateway/config';
import type { WahaMessagePayload, WahaWebhookEnvelope } from '@/lib/types/gateway';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Paced history backfill (Phase-6): each run picks ONE not-yet-synced session and imports a few chats'
// recent messages into gateway_messages/conversations (deduped, no unread inflation). Over many runs it
// gradually pulls the whole history — spreading load so the unofficial number isn't flagged. Once a
// session is fully walked it's marked done (the live webhook keeps it current afterwards). Schedule
// ~every 10-15 min with Authorization: Bearer <CRON_SECRET>.
const CHATS_PER_RUN = 2; // keep a full run well under maxDuration even on slow WEBJS history reads
const MSGS_PER_CHAT = 40;
const DELAY_MS = 1500; // between chat fetches (human-paced)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function POST(request: NextRequest) { return run(request); }
export async function GET(request: NextRequest) { return run(request); }

async function run(request: NextRequest): Promise<NextResponse> {
  const cronSecret = process.env.CRON_SECRET;
  if (!isCronAuthorized(request.headers.get('authorization'), cronSecret)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const db = getAdminDb();

  // Candidate sessions: linked + not yet fully synced, least-recently-run first.
  let sessions: { name: string; status: string; brandId?: string; label?: string | null }[];
  try {
    const snap = await db.collection('gateway_sessions').get();
    sessions = snap.docs.map((d) => ({ name: d.id, status: (d.data().status as string) || '', brandId: d.data().brandId as string | undefined, label: (d.data().label as string | undefined) ?? null }));
  } catch (e) {
    console.error('[cron/gateway-history-sync] sessions read failed', e);
    return NextResponse.json({ error: 'failed' }, { status: 500 });
  }
  // Skip the attendance number's PACED HISTORY backfill: this session's chats mix real
  // customers with employee check-ins, and the walker can't tell them apart — importing it
  // would surface employees' check-in threads as customer conversations. Its live customer
  // messages still arrive normally via the webhook (which only intercepts staff check-ins).
  // الاستثناء بيتحل **بالرقم** مش باسم الجلسة: اسم الجلسة بيتغيّر لما الرقم يتشال
  // ويترجع، والمتغيّر بيفضل على الاسم القديم — وساعتها الاستثناء بيتكسر بصمت
  // وخيوط تسجيل حضور الموظفين بتتسحب كمحادثات عملاء.
  const attendanceSessions = await resolveAttendanceSessionNames();
  const sanadSessions = parseGatewaySessions(process.env);
  const working = sessions.filter(
    (s) => (!s.status || s.status === 'WORKING' || s.status === 'STARTING') && !attendanceSessions.has(s.name) && !sanadSessions.has(s.name),
  );
  if (working.length === 0) return NextResponse.json({ ok: true, note: 'no working sessions' });

  const states = await Promise.all(working.map(async (s) => {
    const st = await db.collection('gateway_sync_state').doc(s.name).get();
    return { s, data: (st.exists ? st.data() : null) as { chatIds?: string[]; chatIdx?: number; done?: boolean; lastRunAt?: Timestamp } | null };
  }));
  const candidates = states.filter((x) => !x.data?.done);
  if (candidates.length === 0) return NextResponse.json({ ok: true, note: 'all sessions history-synced' });
  candidates.sort((a, b) => ((a.data?.lastRunAt?.toMillis?.() || 0) - (b.data?.lastRunAt?.toMillis?.() || 0)));

  const pick = candidates[0];
  const session = pick.s.name;
  const stateRef = db.collection('gateway_sync_state').doc(session);
  let state = pick.data;

  // First run for this session (or empty): enumerate its chats.
  if (!state?.chatIds || state.chatIds.length === 0) {
    const chatIds = await wahaListChats(session);
    if (chatIds.length === 0) {
      await stateRef.set({ lastRunAt: Timestamp.now(), diag: 'no chats from WAHA /chats/overview' }, { merge: true });
      return NextResponse.json({ ok: true, session, chatCount: 0, note: 'no chats returned — verify WAHA chats endpoint' });
    }
    state = { chatIds, chatIdx: 0 };
    await stateRef.set({ chatIds, chatIdx: 0, total: chatIds.length, done: false, lastRunAt: Timestamp.now() }, { merge: true });
  }

  const ctx = { brandId: pick.s.brandId || 'unknown', channelNumberDisplay: pick.s.label ?? null };
  const chatIds = state.chatIds!;
  let idx = state.chatIdx || 0;
  let imported = 0, duplicate = 0, chatsProcessed = 0;
  for (let i = 0; i < CHATS_PER_RUN && idx < chatIds.length; i++) {
    const chatId = chatIds[idx];
    const msgs = await wahaFetchChatMessages(session, chatId, MSGS_PER_CHAT);
    let chatImported = 0;
    for (const raw of msgs) {
      const env: WahaWebhookEnvelope<WahaMessagePayload> = {
        id: `hist_${session}_${idx}`, timestamp: Date.now(), event: 'message', session,
        metadata: pick.s.brandId ? { brandId: pick.s.brandId } : {}, me: null,
        payload: raw as unknown as WahaMessagePayload,
      };
      const r = await saveHistoricalGatewayMessage(env, ctx).catch(() => 'skipped' as const);
      if (r === 'saved') { imported++; chatImported++; } else if (r === 'duplicate') duplicate++;
    }
    idx++;
    chatsProcessed++;
    // Checkpoint AFTER EACH CHAT (not once at the end): a mid-run maxDuration kill still advances chatIdx
    // and refreshes lastRunAt, so the backfill never permanently stalls and doesn't starve other sessions.
    await stateRef.set({ chatIdx: idx, done: idx >= chatIds.length, lastRunAt: Timestamp.now(), importedTotal: FieldValue.increment(chatImported) }, { merge: true });
    if (i < CHATS_PER_RUN - 1 && idx < chatIds.length) await sleep(DELAY_MS);
  }
  return NextResponse.json({ ok: true, session, chatsProcessed, imported, duplicate, progress: `${idx}/${chatIds.length}`, done: idx >= chatIds.length });
}
