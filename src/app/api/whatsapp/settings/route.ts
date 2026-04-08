import { NextRequest, NextResponse } from 'next/server';
import {
  getWhatsAppSettings,
  updateWhatsAppSettings,
  getDistributionSettings,
  updateDistributionSettings,
  getFollowUpSettings,
  updateFollowUpSettings,
} from '@/lib/whatsapp-firestore';

// GET /api/whatsapp/settings — fetch AI + distribution + follow-up settings
export async function GET() {
  try {
    const [aiSettings, distSettings, followUpSettings] = await Promise.all([
      getWhatsAppSettings(),
      getDistributionSettings(),
      getFollowUpSettings(),
    ]);
    return NextResponse.json({ ...aiSettings, ...distSettings, followUp: followUpSettings });
  } catch (error) {
    console.error('Error fetching WhatsApp settings:', error);
    return NextResponse.json({
      aiEnabled: false,
      autoSendEnabled: false,
      distributionEnabled: false,
      distributionMode: 'load_based',
    });
  }
}

// PATCH /api/whatsapp/settings — update AI + distribution settings
export async function PATCH(request: NextRequest) {
  try {
    const body = await request.json();
    const { aiEnabled, autoSendEnabled, distributionEnabled, distributionMode, customInstructions } = body;

    const aiUpdates: Record<string, unknown> = {};
    if (typeof aiEnabled === 'boolean') aiUpdates.aiEnabled = aiEnabled;
    if (typeof autoSendEnabled === 'boolean') aiUpdates.autoSendEnabled = autoSendEnabled;
    if (typeof customInstructions === 'string') aiUpdates.customInstructions = customInstructions;

    const distUpdates: Record<string, unknown> = {};
    if (typeof distributionEnabled === 'boolean') distUpdates.distributionEnabled = distributionEnabled;
    if (distributionMode === 'round_robin' || distributionMode === 'load_based') {
      distUpdates.distributionMode = distributionMode;
    }

    const promises: Promise<void>[] = [];
    if (Object.keys(aiUpdates).length > 0) promises.push(updateWhatsAppSettings(aiUpdates));
    if (Object.keys(distUpdates).length > 0) promises.push(updateDistributionSettings(distUpdates));

    // Follow-up settings
    if (body.followUp) {
      const fuUpdates: Record<string, unknown> = {};
      if (typeof body.followUp.enabled === 'boolean') fuUpdates.enabled = body.followUp.enabled;
      if (Array.isArray(body.followUp.followUps)) fuUpdates.followUps = body.followUp.followUps;
      if (Object.keys(fuUpdates).length > 0) promises.push(updateFollowUpSettings(fuUpdates));
    }

    if (promises.length === 0) {
      return NextResponse.json({ error: 'لا توجد إعدادات للتحديث' }, { status: 400 });
    }

    await Promise.all(promises);
    return NextResponse.json({ success: true, ...aiUpdates, ...distUpdates });
  } catch (error) {
    console.error('Error updating WhatsApp settings:', error);
    return NextResponse.json({ error: 'فشل في تحديث الإعدادات' }, { status: 500 });
  }
}
