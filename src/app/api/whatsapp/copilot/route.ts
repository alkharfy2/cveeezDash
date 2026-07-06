import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { rateLimit } from '@/lib/rate-limiter';
import { getConversationMessages } from '@/lib/whatsapp-firestore';
import { generateAutoReply } from '@/ai/flows/whatsapp-ai';
import {
  computeLiveHints,
  getQuickSnippets,
  getCustomSnippets,
  saveCustomSnippets,
  validateModeratorMessage,
  VARIANT_META,
  type CopilotVariant,
  type CopilotSnippet,
} from '@/lib/moderator-copilot';

interface RawMessage {
  direction?: string;
  content?: { text?: string; caption?: string; templateName?: string };
}

function formatHistory(messages: RawMessage[]): string {
  return messages
    .map((m) => {
      const dir = m.direction === 'inbound' ? 'العميل' : 'CVeeez';
      const text =
        m.content?.text || m.content?.caption || m.content?.templateName || '[مرفق]';
      return `${dir}: ${text}`;
    })
    .join('\n');
}

function lastInboundText(messages: RawMessage[]): string {
  const lastInbound = [...messages].reverse().find((m) => m.direction === 'inbound');
  return (
    lastInbound?.content?.text ||
    lastInbound?.content?.caption ||
    ''
  );
}

function inferIntent(text: string): string {
  const lower = text.toLowerCase();
  if (/^(السلام|اهلا|مرحبا|hi|hello)/i.test(text.trim())) return 'greeting';
  if (/سعر|تكلفة|كام|بكام/.test(lower)) return 'pricing';
  if (/مكلف|غالي|خصم|أرخص|هفكر/.test(lower)) return 'objection';
  if (/هبدأ|هدفع|ازاي ادفع|عاوز اشترك|موافق|جاهز/.test(lower)) return 'closing';
  if (/سيرة|cv|لينكدإن|بورتفوليو/.test(lower)) return 'service_request';
  return 'inquiry';
}

async function buildVariantContext(conversationId: string, clientName?: string) {
  const rawMessages = (await getConversationMessages(conversationId, 20)) as RawMessage[];
  const conversationHistory = formatHistory(rawMessages);
  const lastMessage = lastInboundText(rawMessages);

  // Reuse the same enrichment the auto-webhook uses for parity in suggestion quality
  let customInstructions: string | undefined;
  let starredExamples = '';
  let socialProof: string | undefined;

  try {
    const { getWhatsAppSettings } = await import('@/lib/whatsapp-firestore');
    const settings = await getWhatsAppSettings();
    customInstructions = settings.customInstructions || undefined;
  } catch { /* non-fatal */ }

  try {
    const { getStarredReplies } = await import('@/lib/whatsapp-firestore');
    const starred = await getStarredReplies();
    if (starred.length > 0) {
      starredExamples = starred
        .slice(0, 6)
        .map(
          (s, i) =>
            `مثال ${i + 1}:\nالعميل: ${s.clientMessage}\nالرد الناجح: ${s.moderatorReply}`
        )
        .join('\n\n');
    }
  } catch { /* non-fatal */ }

  try {
    const { findRelevantSuccessfulExamples, formatExamplesForPrompt } = await import(
      '@/lib/successful-examples'
    );
    const intent = inferIntent(lastMessage) as
      | 'greeting'
      | 'pricing'
      | 'objection'
      | 'closing'
      | 'service_request'
      | 'inquiry';
    const relevant = await findRelevantSuccessfulExamples(intent, lastMessage, 3);
    if (relevant.length > 0) {
      const ragBlock = formatExamplesForPrompt(relevant);
      starredExamples = starredExamples
        ? `${starredExamples}\n\n=== أمثلة من بيعات ناجحة سابقة ===\n${ragBlock}`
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

  // Field + LinkedIn expertise — keyword-gated (zero tokens when not asked about)
  try {
    const { getFieldKnowledge } = await import('@/lib/field-knowledge');
    const fieldBlock = getFieldKnowledge(lastMessage);
    if (fieldBlock) starredExamples += `\n\n${fieldBlock}`;
  } catch { /* non-fatal */ }
  try {
    const { getLinkedInKnowledge } = await import('@/lib/linkedin-knowledge');
    const liBlock = getLinkedInKnowledge(lastMessage);
    if (liBlock) starredExamples += `\n\n${liBlock}`;
  } catch { /* non-fatal */ }

  try {
    const { getSalesStats, pickSocialProofLine } = await import('@/lib/sales-stats');
    const stats = await getSalesStats();
    socialProof = pickSocialProofLine(stats);
  } catch { /* non-fatal */ }

  try {
    const { detectClientProfile, formatProfileForPrompt } = await import('@/lib/client-profile');
    const detection = detectClientProfile(conversationHistory + ' ' + lastMessage);
    if (detection.confidence > 0) {
      const block = formatProfileForPrompt(detection);
      if (block) starredExamples = starredExamples ? `${starredExamples}\n\n${block}` : block;
    }
  } catch { /* non-fatal */ }

  return {
    clientMessage: lastMessage,
    conversationHistory,
    clientName,
    customInstructions,
    starredExamples: starredExamples || undefined,
    socialProof,
  };
}

export async function POST(request: NextRequest) {
  try {
    const op = await requireOperator(request);
    if (op instanceof NextResponse) return op;
    // Cost guard: cap AI generation per operator (generous — won't hit normal use).
    const limited = rateLimit(`copilot:${op.uid}`, { maxRequests: 60, windowMs: 60_000 });
    if (limited) return limited;
    const body = await request.json();
    const { action, conversationId, clientName, draft, context } = body;

    if (!action) {
      return NextResponse.json({ error: 'action مطلوب' }, { status: 400 });
    }

    switch (action) {
      case 'variants': {
        if (!conversationId) {
          return NextResponse.json({ error: 'conversationId مطلوب' }, { status: 400 });
        }

        const input = await buildVariantContext(conversationId, clientName);

        if (!input.clientMessage) {
          return NextResponse.json(
            { error: 'لا توجد رسالة واردة للرد عليها' },
            { status: 400 }
          );
        }

        // ONE context-aware reply from the SAME low-pressure engine the auto-webhook
        // uses (generateAutoReply) — so the suggestion matches exactly what the AI
        // would send, and inherits its full fallback chain (Gemini → Zen → Groq →
        // NVIDIA → deterministic). Replaces the old 3-style warm/value/closing menu,
        // which forced a "closing/value" variant even when the moment called for calm.
        let reply: string;
        try {
          const out = await generateAutoReply(input);
          reply = (out.reply || '').trim();
        } catch (genErr) {
          const errText = genErr instanceof Error ? `${genErr.name}: ${genErr.message}` : String(genErr);
          const isQuota = /RESOURCE_EXHAUSTED|429|Too Many Requests|quota|rate-limit|rate limit/i.test(errText);
          console.warn('[copilot] reply generation failed:', errText);
          return NextResponse.json(
            {
              error: isQuota
                ? 'خدمة AI وصلت للحد المؤقت. جرّب بعد دقيقة.'
                : 'تعذر توليد الرد حاليًا.',
              code: isQuota ? 'ai_quota_exhausted' : 'ai_failed',
              details: errText,
            },
            { status: isQuota ? 429 : 500 }
          );
        }

        if (!reply) {
          return NextResponse.json(
            { error: 'تعذر توليد الرد حاليًا.', code: 'ai_failed' },
            { status: 500 }
          );
        }

        const variants: CopilotVariant[] = [{
          style: 'reply',
          label: VARIANT_META.reply.label,
          emoji: VARIANT_META.reply.emoji,
          description: VARIANT_META.reply.description,
          reply,
        }];

        return NextResponse.json({ success: true, data: { variants } });
      }

      case 'hints': {
        if (!conversationId) {
          return NextResponse.json({ error: 'conversationId مطلوب' }, { status: 400 });
        }
        const result = await computeLiveHints(conversationId);
        return NextResponse.json({ success: true, data: result });
      }

      case 'snippets': {
        const intent = typeof body.intent === 'string' ? body.intent : undefined;
        const snippets = await getQuickSnippets({ intent });
        return NextResponse.json({ success: true, data: { snippets } });
      }

      // Return ONLY the admin-managed custom snippets (for the management UI).
      case 'getCustomSnippets': {
        const snippets = await getCustomSnippets();
        return NextResponse.json({ success: true, data: { snippets } });
      }

      // Overwrite the full custom-snippets array (add/edit/delete via full-array save).
      case 'saveCustomSnippets': {
        const incoming = Array.isArray(body.snippets) ? (body.snippets as CopilotSnippet[]) : null;
        if (!incoming) {
          return NextResponse.json({ error: 'snippets must be array' }, { status: 400 });
        }
        // Sanitize + keep only custom entries (id prefixed cs_) to avoid clobbering static ids.
        const clean: CopilotSnippet[] = incoming
          .filter((s) => s && typeof s.label === 'string' && typeof s.text === 'string' && s.label.trim() && s.text.trim())
          .map((s) => ({
            id: s.id && String(s.id).startsWith('cs_') ? s.id : `cs_${Date.now()}_${Math.round(Math.random() * 1e6)}`,
            label: String(s.label).trim().slice(0, 40),
            text: String(s.text).trim().slice(0, 1200),
            category: (['sample', 'pricing', 'objection', 'closing', 'trust', 'discovery'] as const).includes(s.category)
              ? s.category
              : 'discovery',
          }));
        await saveCustomSnippets(clean);
        return NextResponse.json({ success: true, data: { snippets: clean } });
      }

      case 'validate': {
        if (typeof draft !== 'string') {
          return NextResponse.json({ error: 'draft مطلوب' }, { status: 400 });
        }
        const validation = validateModeratorMessage(draft, context || {});
        return NextResponse.json({ success: true, data: validation });
      }

      default:
        return NextResponse.json(
          { error: `إجراء غير معروف: ${action}` },
          { status: 400 }
        );
    }
  } catch (error) {
    console.error('Copilot API error:', error);
    const text = error instanceof Error
      ? `${error.name} ${error.message}`
      : String(error);
    const isQuota = /RESOURCE_EXHAUSTED|429|Too Many Requests|quota|rate-limit|rate limit/i.test(text);
    return NextResponse.json(
      {
        error: isQuota
          ? 'خدمة AI وصلت للحد المؤقت. جرّب بعد دقيقة.'
          : 'تعذر تنفيذ طلب Co-Pilot حاليًا.',
        code: isQuota ? 'ai_quota_exhausted' : 'copilot_failed',
        details: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      },
      { status: isQuota ? 429 : 500 }
    );
  }
}
