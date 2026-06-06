import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { rateLimit } from '@/lib/rate-limiter';
import { extractClientInfo, generateAutoReply, summarizeConversation, translateMessage } from '@/ai/flows/whatsapp-ai';
import { getConversationMessages } from '@/lib/whatsapp-firestore';

// POST /api/whatsapp/ai — AI actions for WhatsApp
export async function POST(request: NextRequest) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;
    // Cost guard: cap AI generation per operator (generous — won't hit normal use).
    const limited = rateLimit(`ai:${op.uid}`, { maxRequests: 60, windowMs: 60_000 });
    if (limited) return limited;
    const body = await request.json();
    const { action, conversationId, clientName, existingClientInfo } = body;

    if (!action || !conversationId) {
      return NextResponse.json(
        { error: 'action و conversationId مطلوبان' },
        { status: 400 }
      );
    }

    // Get conversation messages
    const rawMessages = await getConversationMessages(conversationId, 20);
    if (!rawMessages.length) {
      return NextResponse.json(
        { error: 'لا توجد رسائل في هذه المحادثة' },
        { status: 404 }
      );
    }

    // Format messages for AI
    const formattedMessages = rawMessages
      .map((msg) => {
        const dir = msg.direction === 'inbound' ? 'العميل' : 'CVeeez';
        const content =
          (msg.content as { text?: string })?.text ||
          (msg.content as { caption?: string })?.caption ||
          (msg.content as { templateName?: string })?.templateName ||
          '[مرفق]';
        return `${dir}: ${content}`;
      })
      .join('\n');

    const lastInbound = rawMessages
      .filter((m) => m.direction === 'inbound')
      .pop();

    switch (action) {
      case 'extract': {
        const result = await extractClientInfo({
          messages: formattedMessages,
          existingClientInfo: existingClientInfo || undefined,
        });
        return NextResponse.json({ success: true, data: result });
      }

      case 'suggest-reply': {
        if (!lastInbound) {
          return NextResponse.json(
            { error: 'لا توجد رسالة واردة للرد عليها' },
            { status: 400 }
          );
        }

        const lastMessage =
          (lastInbound.content as { text?: string })?.text ||
          (lastInbound.content as { caption?: string })?.caption ||
          '';

        // Load same rich context the auto-webhook uses, so manual suggestions match its quality.
        let customInstructions: string | undefined;
        try {
          const { getWhatsAppSettings } = await import('@/lib/whatsapp-firestore');
          const settings = await getWhatsAppSettings();
          customInstructions = settings.customInstructions || undefined;
        } catch { /* non-fatal */ }

        let starredExamples = '';
        try {
          const { getStarredReplies } = await import('@/lib/whatsapp-firestore');
          const starred = await getStarredReplies();
          if (starred.length > 0) {
            starredExamples = starred.slice(0, 8).map((s, i) =>
              `مثال ${i + 1}:\nالعميل: ${s.clientMessage}\nالرد الناجح: ${s.moderatorReply}`
            ).join('\n\n');
          }
        } catch { /* non-fatal */ }

        try {
          const { findRelevantSuccessfulExamples, formatExamplesForPrompt } = await import('@/lib/successful-examples');
          const lower = lastMessage.toLowerCase();
          let inferredIntent: 'greeting' | 'pricing' | 'objection' | 'closing' | 'service_request' | 'inquiry' = 'inquiry';
          if (/^(السلام|اهلا|مرحبا|hi|hello)/i.test(lastMessage.trim())) inferredIntent = 'greeting';
          else if (/سعر|تكلفة|كام|بكام/.test(lower)) inferredIntent = 'pricing';
          else if (/مكلف|غالي|خصم/.test(lower)) inferredIntent = 'objection';
          else if (/هبدأ|هدفع|ازاي ادفع|عاوز اشترك/.test(lower)) inferredIntent = 'closing';
          else if (/سيرة|cv|لينكدإن|بورتفوليو/.test(lower)) inferredIntent = 'service_request';

          const relevant = await findRelevantSuccessfulExamples(inferredIntent, lastMessage, 3);
          if (relevant.length > 0) {
            const ragBlock = formatExamplesForPrompt(relevant);
            starredExamples = starredExamples
              ? `${starredExamples}\n\n=== أمثلة من بيعات ناجحة سابقة (تعلّم آلي) ===\n${ragBlock}`
              : ragBlock;
          }
        } catch { /* non-fatal */ }

        try {
          const { matchObjection, formatPlaybookForPrompt } = await import('@/lib/objection-playbook');
          const matched = matchObjection(lastMessage);
          if (matched) {
            starredExamples += `\n\n${formatPlaybookForPrompt([matched])}`;
          }
        } catch { /* non-fatal */ }

        let socialProof: string | undefined;
        try {
          const { getSalesStats, pickSocialProofLine } = await import('@/lib/sales-stats');
          const stats = await getSalesStats();
          socialProof = pickSocialProofLine(stats);
        } catch { /* non-fatal */ }

        try {
          const { getClientHistory, formatHistoryForPrompt } = await import('@/lib/client-history');
          const phoneE164 = conversationId.startsWith('+') ? conversationId : `+${conversationId}`;
          const history = await getClientHistory(phoneE164, conversationId);
          if (history?.isReturningClient) {
            const block = formatHistoryForPrompt(history, clientName);
            if (block) {
              starredExamples = starredExamples ? `${starredExamples}\n\n${block}` : block;
            }
          }
        } catch { /* non-fatal */ }

        try {
          const { detectClientProfile, formatProfileForPrompt } = await import('@/lib/client-profile');
          const detection = detectClientProfile(formattedMessages + ' ' + lastMessage);
          if (detection.confidence > 0) {
            const profileBlock = formatProfileForPrompt(detection);
            if (profileBlock) {
              starredExamples = starredExamples ? `${starredExamples}\n\n${profileBlock}` : profileBlock;
            }
          }
        } catch { /* non-fatal */ }

        let result = await generateAutoReply({
          clientMessage: lastMessage,
          conversationHistory: formattedMessages,
          clientName: clientName || undefined,
          extractedInfo: existingClientInfo || undefined,
          customInstructions,
          starredExamples: starredExamples || undefined,
          socialProof,
        });

        // TIERED MODEL: route high-leverage stages to Claude (matches webhook behavior).
        // Gated on confidence so we don't pay for a 2nd (Claude, ~5x cost) generation
        // when Gemini's reply is already strong. Kill-switch: ENABLE_TIERED_CLAUDE=false.
        const tieredClaudeEnabled = process.env.ENABLE_TIERED_CLAUDE !== 'false';
        const highLeverageStages = ['pricing', 'objection', 'closing'] as const;
        type HighLeverageStage = typeof highLeverageStages[number];
        const claudeWorthIt =
          result.confidence < 0.75 || result.emotionalTone === 'ready_to_buy';
        if (
          tieredClaudeEnabled &&
          result.aiProvider === 'gemini' &&
          result.conversationStage &&
          (highLeverageStages as readonly string[]).includes(result.conversationStage) &&
          claudeWorthIt
        ) {
          try {
            const { generateClaudeReply } = await import('@/ai/flows/claude-closing');
            const claudeOut = await generateClaudeReply({
              clientMessage: lastMessage,
              clientName: clientName || undefined,
              conversationHistory: formattedMessages || undefined,
              customInstructions,
              starredExamples: starredExamples || undefined,
              stage: result.conversationStage as HighLeverageStage,
            });
            if (claudeOut?.reply) {
              result = { ...result, reply: claudeOut.reply };
            }
          } catch { /* fall back to Gemini result */ }
        }

        // Phase 10.2 — Personalized Confirmation on commitment moments
        try {
          const { isCommitmentMessage, ensurePersonalizedConfirmation } = await import('@/lib/commitment-reply');
          if (isCommitmentMessage(lastMessage)) {
            let clientIndustry: string | undefined;
            let jobTitle: string | undefined;
            try {
              const { getFirestore: getFsConv } = await import('firebase-admin/firestore');
              const convDoc = await getFsConv().collection('whatsapp_conversations').doc(conversationId).get();
              const data = convDoc.data() || {};
              clientIndustry = data.clientIndustry as string | undefined;
              jobTitle = (data.extractedClientInfo as { jobTitle?: string } | undefined)?.jobTitle;
            } catch { /* non-fatal */ }
            result = {
              ...result,
              reply: ensurePersonalizedConfirmation(result.reply, {
                clientName: clientName || undefined,
                clientIndustry,
                jobTitle,
              }),
            };
          }
        } catch { /* non-fatal */ }

        return NextResponse.json({ success: true, data: result });
      }

      case 'summarize': {
        const summaryMessages = rawMessages
          .slice(-50)
          .map((msg) => {
            const dir = msg.direction === 'inbound' ? 'عميل' : 'خدمة العملاء';
            const content =
              (msg.content as { text?: string })?.text ||
              (msg.content as { caption?: string })?.caption ||
              '[ميديا]';
            return `[${dir}] ${content}`;
          })
          .join('\n');
        const summaryResult = await summarizeConversation(summaryMessages, clientName || undefined);
        return NextResponse.json({ success: true, data: summaryResult });
      }

      case 'translate': {
        const { text, targetLanguage } = body;
        if (!text) {
          return NextResponse.json({ error: 'text مطلوب' }, { status: 400 });
        }
        const translateResult = await translateMessage(text, targetLanguage || 'ar');
        return NextResponse.json({ success: true, data: translateResult });
      }

      default:
        return NextResponse.json(
          { error: `إجراء غير معروف: ${action}` },
          { status: 400 }
        );
    }
  } catch (error) {
    console.error('WhatsApp AI error:', error);
    const text = error instanceof Error
      ? `${error.name} ${error.message} ${error.stack || ''}`
      : String(error);
    const isQuota = /RESOURCE_EXHAUSTED|429|Too Many Requests|quota|rate-limit|rate limit/i.test(text);
    return NextResponse.json(
      {
        error: isQuota
          ? 'خدمة AI وصلت للحد المؤقت. جرّب بعد دقيقة أو حوّل المحادثة لخدمة العملاء.'
          : 'تعذر تنفيذ طلب AI حاليًا.',
        code: isQuota ? 'ai_quota_exhausted' : 'ai_failed',
        details: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      },
      { status: isQuota ? 429 : 500 }
    );
  }
}
