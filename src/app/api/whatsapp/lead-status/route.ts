import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import {
  getLeadByConversation,
  createLeadFromWhatsApp,
  updateLeadStage,
} from '@/lib/whatsapp-firestore';

// GET — Get lead linked to a conversation
export async function GET(request: NextRequest) {
  const conversationId = request.nextUrl.searchParams.get('conversationId');
  if (!conversationId) {
    return NextResponse.json({ error: 'conversationId required' }, { status: 400 });
  }

  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;

    const lead = await getLeadByConversation(conversationId);
    return NextResponse.json({ lead });
  } catch (error) {
    console.error('Get lead error:', error);
    return NextResponse.json({ error: 'Failed to get lead' }, { status: 500 });
  }
}

// POST — Create lead for a conversation
export async function POST(request: NextRequest) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;

    const body = await request.json();
    const { conversationId, clientName, clientPhone, assignedModerator, assignedModeratorName } = body;

    if (!conversationId || !clientPhone) {
      return NextResponse.json({ error: 'conversationId and clientPhone required' }, { status: 400 });
    }

    // Check if lead already exists
    const existing = await getLeadByConversation(conversationId);
    if (existing) {
      return NextResponse.json({ lead: existing });
    }

    const leadId = await createLeadFromWhatsApp({
      clientName: clientName || clientPhone,
      clientPhone,
      assignedModerator: assignedModerator || '',
      assignedModeratorName: assignedModeratorName || '',
      conversationId,
    });

    const lead = await getLeadByConversation(conversationId);
    return NextResponse.json({ lead, created: true });
  } catch (error) {
    console.error('Create lead error:', error);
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

    await updateLeadStage(leadId, stage, { lostReason });
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Update lead stage error:', error);
    return NextResponse.json({ error: 'Failed to update lead stage' }, { status: 500 });
  }
}
