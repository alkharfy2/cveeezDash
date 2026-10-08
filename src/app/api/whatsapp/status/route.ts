import { NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { getBusinessProfile } from '@/lib/whatsapp-api';
import { getWhatsAppStats } from '@/lib/whatsapp-firestore';

// GET /api/whatsapp/status — Check WhatsApp connection status
export async function GET(request: Request) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;

    const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID || '';
    const maskedId = phoneNumberId.slice(0, 6) + '***';

    // Check API connection
    let connected = false;
    let profileData = null;
    try {
      profileData = await getBusinessProfile();
      connected = true;
    } catch {
      connected = false;
    }

    // Get Firestore stats
    let stats = { conversationCount: 0, messageCount: 0 };
    try {
      stats = await getWhatsAppStats();
    } catch {
      // Firestore may not be initialized yet
    }

    return NextResponse.json({
      phoneNumberId: maskedId,
      connected,
      profile: profileData?.data?.[0] || null,
      conversationCount: stats.conversationCount,
      messageCount: stats.messageCount,
    });
  } catch (error) {
    console.error('WhatsApp status check error:', error);
    return NextResponse.json(
      { error: 'فشل فحص الاتصال' },
      { status: 500 }
    );
  }
}
