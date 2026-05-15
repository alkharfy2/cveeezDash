import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { getApps } from 'firebase-admin/app';

const COLLECTION = 'list_templates';

export interface ListTemplateRow {
  id: string;
  title: string;
  description?: string;
}

export interface ListTemplateSection {
  title: string;
  rows: ListTemplateRow[];
}

export type ListTemplateTrigger =
  | 'services_inquiry'   // client asks about services
  | 'pricing_inquiry'    // client asks about pricing
  | 'delivery_inquiry'   // client asks about delivery time
  | 'manual_only';       // never auto-sent, only manual

export interface ListTemplate {
  id: string;
  name: string;                       // admin-facing label
  trigger: ListTemplateTrigger;
  header: string;
  body: string;
  footer: string;
  buttonText: string;
  sections: ListTemplateSection[];
  enabled: boolean;
  createdBy: string;
  createdByName: string;
  createdAt: number;
  updatedAt: number;
}

export async function listTemplates(opts?: { onlyEnabled?: boolean }): Promise<ListTemplate[]> {
  if (getApps().length === 0) return [];
  try {
    const snap = await getFirestore()
      .collection(COLLECTION)
      .orderBy('updatedAt', 'desc')
      .limit(100)
      .get();
    const items: ListTemplate[] = snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        name: data.name,
        trigger: (data.trigger as ListTemplateTrigger) || 'manual_only',
        header: data.header || '',
        body: data.body || '',
        footer: data.footer || '',
        buttonText: data.buttonText || '',
        sections: Array.isArray(data.sections) ? data.sections : [],
        enabled: data.enabled !== false,
        createdBy: data.createdBy || '',
        createdByName: data.createdByName || 'مستخدم',
        createdAt: (data.createdAt as Timestamp | undefined)?.toMillis?.() || 0,
        updatedAt: (data.updatedAt as Timestamp | undefined)?.toMillis?.() || 0,
      };
    });
    return opts?.onlyEnabled ? items.filter((t) => t.enabled) : items;
  } catch (err) {
    console.warn('[list-templates] list failed', err);
    return [];
  }
}

export async function getTemplate(id: string): Promise<ListTemplate | null> {
  const snap = await getFirestore().collection(COLLECTION).doc(id).get();
  if (!snap.exists) return null;
  const data = snap.data()!;
  return {
    id: snap.id,
    name: data.name,
    trigger: (data.trigger as ListTemplateTrigger) || 'manual_only',
    header: data.header || '',
    body: data.body || '',
    footer: data.footer || '',
    buttonText: data.buttonText || '',
    sections: Array.isArray(data.sections) ? data.sections : [],
    enabled: data.enabled !== false,
    createdBy: data.createdBy || '',
    createdByName: data.createdByName || 'مستخدم',
    createdAt: (data.createdAt as Timestamp | undefined)?.toMillis?.() || 0,
    updatedAt: (data.updatedAt as Timestamp | undefined)?.toMillis?.() || 0,
  };
}

export async function upsertTemplate(input: Partial<ListTemplate> & {
  id?: string;
  name: string;
  trigger: ListTemplateTrigger;
  header: string;
  body: string;
  buttonText: string;
  sections: ListTemplateSection[];
  createdBy: string;
  createdByName: string;
}): Promise<string> {
  const db = getFirestore();
  const now = Timestamp.now();
  const payload = {
    name: input.name,
    trigger: input.trigger,
    header: input.header,
    body: input.body,
    footer: input.footer || '',
    buttonText: input.buttonText,
    sections: input.sections,
    enabled: input.enabled !== false,
    createdBy: input.createdBy,
    createdByName: input.createdByName,
    updatedAt: now,
  };
  if (input.id) {
    await db.collection(COLLECTION).doc(input.id).set(payload, { merge: true });
    return input.id;
  } else {
    const ref = await db.collection(COLLECTION).add({ ...payload, createdAt: now });
    return ref.id;
  }
}

export async function deleteTemplate(id: string): Promise<void> {
  await getFirestore().collection(COLLECTION).doc(id).delete();
}

// Trigger detection — keyword-based, intentionally tight to avoid false positives.
const SERVICE_KW = /(الخدمات|خدماتكم|خدماتكوا|services|بتعملوا|تقدمو|بتقدمو|عندكم|تعرفني|عاوز اعرف|ايه اللي عندكم|محتاج اعرف|بتقدموا)/i;
const PRICING_KW = /(سعر|اسعار|أسعار|تكلفة|كام|بكام|بكم|price|cost|prices)/i;
const DELIVERY_KW = /(تسليم|مدة|متى|بكام يوم|بكم يوم|delivery|when|كم يوم|اسرع|مستعجل)/i;

export function detectTriggerForMessage(text: string): ListTemplateTrigger | null {
  if (!text) return null;
  if (SERVICE_KW.test(text)) return 'services_inquiry';
  if (PRICING_KW.test(text)) return 'pricing_inquiry';
  if (DELIVERY_KW.test(text)) return 'delivery_inquiry';
  return null;
}

/**
 * Picks a template matching the trigger, with anti-spam: skips if same template was
 * sent to this conversation in the last `cooldownMs` ms (default 24h).
 */
export async function pickTemplateForTrigger(
  trigger: ListTemplateTrigger,
  conversationId: string,
  cooldownMs = 24 * 60 * 60 * 1000
): Promise<ListTemplate | null> {
  const templates = await listTemplates({ onlyEnabled: true });
  const matching = templates.filter((t) => t.trigger === trigger);
  if (matching.length === 0) return null;

  // Read cooldown record
  try {
    const db = getFirestore();
    const sentSnap = await db.collection('list_template_sent_log').doc(conversationId).get();
    const recentlySent = (sentSnap.data() || {}) as Record<string, { at?: Timestamp }>;
    const cutoff = Date.now() - cooldownMs;
    const eligible = matching.filter((t) => {
      const ts = recentlySent[t.id]?.at;
      return !ts || ts.toMillis() < cutoff;
    });
    if (eligible.length === 0) return null;
    // Pick randomly among eligible (per user spec: random)
    return eligible[Math.floor(Math.random() * eligible.length)];
  } catch {
    return matching[Math.floor(Math.random() * matching.length)];
  }
}

export async function recordTemplateSent(conversationId: string, templateId: string): Promise<void> {
  try {
    await getFirestore()
      .collection('list_template_sent_log')
      .doc(conversationId)
      .set({ [templateId]: { at: Timestamp.now() } }, { merge: true });
  } catch { /* non-fatal */ }
}
