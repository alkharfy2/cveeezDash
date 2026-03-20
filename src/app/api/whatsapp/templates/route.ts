import { NextResponse } from 'next/server';
import { getMessageTemplates } from '@/lib/whatsapp-api';

// GET /api/whatsapp/templates — Fetch approved WhatsApp message templates
export async function GET() {
  try {
    const templates = await getMessageTemplates();
    // Only return approved templates
    const approved = templates.filter(t => t.status === 'APPROVED');
    return NextResponse.json({ templates: approved });
  } catch (error) {
    console.error('Templates fetch error:', error);
    const message = error instanceof Error ? error.message : 'خطأ غير معروف';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
