import { NextResponse } from 'next/server';
import { requireCapability } from '@/lib/api-auth';
import { getAdminDb } from '@/lib/firebase-admin';
import { cleanDays, type ReconcileReport } from '@/lib/money/reconcile';
export async function GET(request: Request) {
  const op = await requireCapability(request, 'ledger.view');
  if (op instanceof NextResponse) return op;
  try {
    const snap = await getAdminDb().collection('ledger_reconciliation').orderBy('date', 'desc').limit(14).get();
    const reports = snap.docs.map(d => d.data() as ReconcileReport);
    const streakReports = [...reports];
    let last = snap.docs.at(-1);
    // Display 14 reports, but count the complete contiguous clean streak.
    while (last && cleanDays(streakReports) === streakReports.length) {
      const older = await getAdminDb().collection('ledger_reconciliation').orderBy('date', 'desc').startAfter(last).limit(14).get();
      if (older.empty) break;
      streakReports.push(...older.docs.map(d => d.data() as ReconcileReport));
      last = older.docs.at(-1);
    }
    return NextResponse.json({ reports, cleanDays: cleanDays(streakReports) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.warn('[ledger] report read failed', error);
    return NextResponse.json({ error: 'تعذر تحميل دفتر الفلوس' }, { status: 500 });
  }
}
