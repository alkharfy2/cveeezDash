/**
 * Layer A — purpose-built WRITE tools. Registered on the **admin** MCP server only.
 *
 * Design rules enforced here:
 *
 * 1. Every write goes through `assertWritable` / `assertFieldsWritable` from
 *    `./registry`, so the owner-approved collection and field locks apply even to
 *    these hand-written tools. The Admin SDK bypasses `firestore.rules` entirely —
 *    the registry is the ONLY thing standing between the model and the data.
 * 2. Field names are copied verbatim from the existing dashboard writers. A typo'd
 *    field silently creates junk that no dashboard query will ever surface, so when
 *    in doubt a field is left out rather than guessed.
 * 3. Dates are always written as Firestore `Timestamp`s (never ISO strings) because
 *    every reader in the app does `.toDate()` / range queries on them.
 * 4. Every tool re-reads the document after writing and returns it, so the model can
 *    confirm what actually landed instead of trusting its own payload.
 *
 * DELIBERATELY ABSENT: task delivery and payment recording. Those run through the
 * hardened `/api/tasks/deliver` and `/api/tasks/add-payment` endpoints, which enforce
 * the "no delivery without payment" gate inside a Firestore transaction and write an
 * append-only override audit. Re-implementing them here would bypass the gate, so
 * there is no MCP tool for them at all.
 */

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import type { DocumentReference, Firestore } from 'firebase-admin/firestore';
import { getAdminDb } from '@/lib/firebase-admin';
import { effectiveSlaHours } from '@/lib/sla';
import type { Service } from '@/lib/types';
import { McpToolError } from './errors';
import { assertFieldsWritable, assertWritable, type McpCollectionMeta } from './registry';
import { docToJson, guarded } from './serialize';

/* ------------------------------------------------------------------ */
/* Enum vocabularies — copied from src/lib/types/*.ts. Keep in sync.    */
/* ------------------------------------------------------------------ */

/** `ServiceType` — src/lib/types/task.ts */
const SERVICE_TYPES = [
  'سيرة ذاتية (ATS)',
  'سيرة ذاتية (Standard)',
  'تحسين بروفايل لينكدإن',
  'سيرة ذاتية بنمط Europass',
  'بورتفوليو أعمال',
  'تنسيق وتجهيز 10 مواقع توظيف',
  'تعديل/تحسين السيرة',
  'سيرة ذاتية بنمط الخليج',
] as const;

/** `LanguageType` — src/lib/types/task.ts */
const LANGUAGE_TYPES = [
  'عربي',
  'إنجليزي',
  'ثنائي (ع+E)',
  'فرنسي',
  'ألماني',
  'صيني',
  'ياباني',
  'روسي',
  'برتغالي',
] as const;

/** `DeliveryTimeType` — src/lib/types/task.ts */
const DELIVERY_TIMES = ['3 ساعات', '6 ساعات', '12 ساعة', '24 ساعة', '48 ساعة', '72 ساعة'] as const;

/**
 * `TaskStatus` minus the three delivered states.
 *
 * `submitted` / `to_review` / `done` are intentionally NOT offered: entering them is
 * the delivery event that `/api/tasks/deliver` gates on payment. Letting MCP set them
 * directly would mark an unpaid task as delivered.
 */
const WRITABLE_TASK_STATUSES = ['new', 'in_progress', 'cancelled', 'revision', 'rejected'] as const;

/** `TaskPriority` — src/lib/types/task.ts */
const TASK_PRIORITIES = ['low', 'medium', 'high'] as const;

/** `ClientTier` — src/lib/types/task.ts */
const CLIENT_TIERS = ['regular', 'silver', 'gold', 'vip', 'platinum'] as const;

/** `LeadStage` — src/lib/types/whatsapp.ts */
const LEAD_STAGES = ['new', 'in_conversation', 'thinking', 'sold', 'lost'] as const;

/** `LeadSource` — src/lib/types/whatsapp.ts */
const LEAD_SOURCES = ['facebook', 'instagram', 'whatsapp', 'referral', 'website', 'other'] as const;

/** `WhatsAppConversationStatus` — src/lib/types/whatsapp.ts */
const CONVERSATION_STATUSES = ['active', 'waiting', 'resolved'] as const;

/**
 * Inbox channel → conversation collection + the field that channel stores the
 * assignee in.
 *
 * ⚠️ The sales (PromptMaster) channel is the odd one out: `/api/whatsapp/
 * conversations-sales` writes `assignedModeratorId`, while every other channel
 * writes `assignedModerator`. Writing the wrong one leaves the thread visibly
 * unassigned in that channel's inbox.
 */
const CONVERSATION_CHANNELS = {
  official: { collection: 'whatsapp_conversations', moderatorField: 'assignedModerator' },
  sales: { collection: 'sales_whatsapp_conversations', moderatorField: 'assignedModeratorId' },
  gateway: { collection: 'gateway_conversations', moderatorField: 'assignedModerator' },
  messenger: { collection: 'messenger_conversations', moderatorField: 'assignedModerator' },
} as const;

type ChannelKey = keyof typeof CONVERSATION_CHANNELS;

const CHANNEL_ENUM = ['official', 'sales', 'gateway', 'messenger'] as const;

/**
 * Channels that actually have a `notes` subcollection. Messenger is excluded on
 * purpose — `src/lib/whatsapp/conversations.ts` only ever writes notes under the
 * official, sales and gateway conversation collections.
 */
const NOTE_CHANNEL_ENUM = ['official', 'sales', 'gateway'] as const;

const CHANNEL_DESCRIPTION =
  'Which inbox the conversation lives in. "official" = whatsapp_conversations (the main cveeez WhatsApp Business number, ids are digits-only phone numbers). ' +
  '"sales" = sales_whatsapp_conversations (the PromptMaster number). ' +
  '"gateway" = gateway_conversations (WAHA / moderator personal numbers, ids look like "session__phone"). ' +
  '"messenger" = messenger_conversations (Facebook Messenger, ids are PSIDs, NOT phone numbers).';

/* ------------------------------------------------------------------ */
/* Shared helpers                                                       */
/* ------------------------------------------------------------------ */

function db(): Firestore {
  return getAdminDb();
}

/** Parses a caller-supplied ISO-8601 string into a Firestore Timestamp, or throws. */
function isoToTimestamp(iso: string, field: string): Timestamp {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) {
    throw new McpToolError(
      `${field} must be an ISO-8601 date-time string such as "2026-08-01T15:00:00Z" — received "${iso}".`,
    );
  }
  return Timestamp.fromDate(new Date(ms));
}

/**
 * Verifies a staff uid exists and returns its display name.
 *
 * This is an internal validation read against `users`, not an exposure of the
 * collection: only the `name` string ever reaches the model. Assignment fields are
 * denormalised (`assignedModerator` + `assignedModeratorName`) throughout the app,
 * and an id that matches no user doc produces a task/lead/thread that never appears
 * in anyone's dashboard — so an unknown id is a hard error, not a warning.
 */
async function resolveStaffName(uid: string, label: string): Promise<string> {
  const snap = await db().collection('users').doc(uid).get();
  if (!snap.exists) {
    throw new McpToolError(
      `${label} "${uid}" is not an existing users/{uid} document id. Look the person up with the read tools first — assigning an unknown id creates a record nobody can see. Nothing was written.`,
    );
  }
  const data = snap.data() as { name?: unknown } | undefined;
  const name = typeof data?.name === 'string' ? data.name.trim() : '';
  return name || 'Unknown';
}

/** Re-reads a document after a write so the tool result reflects what actually landed. */
async function readBack(ref: DocumentReference, meta: McpCollectionMeta): Promise<Record<string, unknown>> {
  const snap = await ref.get();
  return docToJson(snap, meta);
}

/** Fetches a document that must already exist, or throws a model-actionable error. */
async function requireDoc(collection: string, id: string, label: string): Promise<DocumentReference> {
  const trimmed = id.trim();
  if (!trimmed) throw new McpToolError(`${label} is required and cannot be empty. Nothing was written.`);
  const ref = db().collection(collection).doc(trimmed);
  const snap = await ref.get();
  if (!snap.exists) {
    throw new McpToolError(`No document ${collection}/${trimmed} exists. Nothing was written.`);
  }
  return ref;
}

/** Rejects a no-op update instead of silently bumping `updatedAt`. */
function requireChanges(changes: Record<string, unknown>, tool: string, fields: string): void {
  if (Object.keys(changes).length === 0) {
    throw new McpToolError(`${tool} needs at least one field to change (${fields}). Nothing was written.`);
  }
}

/** Resolves a channel key to its collection + assignee field, validating the doc exists. */
async function requireConversation(
  channel: ChannelKey,
  conversationId: string,
): Promise<{ ref: DocumentReference; meta: McpCollectionMeta; moderatorField: string; collection: string }> {
  const cfg = CONVERSATION_CHANNELS[channel];
  const meta = assertWritable(cfg.collection);
  const ref = await requireDoc(cfg.collection, conversationId, 'conversationId');
  return { ref, meta, moderatorField: cfg.moderatorField, collection: cfg.collection };
}

const NO_ACTIVITY_LOG_NOTE =
  'No `activities` audit entry was written: the activities collection is an append-only audit log that MCP is not allowed to write to. This change will therefore not appear in the dashboard activity feed.';

/* ------------------------------------------------------------------ */
/* Registration                                                         */
/* ------------------------------------------------------------------ */

export function registerWriteTools(server: McpServer): void {
  // Every tool in this file mutates the database (create/update/assign/…), none is
  // destructive or read-only. Inject a COMPLETE, explicit annotation set into each one:
  // clients classify a tool's operation type from these hints, and an absent/partial set
  // makes that classification non-deterministic (Notion, for one, then rejects the tool
  // with "operation type has changed since the last admin approval"). `register` below is
  // a thin wrapper over server.registerTool that adds the annotations; all calls use it.
  const WRITE_ANN = {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false,
  };
  const rawRegisterTool = server.registerTool.bind(server);
  const register = ((name: string, config: Record<string, unknown>, handler: unknown) =>
    (rawRegisterTool as (n: string, c: unknown, h: unknown) => unknown)(
      name,
      { annotations: WRITE_ANN, ...config },
      handler,
    )) as typeof server.registerTool;

  /* ---------------------------------------------------------------- */
  /* Tasks                                                             */
  /* ---------------------------------------------------------------- */

  register(
    'create_task',
    {
      title: 'Create a task (customer order)',
      description:
        'Creates a new document in `tasks` — the hub record for one customer order (CV, LinkedIn profile, portfolio, …). ' +
        'The task is created with status "new", priority "medium", createdBy/createdVia "mcp", and a due date. ' +
        'MONEY IS NOT SET: financialTotal / financialPaid / financialRemaining / paymentStatus are write-locked for MCP, so the task lands with no price. ' +
        'Until someone sets the amount in the dashboard the delivery gate treats it as a free internal task (total 0 ⇒ deliverable without payment). Tell the user to set the price. ' +
        'Delivery and payment recording are intentionally not available via MCP — they run server-side safety checks (the no-delivery-without-payment gate); do them in the dashboard.',
      inputSchema: {
        clientName: z.string().min(1).describe('Customer full name as it should appear on the task and in messages, e.g. "أحمد محمود".'),
        clientPhone: z
          .string()
          .min(1)
          .describe(
            'Customer phone number. Store it in the same format the rest of the record uses — Egyptian local "01XXXXXXXXX" or international "201XXXXXXXXX". This is what links the task to conversations and payments, so a wrong format breaks the join.',
          ),
        services: z
          .array(
            z.object({
              type: z.enum(SERVICE_TYPES).describe('The service being ordered. Must be one of the exact Arabic service names — these strings are matched literally by pricing, SLA and payroll code.'),
              language: z.enum(LANGUAGE_TYPES).optional().describe('CV language. Defaults to "عربي" when omitted.'),
              deliveryTime: z
                .enum(DELIVERY_TIMES)
                .optional()
                .describe('Promised turnaround. Defaults to "24 ساعة". This drives the SLA window used to compute dueDate when you do not pass one (LinkedIn work is always a fixed 10 days regardless).'),
              notes: z.string().optional().describe('Free-text notes specific to this service line.'),
            }),
          )
          .min(1)
          .describe(
            'One entry per ordered service. NOTE: a service line carries no price — the Service shape in this codebase is {type, language, deliveryTime, notes} only, and all financial fields on the task are locked for MCP. Set the amount in the dashboard.',
          ),
        moderatorId: z.string().optional().describe('users/{uid} of the moderator who owns this order. Must be an existing user document id; validated before writing.'),
        designerId: z.string().optional().describe('users/{uid} of the designer who will execute it. Must be an existing user document id; validated before writing. Leave empty to assign later.'),
        dueDate: z
          .string()
          .optional()
          .describe('Deadline as an ISO-8601 date-time, e.g. "2026-08-01T15:00:00Z". Omit to auto-compute it as now + the SLA window implied by the services (same rule the dashboard uses).'),
        notes: z.string().optional().describe('Internal notes about the whole order.'),
        conversationId: z
          .string()
          .optional()
          .describe(
            'Id of the WhatsApp/Messenger thread this order came from (official channel = digits-only phone, gateway = "session__phone", messenger = PSID). Omit only for genuinely external orders — the task is then flagged isExternalTask: true.',
          ),
      },
    },
    ({ clientName, clientPhone, services, moderatorId, designerId, dueDate, notes, conversationId }) =>
      guarded(async () => {
        const meta = assertWritable('tasks');

        if (moderatorId) await resolveStaffName(moderatorId, 'moderatorId');
        if (designerId) await resolveStaffName(designerId, 'designerId');

        // Validate the linked thread actually exists before persisting it, exactly
        // as /api/tasks/link-conversation does — a compound "session__phone" id
        // resolves against gateway_conversations, a bare id against the official
        // (whatsapp_conversations) then messenger (messenger_conversations)
        // collections. Storing an id that resolves to nothing 404s every reader.
        if (conversationId) {
          const isGateway = conversationId.includes('__');
          const convExists = isGateway
            ? (await db().collection('gateway_conversations').doc(conversationId).get()).exists
            : (await db().collection('whatsapp_conversations').doc(conversationId).get()).exists ||
              (await db().collection('messenger_conversations').doc(conversationId).get()).exists;
          if (!convExists) {
            throw new McpToolError(
              `conversationId "${conversationId}" does not resolve to an existing conversation (checked ${isGateway ? 'gateway_conversations' : 'whatsapp_conversations then messenger_conversations'}). Link an existing thread, or omit conversationId for a genuinely external order. Nothing was written.`,
            );
          }
        }

        const svc: Service[] = services.map((s) => ({
          type: s.type,
          language: s.language ?? 'عربي',
          deliveryTime: s.deliveryTime ?? '24 ساعة',
          notes: s.notes ?? '',
        }));

        const now = Timestamp.now();
        const due = dueDate
          ? isoToTimestamp(dueDate, 'dueDate')
          : Timestamp.fromMillis(now.toMillis() + effectiveSlaHours(svc) * 3600_000);

        // Best-effort link to an existing customer record. Exact phone match only:
        // `clients.phone` is stored in several formats across the app, so a fuzzy
        // match risks attaching the order to the wrong person. Ambiguous ⇒ skip.
        let clientId: string | null = null;
        const clientMatches = await db().collection('clients').where('phone', '==', clientPhone).limit(2).get();
        if (clientMatches.size === 1) clientId = clientMatches.docs[0].id;

        const payload: Record<string, unknown> = {
          // Human-facing display id. Same scheme as the dashboard's QuickCreate modal.
          taskId: String(Date.now()),
          clientName: clientName.trim(),
          clientPhone: clientPhone.trim(),
          services: svc,
          // Every dashboard task writer stamps the currency (it is not a locked
          // field). Amounts stay unset (locked for MCP), but the currency the
          // dashboard's money UI reads must be present or it renders blank.
          financialCurrency: 'EGP',
          designerId: designerId ?? '',
          moderatorId: moderatorId ?? '',
          status: 'new',
          priority: 'medium',
          taskDate: now,
          dueDate: due,
          notes: notes ?? '',
          conversationId: conversationId ?? null,
          conversationLinkSource: conversationId ? 'manual' : null,
          isExternalTask: !conversationId,
          createdAt: now,
          updatedAt: now,
          createdBy: 'mcp',
          // Provenance marker so these rows are distinguishable from dashboard-created ones.
          createdVia: 'mcp',
        };
        if (clientId) payload.clientId = clientId;

        assertFieldsWritable(meta, payload);
        const ref = await db().collection('tasks').add(payload);

        const warnings = [
          'No price was written (financialTotal/financialPaid/financialRemaining/paymentStatus are locked for MCP). Set the amount in the dashboard, otherwise the delivery gate treats this as a free task.',
          NO_ACTIVITY_LOG_NOTE,
          clientId
            ? null
            : `No single clients/{id} matched phone "${clientPhone}", so the task has no clientId. That is normal for a brand-new customer.`,
        ].filter((w): w is string => w !== null);

        return { created: true, task: await readBack(ref, meta), warnings };
      }),
  );

  register(
    'update_task',
    {
      title: 'Update a task',
      description:
        'Updates editable fields on an existing `tasks` document. At least one field besides taskId is required. ' +
        'Status transitions into the delivered states ("submitted", "to_review", "done") are blocked by design and are not accepted by this tool: entering them is the delivery event that the server-side payment gate guards. ' +
        'A status change made here does NOT cancel or reschedule any WhatsApp task templates: the dashboard status writers POST /api/whatsapp/task-trigger (which cancels pending templates and schedules new ones), but MCP does not, so a cancelled or changed order can still receive a template that was already queued. Cancel or reschedule it from the dashboard. ' +
        'Delivery and payment recording are intentionally not available via MCP — they run server-side safety checks (the no-delivery-without-payment gate); do them in the dashboard.',
      inputSchema: {
        taskId: z.string().min(1).describe('The Firestore document id of the task (the `id` returned by the read tools), NOT the human-facing `taskId` display number.'),
        status: z
          .enum(WRITABLE_TASK_STATUSES)
          .optional()
          .describe('New workflow status. "new" = not started, "in_progress" = designer working, "revision" = sent back for changes, "rejected" = refused by the designer, "cancelled" = order dropped. The delivered states are unavailable here on purpose.'),
        moderatorId: z.string().optional().describe('users/{uid} of the owning moderator. Validated to exist before writing.'),
        designerId: z.string().optional().describe('users/{uid} of the executing designer. Validated to exist before writing.'),
        dueDate: z.string().optional().describe('New deadline as an ISO-8601 date-time, e.g. "2026-08-01T15:00:00Z". Written as a Firestore Timestamp.'),
        notes: z.string().optional().describe('Replaces the task-level internal notes (this overwrites, it does not append).'),
        clientName: z.string().optional().describe('Corrects the customer name on the task. Does not touch the linked clients/{id} record — use update_client for that.'),
        priority: z.enum(TASK_PRIORITIES).optional().describe('Workload priority shown in the designer queue.'),
      },
    },
    ({ taskId, status, moderatorId, designerId, dueDate, notes, clientName, priority }) =>
      guarded(async () => {
        const meta = assertWritable('tasks');

        const changes: Record<string, unknown> = {};
        if (status !== undefined) changes.status = status;
        if (moderatorId !== undefined) {
          await resolveStaffName(moderatorId, 'moderatorId');
          changes.moderatorId = moderatorId;
        }
        if (designerId !== undefined) {
          await resolveStaffName(designerId, 'designerId');
          changes.designerId = designerId;
        }
        if (dueDate !== undefined) changes.dueDate = isoToTimestamp(dueDate, 'dueDate');
        if (notes !== undefined) changes.notes = notes;
        if (clientName !== undefined) changes.clientName = clientName.trim();
        if (priority !== undefined) changes.priority = priority;

        requireChanges(changes, 'update_task', 'status, moderatorId, designerId, dueDate, notes, clientName, priority');
        assertFieldsWritable(meta, changes);

        const ref = await requireDoc('tasks', taskId, 'taskId');
        await ref.set({ ...changes, updatedAt: Timestamp.now() }, { merge: true });

        const warnings = [NO_ACTIVITY_LOG_NOTE];
        if (status !== undefined) {
          warnings.push(
            'Status changed, but no WhatsApp task template was cancelled or rescheduled. The dashboard status writers call /api/whatsapp/task-trigger (which cancels pending templates and schedules new ones); MCP does not. A cancelled or changed order may still receive a template that was already queued — cancel or reschedule it from the dashboard.',
          );
        }

        return { updated: Object.keys(changes), task: await readBack(ref, meta), warnings };
      }),
  );

  register(
    'assign_task',
    {
      title: 'Assign a task to a designer and/or moderator',
      description:
        'Convenience wrapper over update_task that only changes ownership of an existing task. At least one of designerId / moderatorId is required. ' +
        'Both ids are checked against `users` first, because an id that matches no user makes the task disappear from every personal queue. ' +
        'This writes the assignment only — it does NOT send the WhatsApp "new task assigned" alert the dashboard sends, so the assignee will not be notified.',
      inputSchema: {
        taskId: z.string().min(1).describe('Firestore document id of the task to reassign.'),
        designerId: z.string().optional().describe('users/{uid} of the designer to assign. Pass an empty string to unassign.'),
        moderatorId: z.string().optional().describe('users/{uid} of the moderator to assign. Pass an empty string to unassign.'),
      },
    },
    ({ taskId, designerId, moderatorId }) =>
      guarded(async () => {
        const meta = assertWritable('tasks');

        const changes: Record<string, unknown> = {};
        const assigned: Record<string, string> = {};
        if (designerId !== undefined) {
          if (designerId) assigned.designerName = await resolveStaffName(designerId, 'designerId');
          changes.designerId = designerId;
        }
        if (moderatorId !== undefined) {
          if (moderatorId) assigned.moderatorName = await resolveStaffName(moderatorId, 'moderatorId');
          changes.moderatorId = moderatorId;
        }

        requireChanges(changes, 'assign_task', 'designerId, moderatorId');
        assertFieldsWritable(meta, changes);

        const ref = await requireDoc('tasks', taskId, 'taskId');
        await ref.set({ ...changes, updatedAt: Timestamp.now() }, { merge: true });

        return {
          assigned,
          task: await readBack(ref, meta),
          warnings: ['No WhatsApp assignment alert was sent — the assignee will not be notified by this tool.', NO_ACTIVITY_LOG_NOTE],
        };
      }),
  );

  register(
    'add_task_comment',
    {
      title: 'Add a comment to a task',
      description:
        'Appends an internal comment to a task by creating a `taskComments` document. The comment is attributed to userId "mcp". ' +
        'IMPORTANT: the dashboard normally fires a 2-way WhatsApp alert to the designer or moderator whenever a comment is added; this path does NOT, so the assignee will not be notified. Use it for notes, not for anything urgent.',
      inputSchema: {
        taskId: z.string().min(1).describe('Firestore document id of the task the comment belongs to. Verified to exist before writing.'),
        text: z.string().min(1).describe('Comment body. Plain text; the dashboard renders it as-is (Arabic is fine).'),
        userName: z.string().optional().describe('Display name shown as the comment author. Defaults to "MCP (Claude)" so these comments are always distinguishable from human ones.'),
      },
    },
    ({ taskId, text, userName }) =>
      guarded(async () => {
        const meta = assertWritable('taskComments');
        await requireDoc('tasks', taskId, 'taskId');

        const payload: Record<string, unknown> = {
          taskId: taskId.trim(),
          text,
          userId: 'mcp',
          userName: userName ?? 'MCP (Claude)',
          // Same defaults the dashboard's TaskComments component writes, so the
          // comment renders identically in the thread.
          userRole: 'user',
          attachments: [],
          source: 'internal',
          parentId: null,
          createdAt: Timestamp.now(),
        };

        assertFieldsWritable(meta, payload);
        const ref = await db().collection('taskComments').add(payload);

        return {
          created: true,
          comment: await readBack(ref, meta),
          warnings: ['No WhatsApp comment alert was sent — the designer/moderator on this task will NOT be notified.'],
        };
      }),
  );

  /* ---------------------------------------------------------------- */
  /* Clients                                                           */
  /* ---------------------------------------------------------------- */

  register(
    'update_client',
    {
      title: 'Update a customer record',
      description:
        'Updates a `clients` document, looked up by exact phone match. At least one field besides phone is required. ' +
        'The lookup is an exact `phone ==` query: this collection stores numbers in several formats ("01XXXXXXXXX", "201XXXXXXXXX", "+201XXXXXXXXX"), so if nothing matches, retry with another format rather than assuming the customer does not exist. ' +
        'If more than one record matches, the tool refuses to write and lists the ids so a human can merge them. ' +
        'Financial fields (totalSpent, totalTasks, completedTasks) are not writable here — they are derived from tasks and payments.',
      inputSchema: {
        phone: z.string().min(1).describe('The customer phone number EXACTLY as stored on the clients document, e.g. "01012345678" or "201012345678". Used only to find the record; it is never overwritten.'),
        name: z.string().optional().describe('Corrected customer full name.'),
        email: z.string().optional().describe('Customer email address.'),
        tier: z
          .enum(CLIENT_TIERS)
          .optional()
          .describe(
            'Loyalty tier. Setting this also sets manualTier: true and tierUpdatedAt — the dashboard only displays a stored tier when manualTier is true, otherwise it recomputes the tier from spend, so writing tier alone would be a silent no-op.',
          ),
        notes: z.string().optional().describe('Replaces the free-text notes on the customer record (overwrites, does not append).'),
      },
    },
    ({ phone, name, email, tier, notes }) =>
      guarded(async () => {
        const meta = assertWritable('clients');

        const changes: Record<string, unknown> = {};
        if (name !== undefined) changes.name = name.trim();
        if (email !== undefined) changes.email = email.trim();
        if (notes !== undefined) changes.notes = notes;
        if (tier !== undefined) {
          changes.tier = tier;
          changes.manualTier = true;
          changes.tierUpdatedAt = Timestamp.now();
        }

        requireChanges(changes, 'update_client', 'name, email, tier, notes');
        assertFieldsWritable(meta, changes);

        const matches = await db().collection('clients').where('phone', '==', phone).limit(5).get();
        if (matches.empty) {
          throw new McpToolError(
            `No clients document has phone == "${phone}". Phone numbers are stored inconsistently in this collection — try the local ("01…"), international ("201…") and "+201…" forms before concluding the customer does not exist. Nothing was written.`,
          );
        }
        if (matches.size > 1) {
          const ids = matches.docs.map((d) => d.id).join(', ');
          throw new McpToolError(
            `${matches.size} clients documents share phone "${phone}" (${ids}). Refusing to guess which one to update — these duplicates need to be merged in the dashboard first. Nothing was written.`,
          );
        }

        const ref = matches.docs[0].ref;
        await ref.set({ ...changes, updatedAt: Timestamp.now() }, { merge: true });

        return { updated: Object.keys(changes), client: await readBack(ref, meta), warnings: [NO_ACTIVITY_LOG_NOTE] };
      }),
  );

  /* ---------------------------------------------------------------- */
  /* Leads                                                             */
  /* ---------------------------------------------------------------- */

  register(
    'create_lead',
    {
      title: 'Create a sales lead',
      description:
        'Creates a document in `leads` — the follow-up pipeline for the official channel. A lead is a prospect being worked, not a paying customer; once they buy, a task is created instead. ' +
        'Note this is the `leads` collection only; the PromptMaster/sales channel keeps its own `sales_leads` collection which this tool does not touch.',
      inputSchema: {
        clientName: z.string().min(1).describe('Prospect full name.'),
        clientPhone: z.string().min(1).describe('Prospect phone number, in the same format used elsewhere for this person ("01XXXXXXXXX" or "201XXXXXXXXX").'),
        source: z.enum(LEAD_SOURCES).describe('Where the lead came from: "facebook", "instagram", "whatsapp", "referral", "website" or "other".'),
        stage: z
          .enum(LEAD_STAGES)
          .optional()
          .describe('Pipeline stage. "new" (default) → "in_conversation" → "thinking" → "sold" or "lost".'),
        assignedModerator: z.string().optional().describe('users/{uid} of the moderator working this lead. Validated to exist; the display name is denormalised into assignedModeratorName automatically.'),
        expectedAmount: z.number().optional().describe('Expected deal value in EGP, as a plain number (e.g. 350). Used for pipeline forecasting only — it is not a payment.'),
      },
    },
    ({ clientName, clientPhone, source, stage, assignedModerator, expectedAmount }) =>
      guarded(async () => {
        const meta = assertWritable('leads');

        const now = Timestamp.now();
        const payload: Record<string, unknown> = {
          clientName: clientName.trim(),
          clientPhone: clientPhone.trim(),
          source,
          stage: stage ?? 'new',
          assignedModerator: assignedModerator ?? '',
          followUpCount: 0,
          createdAt: now,
          updatedAt: now,
          createdBy: 'mcp',
        };
        if (assignedModerator) {
          payload.assignedModeratorName = await resolveStaffName(assignedModerator, 'assignedModerator');
        }
        if (expectedAmount !== undefined) payload.expectedAmount = expectedAmount;

        assertFieldsWritable(meta, payload);
        const ref = await db().collection('leads').add(payload);

        return { created: true, lead: await readBack(ref, meta), warnings: [NO_ACTIVITY_LOG_NOTE] };
      }),
  );

  register(
    'update_lead',
    {
      title: 'Update a sales lead',
      description:
        'Moves a `leads` document along the pipeline or changes its owner. At least one field besides leadId is required. ' +
        'Setting stage to "sold" does NOT create a task or record any revenue — use create_task for the order, and record money in the dashboard.',
      inputSchema: {
        leadId: z.string().min(1).describe('Firestore document id of the lead.'),
        stage: z.enum(LEAD_STAGES).optional().describe('New pipeline stage: "new", "in_conversation", "thinking", "sold" or "lost".'),
        assignedModerator: z.string().optional().describe('users/{uid} of the new owner. Validated to exist; assignedModeratorName is updated alongside it.'),
        lostReason: z.string().optional().describe('Why the lead was lost. Only meaningful together with stage "lost".'),
        expectedAmount: z.number().optional().describe('Revised expected deal value in EGP as a plain number.'),
      },
    },
    ({ leadId, stage, assignedModerator, lostReason, expectedAmount }) =>
      guarded(async () => {
        const meta = assertWritable('leads');

        const changes: Record<string, unknown> = {};
        if (stage !== undefined) changes.stage = stage;
        if (lostReason !== undefined) changes.lostReason = lostReason;
        if (expectedAmount !== undefined) changes.expectedAmount = expectedAmount;
        if (assignedModerator !== undefined) {
          changes.assignedModerator = assignedModerator;
          if (assignedModerator) {
            changes.assignedModeratorName = await resolveStaffName(assignedModerator, 'assignedModerator');
          } else {
            // Unassigning: clear the denormalised name too, or the lead keeps
            // showing under its previous owner in the pipeline.
            changes.assignedModeratorName = '';
          }
        }

        requireChanges(changes, 'update_lead', 'stage, assignedModerator, lostReason, expectedAmount');
        assertFieldsWritable(meta, changes);

        const ref = await requireDoc('leads', leadId, 'leadId');
        await ref.set({ ...changes, updatedAt: Timestamp.now() }, { merge: true });

        return { updated: Object.keys(changes), lead: await readBack(ref, meta), warnings: [NO_ACTIVITY_LOG_NOTE] };
      }),
  );

  /* ---------------------------------------------------------------- */
  /* Conversations                                                     */
  /* ---------------------------------------------------------------- */

  register(
    'assign_conversation',
    {
      title: 'Assign an inbox conversation to a moderator',
      description:
        'Sets the assigned moderator on a conversation in any of the four inbox channels. ' +
        'WARNING: this is a raw field write. It does NOT run the brand-access checks the dashboard distribution logic runs, so it can hand a thread to a moderator whose `allowedBrands` does not include that brand — they may then be unable to see or reply to it. Verify the moderator is scoped to the right brand before assigning. ' +
        'It also sends no notification: the moderator will not be told they were assigned.',
      inputSchema: {
        channel: z.enum(CHANNEL_ENUM).describe(CHANNEL_DESCRIPTION),
        conversationId: z.string().min(1).describe('Document id of the conversation within that channel\'s collection. Must already exist — this tool never creates a thread.'),
        assignedModerator: z.string().min(1).describe('users/{uid} of the moderator to assign. Validated to exist; the display name is written to assignedModeratorName as the dashboard expects.'),
      },
    },
    ({ channel, conversationId, assignedModerator }) =>
      guarded(async () => {
        const moderatorName = await resolveStaffName(assignedModerator, 'assignedModerator');
        const { ref, meta, moderatorField, collection } = await requireConversation(channel, conversationId);

        // The sales channel stores the assignee under a different key than every
        // other channel — see CONVERSATION_CHANNELS.
        const changes: Record<string, unknown> = {
          [moderatorField]: assignedModerator,
          assignedModeratorName: moderatorName,
        };
        // Mirror the dashboard transfer / transferFromAi paths (`/api/whatsapp/
        // conversations` + `/api/waha/conversations`), which release the thread
        // from the AI whenever a human takes it over — otherwise the AI keeps
        // auto-replying to the customer under the moderator's name. Messenger has
        // no `assignedToAi` flag (its AI is suggestion-only), so it is skipped.
        if (channel !== 'messenger') {
          changes.assignedToAi = false;
        }
        assertFieldsWritable(meta, changes);
        await ref.set({ ...changes, updatedAt: Timestamp.now() }, { merge: true });

        return {
          channel,
          collection,
          assignedTo: { uid: assignedModerator, name: moderatorName },
          conversation: await readBack(ref, meta),
          warnings: [
            'Brand-access (allowedBrands) was NOT checked — confirm this moderator is scoped to this brand, or the thread will be invisible to them.',
            'No notification was sent to the moderator.',
          ],
        };
      }),
  );

  register(
    'set_conversation_tags',
    {
      title: 'Set, add or remove conversation tags',
      description:
        'Edits the `tags` array on an inbox conversation. Tags drive the inbox category filters and the heat/classification views, so use the tag strings already in use rather than inventing new ones. ' +
        'mode "replace" overwrites the whole array (this can wipe tags a moderator set by hand); "add" and "remove" are atomic array operations that leave other tags untouched — prefer them.',
      inputSchema: {
        channel: z.enum(CHANNEL_ENUM).describe(CHANNEL_DESCRIPTION),
        conversationId: z.string().min(1).describe('Document id of the conversation. Must already exist.'),
        tags: z.array(z.string().min(1)).min(1).describe('The tag strings to apply. For "replace" this becomes the complete new array; for "add"/"remove" these are the individual tags to union in or pull out.'),
        mode: z
          .enum(['replace', 'add', 'remove'])
          .describe('"replace" = overwrite the entire tags array (destructive). "add" = arrayUnion, keeps existing tags. "remove" = arrayRemove, deletes only the listed tags.'),
      },
    },
    ({ channel, conversationId, tags, mode }) =>
      guarded(async () => {
        const { ref, meta, collection } = await requireConversation(channel, conversationId);

        const clean = tags.map((t) => t.trim()).filter(Boolean);
        if (clean.length === 0) {
          throw new McpToolError('tags contained no non-empty values. Nothing was written.');
        }

        const changes: Record<string, unknown> = {
          tags:
            mode === 'replace'
              ? clean
              : mode === 'add'
                ? FieldValue.arrayUnion(...clean)
                : FieldValue.arrayRemove(...clean),
        };
        assertFieldsWritable(meta, changes);
        await ref.set({ ...changes, updatedAt: Timestamp.now() }, { merge: true });

        return { channel, collection, mode, applied: clean, conversation: await readBack(ref, meta) };
      }),
  );

  register(
    'add_conversation_note',
    {
      title: 'Add an internal note to a conversation',
      description:
        'Appends an internal moderator note to a conversation by creating a document in its `notes` subcollection ({collection}/{conversationId}/notes). ' +
        'Notes are internal only — they are never sent to the customer. The note is attributed to "mcp" / "MCP (Claude)". ' +
        'Only the official, sales and gateway channels are supported: Messenger threads have no notes subcollection in this codebase, and writing one there would create data no screen reads.',
      inputSchema: {
        channel: z.enum(NOTE_CHANNEL_ENUM).describe(CHANNEL_DESCRIPTION + ' Messenger is not supported by this tool.'),
        conversationId: z.string().min(1).describe('Document id of the conversation. Must already exist.'),
        text: z.string().min(1).describe('Note body (internal, not sent to the customer). Arabic is fine.'),
      },
    },
    ({ channel, conversationId, text }) =>
      guarded(async () => {
        // Two locks apply: the parent thread's collection (asserted by
        // requireConversation) and the shared `notes` subcollection itself.
        const noteMeta = assertWritable('notes');
        const { ref: convRef, collection } = await requireConversation(channel, conversationId);

        const payload: Record<string, unknown> = {
          text,
          createdBy: 'mcp',
          createdByName: 'MCP (Claude)',
          createdAt: Timestamp.now(),
          isPinned: false,
        };
        assertFieldsWritable(noteMeta, payload);

        const noteRef = await convRef.collection('notes').add(payload);
        const noteSnap = await noteRef.get();

        return { created: true, channel, collection, conversationId, note: docToJson(noteSnap, noteMeta) };
      }),
  );

  register(
    'update_conversation_status',
    {
      title: 'Change a conversation status',
      description:
        'Sets the workflow status of an inbox conversation. "active" = being handled, "waiting" = waiting on the customer, "resolved" = closed. ' +
        'This is inbox bookkeeping only: it does not pause the AI, does not clear an escalation flag, and does not message the customer.',
      inputSchema: {
        channel: z.enum(CHANNEL_ENUM).describe(CHANNEL_DESCRIPTION),
        conversationId: z.string().min(1).describe('Document id of the conversation. Must already exist.'),
        status: z.enum(CONVERSATION_STATUSES).describe('New status: "active", "waiting" or "resolved".'),
      },
    },
    ({ channel, conversationId, status }) =>
      guarded(async () => {
        const { ref, meta, collection } = await requireConversation(channel, conversationId);

        const changes: Record<string, unknown> = { status };
        assertFieldsWritable(meta, changes);
        await ref.set({ ...changes, updatedAt: Timestamp.now() }, { merge: true });

        return { channel, collection, status, conversation: await readBack(ref, meta) };
      }),
  );

  /* ---------------------------------------------------------------- */
  /* Escalations & notifications                                       */
  /* ---------------------------------------------------------------- */

  register(
    'resolve_escalation',
    {
      title: 'Assign or resolve an AI→human escalation',
      description:
        'Updates an `escalations` document: status "assigned" (hand it to a named moderator) or "resolved" (close it). ' +
        'Pass assignedModerator with status "assigned"; resolving records resolvedBy "mcp". ' +
        'NOTE: unlike the dashboard\'s resolve action, this does NOT clear the `escalated` flag on the linked conversation and sends no notification to the moderator — the AI hand-off state on that thread stays as it is. Clear it in the dashboard if the thread should go back to the AI.',
      inputSchema: {
        escalationId: z.string().min(1).describe('Firestore document id of the escalation.'),
        status: z.enum(['assigned', 'resolved']).describe('"assigned" hands the escalation to a moderator (requires assignedModerator). "resolved" closes it.'),
        assignedModerator: z.string().optional().describe('users/{uid} of the moderator taking the escalation. Required when status is "assigned"; validated to exist.'),
      },
    },
    ({ escalationId, status, assignedModerator }) =>
      guarded(async () => {
        const meta = assertWritable('escalations');

        if (status === 'assigned' && !assignedModerator) {
          throw new McpToolError('assignedModerator is required when status is "assigned". Nothing was written.');
        }

        const now = Timestamp.now();
        const changes: Record<string, unknown> = { status };
        if (assignedModerator) {
          changes.assignedModerator = assignedModerator;
          changes.assignedModeratorName = await resolveStaffName(assignedModerator, 'assignedModerator');
          changes.assignedAt = now;
        }
        if (status === 'resolved') {
          changes.resolvedAt = now;
          changes.resolvedBy = 'mcp';
        }

        assertFieldsWritable(meta, changes);
        const ref = await requireDoc('escalations', escalationId, 'escalationId');
        await ref.set(changes, { merge: true });

        return {
          escalation: await readBack(ref, meta),
          warnings: [
            'The linked conversation\'s `escalated` flag was NOT cleared — the AI hand-off on that thread is unchanged.',
            'No notification was sent to the moderator.',
          ],
        };
      }),
  );

  register(
    'create_notification',
    {
      title: 'Create an in-app notification',
      description:
        'Creates a `notifications` document that appears in one user\'s in-app bell. This is the in-app bell ONLY — it does not send a push notification, a WhatsApp message or an email.',
      inputSchema: {
        userId: z.string().min(1).describe('users/{uid} of the recipient. Validated to exist — a notification addressed to an unknown uid is invisible to everyone.'),
        title: z.string().min(1).describe('Short headline shown in the bell list, e.g. "🚨 محادثة محتاجة متابعة".'),
        message: z.string().min(1).describe('Body text shown under the title. Newlines are fine.'),
        link: z.string().optional().describe('Optional in-app path the notification opens, e.g. "/dashboard/tasks/abc123" or "/dashboard/whatsapp?conversation=201012345678". Must be a dashboard-relative path, not an external URL.'),
      },
    },
    ({ userId, title, message, link }) =>
      guarded(async () => {
        const meta = assertWritable('notifications');
        const recipientName = await resolveStaffName(userId, 'userId');

        const payload: Record<string, unknown> = {
          userId,
          title,
          message,
          type: 'system',
          link: link ?? '',
          // The codebase is inconsistent here: most writers use `isRead`, but
          // /api/whatsapp/quality-check writes `read`. Readers filter on one or the
          // other, so both spellings are written to guarantee the bell shows it as
          // unread and the "mark all read" paths can clear it.
          isRead: false,
          read: false,
          createdAt: Timestamp.now(),
        };

        assertFieldsWritable(meta, payload);
        const ref = await db().collection('notifications').add(payload);

        return {
          created: true,
          recipient: { uid: userId, name: recipientName },
          notification: await readBack(ref, meta),
          warnings: ['In-app bell only — no push, WhatsApp or email was sent.'],
        };
      }),
  );
}
