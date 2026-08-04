import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from "@/lib/api-auth";
import {
  getWhatsAppSettings,
  updateWhatsAppSettings,
  getDistributionSettings,
  updateDistributionSettings,
  getFollowUpSettings,
  updateFollowUpSettings,
  getTaskTemplateMap,
  updateTaskTemplateMap,
} from '@/lib/whatsapp-firestore';
import { getSmartFollowUpSettings, updateSmartFollowUpSettings } from '@/lib/whatsapp/settings';

// GET /api/whatsapp/settings — fetch AI + distribution + follow-up + window settings
export async function GET(request: Request) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;
    const [aiSettings, distSettings, followUpSettings, taskTemplateMap, smartFollowUp] = await Promise.all([
      getWhatsAppSettings(),
      getDistributionSettings(),
      getFollowUpSettings(),
      getTaskTemplateMap(),
      getSmartFollowUpSettings(),
    ]);

    // Gateway brands (seed-merged) + live coverage status, so the settings page can show
    // "who is answering RIGHT NOW" instead of making the owner derive it from six toggles.
    let gatewayBrands: Array<{ id: string; label: string; aiEnabled: boolean; autoSendEnabled: boolean }> = [];
    let liveStatus: Record<string, unknown> = {};
    try {
      const [{ GATEWAY_BRAND_SEEDS, resolveBrand }, { loadRuntimeGatewayBrands }] = await Promise.all([
        import('@/lib/gateway/brands'),
        import('@/lib/gateway/gateway-ai'),
      ]);
      const runtime = await loadRuntimeGatewayBrands();
      const ids = [...new Set([...GATEWAY_BRAND_SEEDS.map((b) => b.id), ...runtime.map((b) => b.id)])];
      gatewayBrands = ids.map((id) => {
        const b = resolveBrand(id, runtime);
        return { id, label: b.label, aiEnabled: b.aiEnabled === true, autoSendEnabled: b.autoSendEnabled === true };
      });
    } catch { /* non-fatal — page renders without the gateway section */ }
    try {
      const { getShiftConfig, getCurrentShiftSlot } = await import('@/lib/shift-service');
      const slot = getCurrentShiftSlot(await getShiftConfig());
      liveStatus = {
        shift: slot.shift,                       // 'morning' | 'evening' | 'night' | null
        cairoHour: slot.hour ?? null,
        // The AI takes a shift when its roster is empty; evening additionally needs the flag.
        aiCoversNow:
          aiSettings.aiEnabled &&
          (slot.shift === 'night' || slot.shift === null ||
            (slot.shift === 'evening' && (distSettings as { eveningAiEnabled?: boolean }).eveningAiEnabled !== false)),
      };
    } catch { /* non-fatal */ }

    return NextResponse.json({
      ...aiSettings, ...distSettings,
      followUp: followUpSettings, taskTemplates: taskTemplateMap, smartFollowUp,
      gatewayBrands, liveStatus,
    });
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
    if (typeof body.nightSaleEnabled === 'boolean') aiUpdates.nightSaleEnabled = body.nightSaleEnabled;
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
    if (typeof body.eveningAiEnabled === 'boolean') distUpdates.eveningAiEnabled = body.eveningAiEnabled;

    // Gateway brand toggles: { gatewayBrands: { cveeez: { aiEnabled?, autoSendEnabled? } } }.
    // The stored doc REPLACES the code seed in resolveBrand, so a doc created here must carry the
    // full seed fields — a doc holding only the toggled flag would make label/aiEnabled undefined
    // and silently break the inbox badge + the AI gate (same trap apply-config avoided).
    let gatewayPromise: Promise<unknown> | null = null;
    if (body.gatewayBrands && typeof body.gatewayBrands === 'object') {
      gatewayPromise = (async () => {
        const [{ getSeedBrand }, { getAdminDb }] = await Promise.all([
          import('@/lib/gateway/brands'),
          import('@/lib/firebase-admin'),
        ]);
        const { Timestamp } = await import('firebase-admin/firestore');
        const db = getAdminDb();
        for (const [id, flagsRaw] of Object.entries(body.gatewayBrands as Record<string, unknown>)) {
          const flags = flagsRaw as { aiEnabled?: unknown; autoSendEnabled?: unknown };
          const updates: Record<string, unknown> = {};
          if (typeof flags.aiEnabled === 'boolean') updates.aiEnabled = flags.aiEnabled;
          if (typeof flags.autoSendEnabled === 'boolean') updates.autoSendEnabled = flags.autoSendEnabled;
          if (!Object.keys(updates).length) continue;
          const existing = await db.collection('gateway_brands').doc(id).get();
          const seed = getSeedBrand(id);
          if (!existing.exists && !seed) continue; // unknown brand id — nothing safe to mirror
          await db.collection('gateway_brands').doc(id).set({
            ...(existing.exists ? {} : {
              label: seed!.label, color: seed!.color, bubbleClass: seed!.bubbleClass,
              badgeClass: seed!.badgeClass, aiEnabled: seed!.aiEnabled,
              officialChannel: seed!.officialChannel, isSeed: true,
              createdBy: 'settings-page', createdAt: Timestamp.now(),
            }),
            ...updates,
          }, { merge: true });
        }
      })();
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
      if (typeof body.smartFollowUp.followUpWhileEscalated === 'boolean') sfUpdates.followUpWhileEscalated = body.smartFollowUp.followUpWhileEscalated;
      if (typeof body.smartFollowUp.followUpWithoutStage === 'boolean') sfUpdates.followUpWithoutStage = body.smartFollowUp.followUpWithoutStage;
      if (Object.keys(sfUpdates).length > 0) promises.push(updateSmartFollowUpSettings(sfUpdates));
    }

    if (promises.length === 0 && !gatewayPromise) {
      return NextResponse.json({ error: 'لا توجد إعدادات للتحديث' }, { status: 400 });
    }

    await Promise.all(gatewayPromise ? [...promises, gatewayPromise] : promises);
    return NextResponse.json({ success: true, ...aiUpdates, ...distUpdates });
  } catch (error) {
    console.error('Error updating WhatsApp settings:', error);
    return NextResponse.json({ error: 'فشل في تحديث الإعدادات' }, { status: 500 });
  }
}
