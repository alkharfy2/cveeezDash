import { isCronAuthorized } from '@/lib/server/cron-auth';
import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { sendTaskDueSoonAlert } from '@/lib/whatsapp/team-alerts';
import { effectiveDueMs } from '@/lib/sla';

// Requirement 2: alert the designer + moderator when a NOT-STARTED task (status
// 'new') is due within 12 hours. Triggered hourly by an external scheduler
// (cron-job.org → `authorization: Bearer <CRON_SECRET>`), NOT via vercel.json —
// Vercel Hobby rejects sub-daily crons.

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

const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000;

export async function GET(req: NextRequest) {
  const authHeader = req.headers.get('authorization');
  if (!isCronAuthorized(authHeader, process.env.CRON_SECRET)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  try {
    ensureAdmin();
    const db = getFirestore();
    const now = Date.now();

    // Only NOT-STARTED tasks. The dueDate window + dedup flag are filtered in JS
    // (small result set, no composite index needed).
    const snap = await db.collection('tasks').where('status', '==', 'new').limit(1000).get();

    let alerted = 0;
    for (const doc of snap.docs) {
      const task = doc.data();
      if (task.designerDueSoonAlertAt) continue; // already alerted once

      // LinkedIn tasks use the real 10-day deadline (derived from taskDate), not
      // the stored dueDate which the delivery dropdown caps at 72h.
      const due = effectiveDueMs({ dueDate: task.dueDate, taskDate: task.taskDate, services: task.services });
      if (!due) continue;

      const remaining = due - now;
      if (remaining <= 0 || remaining > TWELVE_HOURS_MS) continue; // outside the (0, 12h] window

      try {
        await sendTaskDueSoonAlert(doc.id, task);
        await doc.ref.update({ designerDueSoonAlertAt: Timestamp.now() });
        alerted++;
      } catch (e) {
        console.error(`[task-due-soon] failed for ${doc.id}:`, e);
      }
    }

    return NextResponse.json({ ok: true, alerted, scanned: snap.size });
  } catch (err) {
    console.error('[task-due-soon] error', err);
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
