// Build academy personas from REAL `purchased` conversations — SERVER ONLY.
// Only sale-completed conversations are used: they're proven-winnable and carry the
// real winning close as grading ground truth (owner decision — see P2P3 spec §2).
import { FieldValue } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { redactText, marketFromPhone } from '@/lib/academy/redact';
import type { AcademyPersona, PersonaArchetype, PersonaTurn } from '@/lib/types/academy';

const RX = {
  objection: /غالي|غالية|مكلف|مكلفة|السعر عالي|خصم|رخيص/,
  hesitant: /هفكر|مش متأكد|هشوف|بفكر|مش عارف/,
  urgent: /ضروري|مستعجل|النهارده|النهاردة|بكرا|بسرعة|مقابلة قريب/,
  gulf: /الخليج|السعودية|الرياض|جدة|جده|gulf|ksa/i,
  upsell: /linkedin|لينكد|بورتفوليو|portfolio|باقة|الشاملة/i,
};

function classify(customerText: string, market: string): PersonaArchetype {
  if (market === 'SA' || RX.gulf.test(customerText)) return 'gulf';
  if (RX.objection.test(customerText)) return 'objector_bought';
  if (RX.hesitant.test(customerText)) return 'hesitant_bought';
  if (RX.urgent.test(customerText)) return 'urgent';
  if (RX.upsell.test(customerText)) return 'upsell';
  return 'direct';
}

const DIFFICULTY: Record<PersonaArchetype, 1 | 2 | 3 | 4 | 5> = {
  direct: 1, urgent: 2, upsell: 3, hesitant_bought: 3, gulf: 4, objector_bought: 4,
};

export interface ExtractResult { created: number; skipped: number; scanned: number; }

export async function extractPersonasFromPurchased(limit = 60): Promise<ExtractResult> {
  const db = getAdminDb();
  const snap = await db
    .collection('whatsapp_conversations')
    .where('tags', 'array-contains', 'purchased')
    .limit(limit)
    .get();

  let created = 0;
  let skipped = 0;

  for (const conv of snap.docs) {
    try {
      const c = conv.data() as Record<string, unknown>;
      const msgsSnap = await db
        .collection('whatsapp_messages')
        .where('conversationId', '==', conv.id)
        .orderBy('timestamp', 'asc')
        .limit(80)
        .get();
      if (msgsSnap.size < 4) { skipped++; continue; }

      const realName = c.clientName as string | undefined;
      const realPhone = c.clientPhone as string | undefined;
      const market = marketFromPhone(realPhone);

      const real: PersonaTurn[] = [];
      const redacted: PersonaTurn[] = [];
      let customerText = '';

      for (const m of msgsSnap.docs) {
        const md = m.data() as { direction?: string; content?: { text?: string; transcription?: string } };
        const text = (md.content?.text || md.content?.transcription || '').toString().trim();
        if (!text) continue;
        const role: PersonaTurn['role'] = md.direction === 'inbound' ? 'customer' : 'moderator';
        real.push({ role, text });
        redacted.push({ role, text: redactText(text, realName, realPhone) });
        if (role === 'customer') customerText += ' ' + text;
      }
      if (real.length < 4) { skipped++; continue; }

      const archetype = classify(customerText, market);
      // Opening MUST come from the redacted copy — it becomes the sim's first turn and is sent
      // to the AI customer + grader (using `real` here leaked the customer's real name/phone).
      const opening = redacted.find((t) => t.role === 'customer')?.text || '';
      const closeReference = redacted.filter((t) => t.role === 'moderator').slice(-4).map((t) => t.text);

      const persona: AcademyPersona = {
        archetype,
        sourceMode: 'replay',
        label: '📁 محادثة حقيقية — تدريب داخلي (سرّي)',
        profile: (c.clientProfile as string) || null,
        industry: (c.clientIndustry as string) || null,
        market,
        difficulty: DIFFICULTY[archetype],
        openingMessage: opening,
        replayTranscript: real,
        redactedTranscript: redacted,
        closeReference,
        sourceConversationId: conv.id,
        createdAt: FieldValue.serverTimestamp() as unknown as AcademyPersona['createdAt'],
      };
      // Deterministic doc id → re-running updates in place (idempotent).
      await db.collection('academy_personas').doc(conv.id).set(persona);
      created++;
    } catch {
      skipped++;
    }
  }

  return { created, skipped, scanned: snap.size };
}
