import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getClientForConversation } from '@/lib/whatsapp/analytics';
import * as XLSX from 'xlsx';
import { requireOperator } from '@/lib/api-auth';

export const runtime = 'nodejs';
export const maxDuration = 60;

const MESSAGE_CAP = 1000;

let cachedApp: ReturnType<typeof initializeApp> | null = null;
function getAdminApp() {
  if (getApps().length > 0) return getApps()[0];
  if (cachedApp) return cachedApp;
  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  let privateKey = process.env.FIREBASE_PRIVATE_KEY;
  if (!projectId || !clientEmail || !privateKey) throw new Error('Missing Firebase Admin credentials');
  privateKey = privateKey.replace(/\\n/g, '\n');
  cachedApp = initializeApp({ credential: cert({ projectId, clientEmail, privateKey }) }, `cust-export-${Date.now()}`);
  return cachedApp;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function tsToStr(ts: any): string {
  if (!ts) return '';
  try {
    if (typeof ts.toDate === 'function') return ts.toDate().toISOString();
    if (ts.seconds) return new Date(ts.seconds * 1000).toISOString();
  } catch { /* ignore */ }
  return '';
}

// Flatten one record into a Field | Value sheet.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toKvRows(obj: any): Array<{ Field: string; Value: string }> {
  if (!obj || typeof obj !== 'object') return [{ Field: '-', Value: '-' }];
  const rows = Object.entries(obj).map(([k, v]) => {
    let val = '';
    if (v == null) val = '';
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    else if (typeof (v as any).toDate === 'function' || (v as any).seconds) val = tsToStr(v);
    else if (typeof v === 'object') val = JSON.stringify(v);
    else val = String(v);
    return { Field: k, Value: val };
  });
  return rows.length ? rows : [{ Field: '-', Value: '-' }];
}

// POST /api/whatsapp/customer-export — export all data of one customer as XLSX
export async function POST(request: NextRequest) {
  try {
    const app = getAdminApp();
    const db = getFirestore(app);

    // ⚠️ ده كان بيتحقق من التوكن وبيرمي النتيجة في الأرض: مفيش فحص دور ولا ملكية.
    // يعني **أي** حساب مسجّل دخول — بما فيهم حساب عميل بدور `client` — كان يقدر
    // يبعت `{conversationId}` وياخد ملف إكسل فيه بيانات العميل كاملة و1000 رسالة
    // من المحادثة والتاسكات بأسعارها. ولأن رقم المحادثة هو **رقم موبايل العميل**،
    // كان ينفع يتمشّى على النطاق ويسحب قاعدة العملاء كلها.
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;

    const body = await request.json().catch(() => ({}));
    const { conversationId } = body;
    if (!conversationId) {
      return NextResponse.json({ error: 'conversationId مطلوب' }, { status: 400 });
    }

    // Reuse the proven join: client + lead + conversation (shape-agnostic access)
    const joined = (await getClientForConversation(conversationId)) as Record<string, unknown> | null;
    const conversation = (joined?.conversation || null) as Record<string, unknown> | null;
    const client = (joined?.client || null) as Record<string, unknown> | null;
    const lead = (joined?.lead || null) as Record<string, unknown> | null;

    const phone = (conversation?.clientPhone as string) || (client?.phone as string) || '';
    const clientName = (client?.name as string) || (conversation?.clientName as string) || phone || 'customer';

    // Messages (capped) for this conversation
    const msgSnap = await db.collection('whatsapp_messages')
      .where('conversationId', '==', conversationId)
      .limit(MESSAGE_CAP)
      .get();
    const msgRows = msgSnap.docs
      .map(d => {
        const m = d.data() as Record<string, unknown>;
        const content = (m.content || {}) as Record<string, unknown>;
        return {
          time: tsToStr(m.timestamp || m.createdAt),
          direction: (m.direction as string) || '',
          type: (m.type as string) || '',
          sentBy: (m.sentByName as string) || (m.sentBy as string) || '',
          text: (content.text as string) || (content.caption as string) || (content.transcription as string) || (content.buttonReplyTitle as string) || '',
          status: (m.status as string) || '',
        };
      })
      .sort((a, b) => a.time.localeCompare(b.time));

    // Tasks linked by phone (best-effort)
    let taskRows: Record<string, string>[] = [];
    if (phone) {
      try {
        const taskSnap = await db.collection('tasks').where('clientPhone', '==', phone).limit(200).get();
        taskRows = taskSnap.docs.map(d => {
          const t = d.data() as Record<string, unknown>;
          return {
            id: d.id,
            serviceType: (t.serviceType as string) || '',
            status: (t.status as string) || '',
            price: t.price != null ? String(t.price) : '',
            designerName: (t.designerName as string) || '',
            moderatorName: (t.moderatorName as string) || '',
            createdAt: tsToStr(t.createdAt),
          };
        });
      } catch { /* best-effort */ }
    }

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(toKvRows(client)), 'Client');
    if (lead) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(toKvRows(lead)), 'Lead');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(toKvRows(conversation)), 'Conversation');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(taskRows.length ? taskRows : [{ note: 'no tasks' }]), 'Tasks');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(msgRows.length ? msgRows : [{ note: 'no messages' }]), 'Messages');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;

    /**
     * `\p{L}` keeps ARABIC letters, and a Content-Disposition value cannot hold
     * them — header values are ByteStrings, so the first Arabic character
     * throws "Cannot convert argument to a ByteString … value of 1585 … greater
     * than 255" and the whole export fails. Nearly every customer here has an
     * Arabic name, so this path failed for nearly every customer.
     *
     * RFC 6266/5987: an ASCII-only `filename` for old clients, and `filename*`
     * carrying the real name as percent-encoded UTF-8. The downloaded file
     * still shows the Arabic name.
     */
    const safeName = String(clientName).replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 40) || 'customer';
    const asciiName = String(clientName).replace(/[^\w-]+/g, '_').slice(0, 40).replace(/^_+|_+$/g, '') || 'customer';
    return new NextResponse(new Uint8Array(buf), {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition':
          `attachment; filename="customer_${asciiName}_${conversationId}.xlsx"; ` +
          `filename*=UTF-8''${encodeURIComponent(`customer_${safeName}_${conversationId}.xlsx`)}`,
      },
    });
  } catch (err) {
    console.error('Customer export error:', err);
    return NextResponse.json({ error: 'فشل تصدير بيانات العميل' }, { status: 500 });
  }
}
