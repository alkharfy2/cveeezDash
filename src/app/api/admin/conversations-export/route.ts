// Admin-only export of WhatsApp conversation messages to a real .xlsx file
// for manual offline AI review. Pure data export — no AI/API consumption.
//
// POST { from, to, moderatorId? }  ->  .xlsx attachment   (هوية الطالب من التوكن، مش من الجسم)
//   from/to: YYYY-MM-DD (inclusive day range, Africa/Cairo)

import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import * as XLSX from 'xlsx';
import { requireOperator } from '@/lib/api-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function getAdmin() {
  if (getApps().length > 0) return getApps()[0];
  let pk = process.env.FIREBASE_PRIVATE_KEY || '';
  if (pk.includes('\\n')) pk = pk.replace(/\\n/g, '\n');
  pk = pk.replace(/^["']|["']$/g, '');
  return initializeApp({
    credential: cert({
      projectId: process.env.FIREBASE_PROJECT_ID!,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL!,
      privateKey: pk,
    }),
  });
}

const MAX_ROWS = 50000;
const CAIRO = 'Africa/Cairo';

function fmt(ts: unknown): string {
  try {
    const d = (ts as Timestamp)?.toDate?.() || (typeof ts === 'string' ? new Date(ts) : null);
    if (!d || isNaN(d.getTime())) return '';
    return new Intl.DateTimeFormat('ar-EG', {
      timeZone: CAIRO, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(d);
  } catch { return ''; }
}

export async function POST(req: NextRequest) {
  try {
    // ⚠️ الأمان هنا كان **مكسور تمامًا**: الروت كان بياخد `adminUid` من **جسم
    // الطلب** ويسأل «هل الـuid ده أدمن؟». يعني اللي بيطلب هو اللي بيختار هويته.
    // مفيش توكن كان بيتقرا ولا بيتتحقق منه أصلاً — فأي حد يعرف uid أي أدمن
    // (ومجموعة `users` مقروءة لكل الموظفين) كان يقدر يسحب 50,000 رسالة من كل
    // المحادثات بـ`fetch` واحد، من غير ما يكون مسجّل دخول من الأساس.
    //
    // `requireOperator` بيتحقق من التوكن فعلاً وبيرجّع الـuid **المتحقَّق منه**
    // ودوره وحالة تفعيله. الدور بيتقاس على ده، مش على أي حاجة جاية من العميل.
    const op = await requireOperator(req);
    if (op instanceof NextResponse) return op;
    if (op.role !== 'admin') {
      return NextResponse.json({ error: 'التصدير للأدمن فقط' }, { status: 403 });
    }

    const { from, to, moderatorId, moderatorIds } = await req.json();
    // Accept a single id (legacy) or an array; empty = all moderators.
    const modSet = new Set<string>(
      [...(Array.isArray(moderatorIds) ? moderatorIds : []), ...(moderatorId ? [moderatorId] : [])]
        .filter(Boolean),
    );
    if (!from || !to) {
      return NextResponse.json({ error: 'from, to required' }, { status: 400 });
    }

    const db = getFirestore(getAdmin());

    const start = Timestamp.fromDate(new Date(`${from}T00:00:00+02:00`));
    const end = Timestamp.fromDate(new Date(`${to}T23:59:59+02:00`));

    const snap = await db.collection('whatsapp_messages')
      .where('timestamp', '>=', start)
      .where('timestamp', '<=', end)
      .orderBy('timestamp', 'asc')
      .limit(MAX_ROWS)
      .get();

    // Resolve moderator names (small collection) + client names per conversation.
    const usersSnap = await db.collection('users').get();
    const userName = new Map<string, string>();
    usersSnap.forEach(u => userName.set(u.id, (u.data().name as string) || u.id));

    const convIds = [...new Set(snap.docs.map(d => d.data().conversationId).filter(Boolean))] as string[];
    const clientName = new Map<string, string>();
    for (let i = 0; i < convIds.length; i += 300) {
      const refs = convIds.slice(i, i + 300).map(id => db.collection('whatsapp_conversations').doc(id));
      const docs = await db.getAll(...refs);
      docs.forEach(d => { if (d.exists) clientName.set(d.id, (d.data()?.clientName as string) || ''); });
    }

    const senderLabel = (m: Record<string, unknown>): string => {
      if (m.direction === 'inbound') return 'العميل';
      const by = String(m.sentBy || (m.metadata as { sentBy?: string })?.sentBy || '');
      if (!by) return 'الشركة';
      if (by.startsWith('ai-')) return 'الذكاء الاصطناعي';
      if (by.endsWith('-system')) return 'النظام';
      return userName.get(by) || by;
    };

    // When moderators are selected, scope to the conversations they handled
    // (any message they sent in range) and export the FULL thread of those
    // conversations — so the AI sees each reply against the client's context.
    let scopedConvs: Set<string> | null = null;
    if (modSet.size > 0) {
      scopedConvs = new Set<string>();
      for (const doc of snap.docs) {
        const m = doc.data();
        if (m.direction !== 'inbound' && m.sentBy && modSet.has(String(m.sentBy))) {
          scopedConvs.add(m.conversationId);
        }
      }
    }

    const rows: Record<string, string>[] = [];
    for (const doc of snap.docs) {
      const m = doc.data();
      if (scopedConvs && !scopedConvs.has(m.conversationId)) continue;
      const c = m.content as { text?: string; caption?: string; templateName?: string } | undefined;
      rows.push({
        'التاريخ والوقت': fmt(m.timestamp),
        'المحادثة (رقم العميل)': m.conversationId || m.from || '',
        'اسم العميل': clientName.get(m.conversationId) || '',
        'الاتجاه': m.direction === 'inbound' ? 'وارد (العميل)' : 'صادر (الشركة)',
        'المُرسِل': senderLabel(m),
        'النوع': m.type || 'text',
        'الرسالة': c?.text || c?.caption || (c?.templateName ? `[قالب: ${c.templateName}]` : `[${m.type || 'مرفق'}]`),
      });
    }

    const ws = XLSX.utils.json_to_sheet(rows, {
      header: ['التاريخ والوقت', 'المحادثة (رقم العميل)', 'اسم العميل', 'الاتجاه', 'المُرسِل', 'النوع', 'الرسالة'],
    });
    ws['!cols'] = [{ wch: 18 }, { wch: 18 }, { wch: 22 }, { wch: 16 }, { wch: 20 }, { wch: 10 }, { wch: 80 }];
    if (!ws['!views']) ws['!views'] = [{ RTL: true }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'المحادثات');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

    return new NextResponse(buf, {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="conversations_${from}_to_${to}.xlsx"`,
        'X-Row-Count': String(rows.length),
      },
    });
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.error('[conversations-export] error:', error);
    return NextResponse.json({ error }, { status: 500 });
  }
}
