import { NextResponse } from 'next/server';
import { getMessageTemplates } from '@/lib/whatsapp-api';

// GET /api/whatsapp/templates — Fetch approved WhatsApp message templates
// Optional query param: ?category=MARKETING to filter by category
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const category = searchParams.get('category');

    let templates;
    try {
      templates = await getMessageTemplates();
    } catch (apiErr) {
      console.error('Meta API error fetching templates:', apiErr);
      // Return empty list with error info instead of 500
      return NextResponse.json({
        templates: [],
        warning: apiErr instanceof Error ? apiErr.message : 'فشل في جلب Templates من Meta',
      });
    }

    let filtered = templates.filter(t => t.status === 'APPROVED');
    if (category) {
      filtered = filtered.filter(t => t.category === category);
    }

    return NextResponse.json({ templates: filtered });
  } catch (error) {
    console.error('Templates fetch error:', error);
    const message = error instanceof Error ? error.message : 'خطأ غير معروف';
    return NextResponse.json({ templates: [], error: message });
  }
}
