import { can } from '@/lib/access/capabilities';
import { NextRequest, NextResponse } from 'next/server';
import { Timestamp, FieldPath, type Query, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import type { requireOperator } from '@/lib/api-auth';
import type { getAdminDb } from '@/lib/firebase-admin';
import { getChannelById } from '@/lib/channel-config';
import { businessStartOfDayMsForYmd, businessYmd } from '@/lib/tz';
import { csvRow, exportSender, episodeExportBounds, type ExportEpisode } from '@/lib/conversation-export';


/** Bounded pages with a document-id tie breaker: identical timestamps never lose rows. */
async function* pages(query: Query, prepare?: (docs: QueryDocumentSnapshot[]) => Promise<void>): AsyncGenerator<QueryDocumentSnapshot> {
  let cursor: QueryDocumentSnapshot | undefined;
  for (;;) {
    const page = await (cursor ? query.startAfter(cursor) : query).limit(300).get();
    if (prepare) await prepare(page.docs);
    for (const doc of page.docs) yield doc;
    if (page.size < 300) return;
    cursor = page.docs[page.docs.length - 1];
  }
}

function validYmd(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && businessYmd(businessStartOfDayMsForYmd(value)) === value;
}

export function createConversationExportHandler(deps: {
  requireOperator: typeof requireOperator;
  getAdminDb: typeof getAdminDb;
}) {
  const authorize = deps.requireOperator;
  const database = deps.getAdminDb;
  return async function POST(req: NextRequest) {
    try {
      const op = await authorize(req);
      if (op instanceof NextResponse) return op;
      if (!can(op.access ?? op, 'export.conversations')) return NextResponse.json({ error: 'التصدير للأدمن فقط' }, { status: 403 });
      const body = await req.json();
      const { from, to } = body;
      const channel = getChannelById(body.channelId || 'cveeez');
      if (!channel) return NextResponse.json({ error: 'Invalid channelId' }, { status: 400 });
      if (!validYmd(from) || !validYmd(to) || from > to) return NextResponse.json({ error: 'Invalid date range' }, { status: 400 });
      const mode = body.mode || 'messages';
      if (mode !== 'messages' && mode !== 'episodes') return NextResponse.json({ error: 'Invalid mode' }, { status: 400 });
      const uids = [...new Set<string>([body.filterUid, body.moderatorId,
        ...(Array.isArray(body.moderatorIds) ? body.moderatorIds : [])].filter((v): v is string => typeof v === 'string' && !!v))];
      if (mode === 'episodes' && !uids.length) return NextResponse.json({ error: 'Episode mode requires filterUid' }, { status: 400 });
      const db = database();
      const startMs = businessStartOfDayMsForYmd(from);
      const following = new Date(to + 'T00:00:00Z');
      following.setUTCDate(following.getUTCDate() + 1);
      const endMs = businessStartOfDayMsForYmd(following.toISOString().slice(0, 10));
      const users = await db.collection('users').get();
      const names = new Map(users.docs.map(d => [d.id, String(d.data().name || d.id)]));
      function messages(start: number, end: number, conversationId?: string, uid?: string): Query {
        let q: Query = db.collection(channel!.messagesCollection)
          .where('timestamp', '>=', Timestamp.fromMillis(start))
          .where('timestamp', '<', Timestamp.fromMillis(end));
        if (conversationId) q = q.where('conversationId', '==', conversationId);
        if (uid) q = q.where('sentBy', '==', uid);
        return q.orderBy('timestamp').orderBy(FieldPath.documentId());
      }
      const clients = new Map<string, string>();
      async function loadClients(docs: QueryDocumentSnapshot[]) {
        const ids = [...new Set(docs.map(d => String(d.data().conversationId || '')).filter(id => id && !clients.has(id)))];
        if (!ids.length) return;
        const snapshots = await db.getAll(...ids.map(id => db.collection(channel!.conversationsCollection).doc(id)));
        for (const doc of snapshots) clients.set(doc.id, String(doc.data()?.clientName || ''));
      }
      async function* rows(): AsyncGenerator<string> {
        yield '\uFEFF' + csvRow(['channelId', 'conversationId', 'clientName', 'messageId', 'timestamp', 'direction', 'actorKind', 'sentBy', 'sentByName', 'type', 'message']);
        const row = (doc: QueryDocumentSnapshot) => {
          const m = doc.data();
          const sender = exportSender(m, names);
          return csvRow([channel!.id, m.conversationId, clients.get(String(m.conversationId)) || '', doc.id, m.timestamp?.toDate?.().toISOString() || '',
            m.direction, sender.actorKind, sender.sentBy, sender.sentByName, m.type,
            m.content?.text || m.content?.caption || m.content?.templateName || '']);
        };
        if (mode === 'messages') {
          // Each uid is queried before paging, so selected senders never disappear behind a cap.
          for (const uid of uids.length ? uids : [undefined]) {
            for await (const doc of pages(messages(startMs, endMs, undefined, uid), loadClients)) yield row(doc);
          }
        } else {
          for (const uid of uids) {
            const events = db.collection('reply_events').where('replierUid', '==', uid).orderBy(FieldPath.documentId());
            for await (const doc of pages(events)) {
              const event = doc.data() as ExportEpisode;
              if (event.collection !== channel!.messagesCollection) continue;
              const bounds = episodeExportBounds(event, startMs, endMs - 1);
              if (!bounds || !event.conversationId) continue;
              for await (const message of pages(messages(bounds[0], bounds[1] + 1, event.conversationId), loadClients)) yield row(message);
            }
          }
        }
      }
      const iterator = rows();
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const next = await iterator.next();
            if (next.done) controller.close();
            else controller.enqueue(encoder.encode(next.value));
          } catch (error) { controller.error(error); }
        },
        async cancel() { await iterator.return(undefined); },
      });
      return new NextResponse(stream, { headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="conversations_' + channel.id + '_' + from + '_to_' + to + '.csv"',
        'Cache-Control': 'no-store',
      } });
    } catch (error) {
      console.error('[conversations-export]', error);
      return NextResponse.json({ error: 'Export failed' }, { status: 500 });
    }
  }

}
