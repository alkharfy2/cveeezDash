import { isCronAuthorized } from '@/lib/server/cron-auth';
import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { sendTaskStartNowAlert } from '@/lib/whatsapp/team-alerts';
import { getDeadlineUrgency } from '@/lib/sla';

// Proactive "ابدأ الآن" nudge: when a NOT-DONE task enters the critical zone of
// its SLA window (>=80% of the delivery window elapsed, or <=2h left) and the
// designer hasn't acknowledged/started it, push an IN-APP notification (+ FCM +
// WhatsApp) telling them to start now. Deduped via designerStartNowAlertAt.
// Triggered hourly by an external scheduler (cron-job.org → Bearer CRON_SECRET);
// NOT via vercel.json — Vercel Hobby rejects sub-daily crons.

function ensureAdmin() {
  if (getApps().length > 0) return;
  const json = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (json) {
    initializeApp({ credential: cert(JSON.parse(json)) });
    return;
  }
  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  let privateKey = process.env.FIREBASE_PRIVATE_KEY || '';
  if (privateKey.includes('\\n')) privateKey = privateKey.replace(/\\n/g, '\n');
  privateKey = privateKey.replace(/^["']|["']$/g, '');
  initializeApp({ credential: cert({ projectId: projectId!, clientEmail: clientEmail!, privateKey }) });
}

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (!isCronAuthorized(authHeader, process.env.CRON_SECRET)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  try {
    ensureAdmin();
    const db = getFirestore();

    // Only active (not delivered/done/cancelled) tasks. Window + dedup filtered in JS.
    const snap = await db.collection('tasks').where('status', 'in', ['new', 'in_progress']).limit(1000).get();

    let alerted = 0;
    for (const doc of snap.docs) {
      const task = doc.data();
      if (task.designerStartNowAlertAt) continue; // already nudged once
      if (task.designerAckedAt) continue; // designer already started/acknowledged

      const urgency = getDeadlineUrgency({ dueDate: task.dueDate, taskDate: task.taskDate, status: task.status, services: task.services });
      if (urgency.bucket !== 'critical') continue; // only the "start now" zone (not yet overdue)

      try {
        await sendTaskStartNowAlert(doc.id, task);
        await doc.ref.update({ designerStartNowAlertAt: Timestamp.now() });
        alerted++;
      } catch (e) {
        console.error(`[task-start-now] failed for ${doc.id}:`, e);
      }
    }

    return NextResponse.json({ ok: true, alerted, scanned: snap.size });
  } catch (err) {
    console.error('[task-start-now] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
