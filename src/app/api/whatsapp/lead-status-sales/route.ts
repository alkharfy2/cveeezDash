import { NextRequest, NextResponse } from 'next/server';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { requireOperator } from '@/lib/api-auth';

function getDb() {
  if (getApps().length > 0) return getFirestore(getApps()[0]);
  const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (serviceAccountJson) {
    const sa = JSON.parse(serviceAccountJson);
    const app = initializeApp({ credential: cert(sa) });
    return getFirestore(app);
  }
  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  let privateKey = process.env.FIREBASE_PRIVATE_KEY || '';
  if (privateKey.includes('\\n')) privateKey = privateKey.replace(/\\n/g, '\n');
  privateKey = privateKey.replace(/^["']|["']$/g, '');
  const app = initializeApp({ credential: cert({ projectId: projectId!, clientEmail: clientEmail!, privateKey }) });
  return getFirestore(app);
}

const CONVERSATIONS = 'sales_whatsapp_conversations';
const LEADS = 'sales_leads';

// GET — Get lead linked to a sales conversation
export async function GET(request: NextRequest) {
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;

  const conversationId = request.nextUrl.searchParams.get('conversationId');
  if (!conversationId) {
    return NextResponse.json({ error: 'conversationId required' }, { status: 400 });
  }

  try {
    const db = getDb();
    const snap = await db.collection(LEADS)
      .where('conversationId', '==', conversationId)
      .limit(1)
      .get();

    const lead = snap.empty ? null : { id: snap.docs[0].id, ...snap.docs[0].data() };
    return NextResponse.json({ lead });
  } catch (error) {
    console.error('Get sales lead error:', error);
    return NextResponse.json({ error: 'Failed to get lead' }, { status: 500 });
  }
}

// POST — Create lead for a sales conversation
export async function POST(request: NextRequest) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;

    const body = await request.json();
    const { conversationId, clientName, clientPhone, assignedModerator, assignedModeratorName } = body;

    if (!conversationId || !clientPhone) {
      return NextResponse.json({ error: 'conversationId and clientPhone required' }, { status: 400 });
    }

    const db = getDb();

    // Check existing
    const existing = await db.collection(LEADS)
      .where('conversationId', '==', conversationId)
      .limit(1)
      .get();

    if (!existing.empty) {
      return NextResponse.json({ lead: { id: existing.docs[0].id, ...existing.docs[0].data() } });
    }

    const now = Timestamp.now();
    const leadData = {
      conversationId,
      clientName: clientName || clientPhone,
      clientPhone,
      assignedModerator: assignedModerator || '',
      assignedModeratorName: assignedModeratorName || '',
      stage: 'new',
      channel: 'sales',
      createdAt: now,
      updatedAt: now,
    };

    const ref = await db.collection(LEADS).add(leadData);
    return NextResponse.json({ lead: { id: ref.id, ...leadData }, created: true });
  } catch (error) {
    console.error('Create sales lead error:', error);
    return NextResponse.json({ error: 'Failed to create lead' }, { status: 500 });
  }
}

// PATCH — Update lead stage
export async function PATCH(request: NextRequest) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;

    const body = await request.json();
    const { leadId, stage, lostReason } = body;

    if (!leadId || !stage) {
      return NextResponse.json({ error: 'leadId and stage required' }, { status: 400 });
    }

    const validStages = ['new', 'in_conversation', 'thinking', 'sold', 'lost'];
    if (!validStages.includes(stage)) {
      return NextResponse.json({ error: 'Invalid stage' }, { status: 400 });
    }

    const db = getDb();
    await db.collection(LEADS).doc(leadId).update({
      stage,
      ...(lostReason && { lostReason }),
      updatedAt: Timestamp.now(),
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Update sales lead stage error:', error);
    return NextResponse.json({ error: 'Failed to update lead stage' }, { status: 500 });
  }
}
