import { NextRequest, NextResponse } from 'next/server';
import { runConversationQc } from '@/ai/flows/conversation-qc';
import { requireStaff } from '@/lib/api-auth';

export async function POST(request: NextRequest) {
  const staff = await requireStaff(request);
  if (staff instanceof NextResponse) return staff;

  try {
    const body = await request.json();
    const { messages, moderatorName } = body;

    if (!messages || !Array.isArray(messages) || messages.length === 0) {
      return NextResponse.json(
        { error: 'لا توجد رسائل لتحليلها.' },
        { status: 400 }
      );
    }

    // Filter only text messages and limit to most recent 100 to stay within token limits
    const textMessages = messages
      .filter((m: { text?: string }) => m.text && m.text.trim())
      .slice(-100)
      .map((m: { direction: string; text: string; timestamp: string }) => ({
        direction: m.direction as 'inbound' | 'outbound',
        text: m.text,
        timestamp: m.timestamp,
      }));

    if (textMessages.length < 2) {
      return NextResponse.json(
        { error: 'المحادثة قصيرة جداً — يجب أن تحتوي على رسالتين على الأقل.' },
        { status: 400 }
      );
    }

    const result = await runConversationQc({
      messages: textMessages,
      moderatorName: moderatorName || 'غير محدد',
    });

    return NextResponse.json({ result, error: null });
  } catch (err) {
    console.error('Conversation QC error:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'حدث خطأ أثناء تحليل المحادثة' },
      { status: 500 }
    );
  }
}
