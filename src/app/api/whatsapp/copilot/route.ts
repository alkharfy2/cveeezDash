import { NextRequest, NextResponse } from 'next/server';
import { requireOperator } from '@/lib/api-auth';
import { rateLimit } from '@/lib/rate-limiter';
import { getConversationMessages } from '@/lib/whatsapp-firestore';
import {
  generateWarmVariant,
  generateValueVariant,
  generateClosingVariant,
} from '@/ai/flows/copilot-variants';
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

        const settledResults = await Promise.allSettled([
          generateWarmVariant(input),
          generateValueVariant(input),
          generateClosingVariant(input),
        ]);

        const styles: ('warm' | 'value' | 'closing')[] = ['warm', 'value', 'closing'];
        const variants: CopilotVariant[] = [];
        const errors: string[] = [];

        settledResults.forEach((result, i) => {
          const style = styles[i];
          const meta = VARIANT_META[style];
          if (result.status === 'fulfilled' && result.value?.reply) {
            variants.push({
              style,
              label: meta.label,
              emoji: meta.emoji,
              description: meta.description,
              reply: result.value.reply,
            });
          } else {
            const err = result.status === 'rejected'
              ? (result.reason instanceof Error ? result.reason.message : String(result.reason))
              : 'empty_reply';
            errors.push(`${style}: ${err}`);
            console.warn(`[copilot] ${style} variant failed:`, err);
          }
        });

        if (variants.length === 0) {
          const isQuota = errors.some((e) => /RESOURCE_EXHAUSTED|429|quota|rate-limit|rate limit/i.test(e));
          return NextResponse.json(
            {
              error: isQuota
                ? 'خدمة AI وصلت للحد المؤقت. جرّب بعد دقيقة.'
                : 'تعذر توليد الردود حاليًا.',
              code: isQuota ? 'ai_quota_exhausted' : 'ai_failed',
              details: errors.join(' | '),
            },
            { status: isQuota ? 429 : 500 }
          );
        }

        return NextResponse.json({ success: true, data: { variants, errors: errors.length ? errors : undefined } });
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
