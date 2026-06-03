import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from "@/lib/api-auth";
import {
  getWhatsAppSettings,
  updateWhatsAppSettings,
  getDistributionSettings,
  updateDistributionSettings,
  getFollowUpSettings,
  updateFollowUpSettings,
  getWindowReopenSettings,
  updateWindowReopenSettings,
  getTaskTemplateMap,
  updateTaskTemplateMap,
} from '@/lib/whatsapp-firestore';
import { getSmartFollowUpSettings, updateSmartFollowUpSettings } from '@/lib/whatsapp/settings';

// GET /api/whatsapp/settings — fetch AI + distribution + follow-up + window settings
export async function GET(request: Request) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;
    const [aiSettings, distSettings, followUpSettings, windowSettings, taskTemplateMap, smartFollowUp] = await Promise.all([
      getWhatsAppSettings(),
      getDistributionSettings(),
      getFollowUpSettings(),
      getWindowReopenSettings(),
      getTaskTemplateMap(),
      getSmartFollowUpSettings(),
    ]);
    return NextResponse.json({ ...aiSettings, ...distSettings, followUp: followUpSettings, window: windowSettings, taskTemplates: taskTemplateMap, smartFollowUp });
  } catch (error) {
    console.error('Error fetching WhatsApp settings:', error);
    return NextResponse.json({
      aiEnabled: false,
      autoSendEnabled: false,
      distributionEnabled: false,
      distributionMode: 'load_based',
      aiScheduleEnabled: false,
      aiScheduleStart: '10:00',
      aiScheduleEnd: '20:00',
      aiScheduleTimezone: 'Africa/Cairo',
    });
  }
}

// PATCH /api/whatsapp/settings — update AI + distribution settings
export async function PATCH(request: NextRequest) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;
    const body = await request.json();
    const { aiEnabled, autoSendEnabled, distributionEnabled, distributionMode, customInstructions } = body;

    const aiUpdates: Record<string, unknown> = {};
    if (typeof aiEnabled === 'boolean') aiUpdates.aiEnabled = aiEnabled;
    if (typeof autoSendEnabled === 'boolean') aiUpdates.autoSendEnabled = autoSendEnabled;
    if (typeof customInstructions === 'string') aiUpdates.customInstructions = customInstructions;

    const distUpdates: Record<string, unknown> = {};
    if (typeof distributionEnabled === 'boolean') distUpdates.distributionEnabled = distributionEnabled;
    if (distributionMode === 'round_robin' || distributionMode === 'load_based' || distributionMode === 'hybrid') {
      distUpdates.distributionMode = distributionMode;
    }
    if (typeof body.hybridIncludeAi === 'boolean') distUpdates.hybridIncludeAi = body.hybridIncludeAi;
    if (typeof body.hybridAiConfidenceThreshold === 'number') distUpdates.hybridAiConfidenceThreshold = body.hybridAiConfidenceThreshold;
    if (typeof body.autoPolicySendEnabled === 'boolean') distUpdates.autoPolicySendEnabled = body.autoPolicySendEnabled;
    if (typeof body.aiScheduleEnabled === 'boolean') distUpdates.aiScheduleEnabled = body.aiScheduleEnabled;
    if (typeof body.aiScheduleStart === 'string' && /^([01]\d|2[0-3]):([0-5]\d)$/.test(body.aiScheduleStart)) {
      distUpdates.aiScheduleStart = body.aiScheduleStart;
    }
    if (typeof body.aiScheduleEnd === 'string' && /^([01]\d|2[0-3]):([0-5]\d)$/.test(body.aiScheduleEnd)) {
      distUpdates.aiScheduleEnd = body.aiScheduleEnd;
    }
    if (typeof body.aiScheduleTimezone === 'string' && body.aiScheduleTimezone.trim()) {
      distUpdates.aiScheduleTimezone = body.aiScheduleTimezone.trim();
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

    // Window reopen settings
    if (body.window) {
      const winUpdates: Record<string, unknown> = {};
      if (typeof body.window.autoTemplateOnWindowClose === 'boolean') winUpdates.autoTemplateOnWindowClose = body.window.autoTemplateOnWindowClose;
      if (typeof body.window.windowCloseTemplateName === 'string') winUpdates.windowCloseTemplateName = body.window.windowCloseTemplateName;
      if (typeof body.window.windowCloseTemplateLanguage === 'string') winUpdates.windowCloseTemplateLanguage = body.window.windowCloseTemplateLanguage;
      if (typeof body.window.windowCloseMaxRetries === 'number') winUpdates.windowCloseMaxRetries = body.window.windowCloseMaxRetries;
      if (typeof body.window.windowCloseDelayMinutes === 'number') winUpdates.windowCloseDelayMinutes = body.window.windowCloseDelayMinutes;
      if (typeof body.window.proactiveBeforeCloseHours === 'number') winUpdates.proactiveBeforeCloseHours = body.window.proactiveBeforeCloseHours;
      if (Object.keys(winUpdates).length > 0) promises.push(updateWindowReopenSettings(winUpdates));
    }

    // Task-status template map
    if (body.taskTemplates) {
      const ttUpdates: Record<string, unknown> = {};
      if (typeof body.taskTemplates.enabled === 'boolean') ttUpdates.enabled = body.taskTemplates.enabled;
      if (typeof body.taskTemplates.delayMinutes === 'number') ttUpdates.delayMinutes = body.taskTemplates.delayMinutes;
      if (typeof body.taskTemplates.language === 'string') ttUpdates.language = body.taskTemplates.language;
      if (body.taskTemplates.templates && typeof body.taskTemplates.templates === 'object') {
        ttUpdates.templates = body.taskTemplates.templates;
      }
      if (Object.keys(ttUpdates).length > 0) promises.push(updateTaskTemplateMap(ttUpdates));
    }

    // Smart in-window follow-up settings (free-form AI, zero templates)
    if (body.smartFollowUp) {
      const sfUpdates: Record<string, unknown> = {};
      if (typeof body.smartFollowUp.enabled === 'boolean') sfUpdates.enabled = body.smartFollowUp.enabled;
      if (body.smartFollowUp.segments && typeof body.smartFollowUp.segments === 'object') sfUpdates.segments = body.smartFollowUp.segments;
      if (typeof body.smartFollowUp.quietHoursStart === 'number') sfUpdates.quietHoursStart = body.smartFollowUp.quietHoursStart;
      if (typeof body.smartFollowUp.quietHoursEnd === 'number') sfUpdates.quietHoursEnd = body.smartFollowUp.quietHoursEnd;
      if (Object.keys(sfUpdates).length > 0) promises.push(updateSmartFollowUpSettings(sfUpdates));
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
