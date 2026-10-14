import { escalateAiConversation } from '@/lib/whatsapp/ai-handoff';
import { assignConversation } from '@/lib/whatsapp/assign';
import { canAiAutoReply } from '@/lib/whatsapp/ai-policy-gate';
import { assignmentLogFields } from '@/lib/whatsapp/assignment-log';
import { after } from 'next/server';
import { isBsuid } from '@/lib/whatsapp/identity';
import {
  getWhatsAppSettings,
  isConversationAiPaused,
  autoAssignConversation,
  saveAiSuggestion,
  createClientFromWhatsApp,
  isAiAllowedBySchedule,
} from '@/lib/whatsapp-firestore';
import { generateAutoReply, extractClientInfo, summarizeConversation } from '@/ai/flows/whatsapp-ai';
import { isFirestoreQuotaError } from '@/lib/firestore-errors';

/**
 * Signal that the funnel is deliberately declining a message so the existing
 * safety pipeline can own it. A sentinel rather than a `return`, because
 * returning would skip the very handlers that need to run.
 */
class FunnelStandDown extends Error {
  constructor() {
    super('funnel stood down for safety');
    this.name = 'FunnelStandDown';
  }
}

function shouldHonorAiEscalation(messageText: string, replyResult: {
  suggestedAction?: string;
  conversationStage?: string;
  emotionalTone?: string;
  intent?: string;
}): { ok: boolean; reason: 'explicit_request' | 'commitment' | 'complaint' | 'blocked_pricing_only' } {
  const text = messageText.toLowerCase().trim();
  const explicitSupport = /خدمة عملاء|خدمه عملاء|اكلم حد|أكلم حد|كلموني|كلمني|موظف|بشري|إنسان|انسان|حد يرد|حد يساعد|human|agent|support|real person|مودريتور/.test(text);
  if (explicitSupport) return { ok: true, reason: 'explicit_request' };

  const complaint = /شكوى|مشكلة|مش راضي|مش راضية|زعلان|زعلانة|اتأخر|متأخر|فين الطلب|محدش بيرد|نصاب|حرامي|سيء|سيئ|وحش/.test(text)
    || replyResult.emotionalTone === 'frustrated'
    || replyResult.conversationStage === 'support'
    || replyResult.intent === 'complaint';
  if (complaint) return { ok: true, reason: 'complaint' };

  const commitment = /هبدأ|ابدأ|أبدأ|هدفع|ادفع|أدفع|موافق|موافقة|ابعت رابط|رابط الدفع|عايز اشترك|عاوز اشترك|جاهز|جاهزة|يلا نبدأ|تمام نبدأ/.test(text);
  if (commitment) return { ok: true, reason: 'commitment' };

  return { ok: false, reason: 'blocked_pricing_only' };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function scheduleAiProcessing(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  msg: any,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  contact: any,
  waId: string,
  conversationId: string,
  messageText: string,
  profileName: string,
  handledOptOut: boolean,
): void {
  // `waId` is the SEND address (phone digits, or a BSUID for a username-only
  // customer — src/lib/whatsapp/identity.ts). Records that mean "phone"
  // (clients, tasks, escalations) must not receive a BSUID; they get '' instead,
  // the same way a gateway lid thread has no clientPhone.
  let aiGateConversation: Record<string, unknown> = {};
  const phoneForRecords = isBsuid(waId) ? '' : waId;
  after(async () => {
    try {
      // VOICE-NOTE SUPPORT: if client sent audio, wait for media-handler to finish transcribing
      // (it runs in parallel via after()). Poll up to 20s; AI then replies based on the transcript.
      if (msg.type === 'audio' && !messageText && conversationId) {
        try {
          const { getFirestore: getFsTr } = await import('firebase-admin/firestore');
          const { getApps: getAppsTr } = await import('firebase-admin/app');
          if (getAppsTr().length > 0) {
            const dbTr = getFsTr();
            // Look the message up BY DOCUMENT ID — inbound messages are stored with
            // the wamid as the doc id (messages.ts:29,192,357). The previous
            // `where('waMessageId','==',msg.id)` could never match: that FIELD is only
            // written by the outbound broadcast/cross-sell routes, so every inbound
            // voice note burned the full 20×2s poll (40 s of function time plus 20
            // wasted reads) and then gave up without an AI reply.
            for (let attempt = 0; attempt < 20; attempt++) {
              await new Promise(r => setTimeout(r, 2000));
              const doc = await dbTr.collection('whatsapp_messages').doc(msg.id).get();
              const transcript = doc.exists ? (doc.data()?.content?.transcription as string | undefined) : undefined;
              if (transcript && transcript.trim()) {
                messageText = transcript;
                console.log(`[ai-handler] using transcript for ${conversationId}: "${transcript.slice(0, 60)}..."`);
                break;
              }
            }
            if (!messageText) {
              // DO NOT `return` — the funnel lives below this, and returning
              // meant a client mid-purchase who answered by voice got ABSOLUTE
              // SILENCE. No reply, no re-prompt, and repliesOnCurrentStep never
              // moved, so the stall detector never paged a human either. Voice
              // notes are how a large share of this audience answers.
              //
              // It also made dead code of the two handlers written for exactly
              // this case ('معلش، الرسالة الصوتية مش واضحة عندي 🙏 ممكن
              // تكتبهالي؟') — the only way an empty audio message reaches the
              // engine is through here.
              console.warn(`[ai-handler] no transcript after 40s for audio msg ${msg.id} — funnel will ask them to type it`);
            }
          }
        } catch (trErr) {
          // Same reasoning: fall through with an empty body rather than going
          // quiet on a paying customer.
          console.warn('[ai-handler] transcript wait failed:', trErr);
        }
      }

      // Smart Distribution — auto-assign new conversations
      let assignedToAi = false;
      // A/B experiment buckets — undefined unless the relevant experiment is enabled.
      let experimentBucket: string | undefined;
      let priceStrategyBucket: string | undefined;
      if (conversationId) {
        try {
          const { getFirestore } = await import('firebase-admin/firestore');
          const { getApps } = await import('firebase-admin/app');
          if (getApps().length > 0) {
            const db = getFirestore();
            const convSnap = await db.collection('whatsapp_conversations').doc(conversationId).get();
            const convData = convSnap.data();
            aiGateConversation = convData || {};
            experimentBucket = convData?.experimentBucket as string | undefined;
            priceStrategyBucket = convData?.priceStrategyBucket as string | undefined;
            // KILL-SWITCH HONOR (existing conversations): a bucket is written to the conv doc once
            // and read back on every later message. If the owner turns an experiment OFF, release
            // already-bucketed chats too — otherwise an ai_only chat stays locked to the AI
            // end-to-end FOREVER (the AI keeps bypassing assignment). Only costs a settings read
            // when a stored bucket is actually present.
            if (experimentBucket === 'ai_only' || priceStrategyBucket) {
              try {
                const { getAbExperimentSettings: getExpNow } = await import('@/lib/whatsapp/ab-experiment');
                const expNow = await getExpNow();
                if (experimentBucket === 'ai_only' && !expNow.aiOnlyEnabled) {
                  experimentBucket = undefined;
                  // Persist the hand-back: clear the ai_only ownership stamped on the doc, otherwise
                  // assignedToAi:true / assignedModerator:'AI' keep the AI owning the chat end-to-end
                  // FOREVER even after the experiment is switched off. Cleared → it shows as a normal
                  // pending conversation a human can pick up.
                  await assignConversation(db, { collection: 'whatsapp_conversations', conversationId, to: null, name: null, reason: 'unassign' });
                }
                if (priceStrategyBucket && !expNow.priceStrategyEnabled) priceStrategyBucket = undefined;
              } catch { /* on read failure, leave buckets as stored */ }
            }
            if (convData && !convData.assignedModerator && (convData.messageCount || 0) <= 1) {
              // A/B EXPERIMENTS — inert unless enabled in whatsapp_settings/ab_experiments.
              if (!experimentBucket || !priceStrategyBucket) {
                try {
                  const { getAbExperimentSettings, assignExperimentBucket, assignPriceStrategyBucket } = await import('@/lib/whatsapp/ab-experiment');
                  const exp = await getAbExperimentSettings();
                  const { Timestamp: TsExp } = await import('firebase-admin/firestore');
                  const expUpdates: Record<string, unknown> = {};
                  if (!experimentBucket && exp.aiOnlyEnabled) {
                    experimentBucket = assignExperimentBucket(waId, exp.bucketSizePct);
                    expUpdates.experimentBucket = experimentBucket;
                    expUpdates.experimentAssignedAt = TsExp.now();
                  }
                  if (!priceStrategyBucket && exp.priceStrategyEnabled) {
                    priceStrategyBucket = assignPriceStrategyBucket(waId, exp.priceStrategyBucketSizePct);
                    expUpdates.priceStrategyBucket = priceStrategyBucket;
                    expUpdates.priceStrategyAssignedAt = TsExp.now();
                  }
                  if (Object.keys(expUpdates).length) {
                    await db.collection('whatsapp_conversations').doc(conversationId).set(expUpdates, { merge: true });
                  }
                } catch (expErr) { console.error('[experiment] bucket assign failed (non-fatal):', expErr); }
              }
              let assigned: { id: string; name: string; isAi?: boolean } | null;
              if (experimentBucket === 'ai_only') {
                // Soft lock: AI owns the conversation end-to-end; safety escalations still hand off to a human.
                await assignConversation(db, { collection: 'whatsapp_conversations', conversationId, to: 'AI', name: 'AI (تجربة)', reason: 'test' });
                assigned = { id: 'AI', name: 'AI (تجربة)', isAi: true };
                console.log(`[experiment] ${conversationId} → ai_only (AI owns conversation)`);
              } else {
                assigned = await autoAssignConversation(conversationId, 'cveeez'); // official Meta line = cveeez brand
              }
              if (assigned) {
                console.log(`Auto-assigned conversation ${conversationId} to ${assigned.name}${assigned.isAi ? ' (AI)' : ''}`);
                assignedToAi = !!assigned.isAi;

                // In-app + FCM push notification for moderator assignment
                if (!assigned.isAi && assigned.id) {
                  try {
                    const { Timestamp: Ts } = await import('firebase-admin/firestore');
                    await db.collection('notifications').add({
                      userId: assigned.id,
                      title: '💬 محادثة جديدة',
                      message: `تم تعيينك على محادثة ${profileName || waId}`,
                      type: 'whatsapp_assignment',
                      link: `/dashboard/whatsapp?conversation=${conversationId}`,
                      read: false,
                      createdAt: Ts.now(),
                    });
                    const { sendPushToUsers } = await import('@/lib/push-fcm');
                    await sendPushToUsers({
                      userIds: [assigned.id],
                      title: '💬 محادثة جديدة',
                      body: `${profileName || waId}: ${messageText.slice(0, 80) || 'رسالة جديدة'}`,
                      conversationId,
                      event: 'whatsapp_assignment',
                      includeAdmins: true,
                    });
                  } catch (notifErr) {
                    console.error('FCM notification error (non-fatal):', notifErr);
                  }
                }
              }
            } else if (convData?.assignedToAi) {
              // AI HAND-BACK. The AI only covers the NIGHT (owner decision 2026-07-25),
              // but nothing ever took a conversation back from it: the auto-assign gate
              // above requires `!assignedModerator`, and 'AI' is truthy — so a thread the
              // AI picked up at 03:00 stayed its property and it kept selling all through
              // working hours. 128 conversations were active on that path in two days.
              // On the customer's next message we try to hand it to whoever is on shift.
              //
              // Checked against the cached roster FIRST. Calling autoAssignConversation
              // unconditionally would, at night, re-derive the AI and rewrite
              // assignedToAi/assignedModerator on every single inbound — a pointless
              // conversation-doc write that wakes every open listener in the dashboard.
              const { getOnShiftModeratorSet } = await import('@/lib/shift-service');
              const roster = await getOnShiftModeratorSet().catch(() => ({ uids: new Set<string>() }));
              const handedOver = roster.uids.size > 0
                ? await autoAssignConversation(conversationId, 'cveeez')
                : null;
              if (handedOver && !handedOver.isAi) {
                assignedToAi = false;
                console.log(`[ai-handback] ${conversationId} → ${handedOver.name} (shift active)`);
                try {
                  const { sendPushToUsers } = await import('@/lib/push-fcm');
                  await sendPushToUsers({
                    userIds: [handedOver.id],
                    title: `🤖→👤 محادثة من AI`,
                    body: `${profileName || waId} — رد عليه AI بالليل ومحتاج متابعة`,
                    conversationId,
                    event: 'whatsapp_assignment',
                    includeAdmins: false,
                  });
                } catch { /* non-fatal */ }
              } else {
                assignedToAi = true;
              }
            } else if (convData?.assignedModerator) {
              // Existing conversation with assigned moderator — push new message notification
              try {
                const { sendPushToUsers } = await import('@/lib/push-fcm');
                await sendPushToUsers({
                  userIds: [convData.assignedModerator as string],
                  title: `💬 ${profileName || waId}`,
                  body: messageText ? messageText.slice(0, 100) : 'رسالة جديدة',
                  conversationId,
                  event: 'whatsapp_message',
                  includeAdmins: true,
                });
              } catch { /* non-fatal */ }
            } else {
              // No assignment yet (e.g. messageCount > 1 but still unassigned) — push to admins only
              try {
                const { sendPushToUsers } = await import('@/lib/push-fcm');
                await sendPushToUsers({
                  userIds: [],
                  title: `💬 ${profileName || waId}`,
                  body: messageText ? messageText.slice(0, 100) : 'رسالة جديدة',
                  conversationId,
                  event: 'whatsapp_message',
                  includeAdmins: true,
                });
              } catch { /* non-fatal */ }
            }
          }
        } catch (distError) {
          console.error('Distribution error (non-fatal):', distError);
        }
      }

      // ── SMART FUNNEL ─────────────────────────────────────────────────
      // Runs BEFORE escalation-keyword detection and the AI reply pipeline. It
      // owns the conversation outright or does nothing at all — there is no
      // half state where both the funnel and the AI answer the same message.
      //
      // Every stop condition (kill switch, rollout cutoff, human in the thread,
      // escalated, opted out) lives in shouldFunnelHandle inside runFunnelTurn,
      // and the turn never throws: a funnel fault degrades to the pipeline
      // below, which is exactly what runs today.
      if (conversationId && !handledOptOut) {
        try {
          // ── SAFETY FIRST ────────────────────────────────────────────
          // The funnel returns early, so anything below it never runs for a
          // funnel-handled message. Three of those things are safety rails,
          // not features:
          //   • PII  — a client typing their card number mid-flow would have
          //            got the next scripted question, no alert, and the card
          //            sitting in plain text in the thread.
          //   • Toxicity — an angry client would have kept receiving the
          //            script instead of a calming reply and a human.
          //   • "عايز أكلم حد" — the shared ESCALATION_KEYWORDS list is far
          //            broader than the funnel's own narrow matcher.
          // On any hit the funnel stands down entirely and the existing
          // pipeline below handles it exactly as it does today. Bailing out is
          // the whole point: those handlers are already correct.
          const [{ detectAndRedactPii }, { detectToxicity }, { ESCALATION_KEYWORDS }] = await Promise.all([
            import('@/lib/pii-protection'),
            import('@/lib/toxicity-filter'),
            import('@/lib/policy-templates'),
          ]);
          const tox = detectToxicity(messageText);
          const lowered = messageText.trim().toLowerCase();
          const unsafeForFunnel =
            detectAndRedactPii(messageText).hasPii ||
            (tox.isToxic && tox.suggestedAction !== 'continue') ||
            ESCALATION_KEYWORDS.some((kw) => lowered.includes(kw.toLowerCase()));

          if (unsafeForFunnel) {
            // NOT a `return` — that would skip the rest of the pipeline too,
            // which is exactly the machinery that must handle this message.
            console.log(`[funnel] standing down for ${conversationId} — safety path owns this message`);
            throw new FunnelStandDown();
          }

          const { runFunnelTurn } = await import('@/lib/funnel/runtime');
          // The webhook flattens a tapped row into its TITLE for the AI's
          // benefit, but the funnel needs the row ID — matching on a title is
          // guesswork the moment an admin renames an option.
          const tappedId = msg.interactive?.list_reply?.id || msg.interactive?.button_reply?.id;
          const funnelResult = await runFunnelTurn({
            conversationId,
            waId,
            clientName: profileName || undefined,
            messageText,
            optionId: typeof tappedId === 'string' ? tappedId : undefined,
            // The URL is intentionally absent: the media handler downloads and
            // re-uploads on a separate async path, so it does not exist yet at
            // webhook time. The engine advances on `hasMedia` alone — requiring
            // a URL meant a client who sent their CV was answered with
            // "مستني الملف", breaking the flow's most valuable shortcut.
            hasMedia: msg.type === 'document' || msg.type === 'image',
            // The media id is what lets the funnel actually READ an uploaded
            // CV. Without it the file is stored and ignored, and the client
            // gets asked everything anyway.
            mediaId: msg.document?.id || msg.image?.id,
            mediaMime: msg.document?.mime_type || msg.image?.mime_type,
            // A voice note whose transcription failed arrives here with an
            // empty body. The client DID answer — out loud — so the funnel
            // needs to say the audio was unclear, not "I'm still waiting".
            isAudio: msg.type === 'audio',
            wamid: typeof msg.id === 'string' ? msg.id : undefined,
          });

          if (funnelResult.handled) {
            console.log(
              `[funnel] handled ${conversationId} at step=${funnelResult.stepId}` +
              `${funnelResult.escalated ? ' (escalated)' : ''}`,
            );

            // The rule-based escalation check lives far below this return — and
            // it is the ONLY caller of the funnel_stalled rule that Phase 0 was
            // built around. Returning early made that detector dead code: a
            // client stuck repeating one step would never be handed to a human,
            // which is precisely the case it exists to catch. Run it here.
            if (!funnelResult.escalated) {
              try {
                const { detectEscalation, createEscalation } = await import('@/lib/escalation-service');
                const { getFirestore: getFsF } = await import('firebase-admin/firestore');
                const convF = await getFsF().collection('whatsapp_conversations').doc(conversationId).get();
                const cf = convF.data() || {};
                if (cf.escalated !== true) {
                  const st = cf.funnelState as { completedAt?: unknown; repliesOnCurrentStep?: number } | undefined;
                  const stall = await detectEscalation({
                    conversationId,
                    messageText,
                    clientPhone: phoneForRecords,
                    funnel: { active: !st?.completedAt, repliesOnCurrentStep: st?.repliesOnCurrentStep || 0 },
                    revisionRequests: (cf.revisionRequests as number | undefined) || 0,
                  });
                  // ONLY the stall rules. detectEscalation carries the full rule
                  // set, and this call sits on a message the funnel has just
                  // answered correctly — so a keyword or sentiment rule firing
                  // here would flag the conversation escalated, which gates the
                  // funnel off permanently (gate.ts) and strands a client who
                  // was mid-purchase. The genuine escalation paths run INSIDE
                  // runFunnelTurn, where they can also speak to the client.
                  // This hook exists for one thing: the client who is stuck.
                  const STALL_REASONS = ['funnel_stalled', 'too_many_revisions', 'long_conversation'];
                  if (stall && STALL_REASONS.includes(stall.reason)) {
                    await createEscalation({
                      conversationId,
                      brand: 'cveeez',
                      reason: stall.reason,
                      reasonDetails: stall.details,
                      aiSummary: `العميل واقف في خطوة ${funnelResult.stepId} في الفلو`,
                      clientPhone: phoneForRecords,
                      clientName: profileName || undefined,
                    });
                    await getFsF().collection('whatsapp_conversations').doc(conversationId)
                      .set({ escalated: true, assignedToAi: false }, { merge: true });
                    console.log(`[funnel] stalled → escalated ${conversationId} (${stall.reason})`);
                  }
                }
              } catch (stallErr) {
                console.warn('[funnel] stall check failed (non-fatal):', stallErr);
              }
            }

            return; // The client already has a reply. Do not double-answer.
          }
        } catch (funnelErr) {
          // FunnelStandDown is the safety bail-out, not a fault — swallow it
          // quietly and let the pipeline below take the message.
          if (funnelErr instanceof FunnelStandDown) {
            // …but only the AI-assigned path below actually ACTS on PII,
            // toxicity and a request for a human: those blocks are gated on
            // `assignedToAi`. A funnel-eligible conversation that is not
            // AI-assigned therefore got nothing at all — the client typed their
            // card number or asked for a person, the funnel stood down, and no
            // reply, no redaction and no escalation followed. Page a human
            // directly for that case; the AI path handles its own.
            if (!assignedToAi) {
              try {
                const { createEscalation } = await import('@/lib/escalation-service');
                await createEscalation({
                  conversationId,
                  brand: 'cveeez',
                  reason: 'complex_question',
                  reasonDetails: 'الفلو وقف لأسباب أمان (بيانات حساسة / غضب / طلب موظف) والمحادثة مش مع الـ AI',
                  aiSummary: messageText.slice(0, 300),
                  clientPhone: phoneForRecords,
                  clientName: profileName || undefined,
                });
              } catch (escErr) {
                console.error('[funnel] stand-down escalation failed', escErr);
              }
            }
          } else {
            // Belt and braces: runFunnelTurn catches internally, so reaching
            // here means the dynamic import itself failed. Fall through to the AI.
            console.error('[funnel] turn threw — falling back to the AI pipeline', funnelErr);
          }
        }
      }

      // An untranscribed voice note that the FUNNEL did not take.
      //
      // The transcript wait above no longer returns on failure, so the funnel
      // gets its chance to say "معلش، الرسالة الصوتية مش واضحة عندي 🙏 ممكن
      // تكتبهالي؟". If the funnel is off, or this conversation isn't in it,
      // there is still nothing for the generic AI to answer — so stop here, as
      // the original early return did, rather than prompting it with an empty
      // message.
      if (msg.type === 'audio' && !messageText) {
        console.warn(`[ai-handler] audio ${msg.id} had no transcript and the funnel did not take it — stopping`);
        return;
      }

      // Escalation keyword detection — auto-transfer from AI to moderator
      if (messageText && conversationId && assignedToAi) {
        try {
          const { ESCALATION_KEYWORDS } = await import('@/lib/policy-templates');
          const normalizedMsg = messageText.trim().toLowerCase();
          const isEscalation = ESCALATION_KEYWORDS.some(kw =>
            normalizedMsg.includes(kw.toLowerCase())
          );
          if (isEscalation) {
            console.log(`Escalation keyword detected in conversation ${conversationId}, transferring to moderator`);
            const { getFirestore: getFs } = await import('firebase-admin/firestore');
            const { Timestamp: Ts } = await import('firebase-admin/firestore');
            const dbEsc = getFs();
            // LOCK the AI out immediately and UNCONDITIONALLY — a customer who asked for a human must
            // not keep getting AI replies even if NO moderator is online right now. The AI gate below
            // keys off `escalated === true`; `escalatedAt` lets it auto-resume later if nobody ever
            // services the chat (so an escalation can't freeze the AI on the conversation forever).
            await escalateAiConversation(dbEsc, conversationId);
            assignedToAi = false;
            experimentBucket = undefined; // exit the ai_only soft-lock for this request too
            // Re-assign to a real moderator
            const { findBestModerator: findMod } = await import('@/lib/whatsapp-firestore');
            // Route through the ONE shift-aware picker. This used to special-case hybrid
            // mode with its own "seen in the last 10 minutes" lookup that took online[0]
            // with no shift check at all — the same off-shift leak that was removed from
            // distribution.ts, and it fired on exactly the requests where a customer had
            // asked for a human. findBestModerator returns the AI when nobody is rostered
            // (i.e. at night), which is not a valid escalation target, so reject it: the
            // needsCoverage flag set above keeps the thread visible instead.
            const picked = await findMod('cveeez'); // per-brand gate — official Meta line = cveeez
            const humanMod = picked && !picked.isAi ? picked : null;
            const { sendTextMessage: sendEscMsg } = await import('@/lib/whatsapp-api');
            const { saveOutboundMessage: saveEscMsg } = await import('@/lib/whatsapp-firestore');
            const { sendPushToUsers } = await import('@/lib/push-fcm');
            if (humanMod && !humanMod.isAi) {
              const { assignModerator: assignMod } = await import('@/lib/whatsapp-firestore');
              await assignMod(conversationId, humanMod.id, humanMod.name);

              // Send transfer message to client
              const escText = 'تم تحويلك لخدمة العملاء 🙌 هيردوا عليك في أقرب وقت!';
              // Static escalation acknowledgement: needs owner decision (§4.6 registry).
              const escId = await sendEscMsg(waId, escText);
              await saveEscMsg({
                to: waId, type: 'text', content: { text: escText }, waMessageId: escId, sentBy: 'escalation-system',
              });

              // In-app + FCM push for the assigned human moderator
              try {
                await dbEsc.collection('notifications').add({
                  userId: humanMod.id,
                  title: '🙋 طلب تحويل من AI',
                  message: `عميل ${profileName || waId} طلب التحدث مع إنسان`,
                  type: 'whatsapp_escalation',
                  link: `/dashboard/whatsapp?conversation=${conversationId}`,
                  read: false,
                  createdAt: Ts.now(),
                });
                await sendPushToUsers({
                  userIds: [humanMod.id],
                  title: '🙋 طلب تحويل من AI',
                  body: `${profileName || waId}: محتاج إنسان`,
                  conversationId,
                  event: 'whatsapp_escalation',
                  includeAdmins: true,
                });
              } catch { /* non-fatal */ }

              console.log(`Escalation: transferred ${conversationId} from AI to ${humanMod.name}`);
            } else {
              // No moderator online — still acknowledge the customer + alert admins so someone picks
              // it up. The AI stays locked out (escalated:true above) until a human handles it or the
              // 24h auto-resume window elapses; we must NOT let the AI keep selling to someone who
              // explicitly asked for a human.
              const escText = 'تمام، هوصّلك بخدمة العملاء في أقرب وقت 🙌';
              // Static escalation acknowledgement: needs owner decision (§4.6 registry).
              const escId = await sendEscMsg(waId, escText);
              await saveEscMsg({
                to: waId, type: 'text', content: { text: escText }, waMessageId: escId, sentBy: 'escalation-system',
              });
              try {
                await sendPushToUsers({
                  userIds: [],
                  title: '🙋 عميل طلب موظف (مفيش حد أونلاين)',
                  body: `${profileName || waId}: محتاج إنسان — مفيش مشرف متاح دلوقتي`,
                  conversationId,
                  event: 'whatsapp_escalation',
                  includeAdmins: true,
                });
              } catch { /* non-fatal */ }
              console.log(`Escalation: ${conversationId} flagged, NO moderator online — acked + admins alerted`);
            }
          }
        } catch (escKeyErr) {
          console.error('Escalation keyword error (non-fatal):', escKeyErr);
        }
      }

      // ── Funnel revision requests (merge phase 3) ────────────────────────
      // A client the funnel delivered to says "عدّلوا كذا" → priority designer
      // task + immediate ack, and the AI stays silent this turn. Placed AFTER
      // the escalation-keyword block on purpose: "عايز أكلم حد عشان أعدل"
      // must reach a human, and the module itself stands down on escalated
      // threads. Any decline falls through to the normal AI unchanged.
      if (messageText && conversationId && !handledOptOut) {
        try {
          const { maybeCreateFunnelRevisionTask } = await import('@/lib/funnel/revision');
          const handledRevision = await maybeCreateFunnelRevisionTask({
            conversationId,
            waId,
            clientName: profileName || undefined,
            messageText,
          });
          if (handledRevision) return; // client acked + task booked — do not double-answer
        } catch (revErr) {
          console.warn('[funnel-revision] check threw (non-fatal) — AI pipeline continues:', revErr);
        }
      }

      // AI processing — with double-reply guard + skip-trivial + debounce + escalation lock
      if (messageText && conversationId && !handledOptOut) {
        try {
          const settings = await getWhatsAppSettings();
          const aiPausedForConv = await isConversationAiPaused(conversationId);

          // CRITICAL: If conversation has been escalated to a human, AI must NOT reply
          try {
            const { getFirestore: getFsEsc } = await import('firebase-admin/firestore');
            const dbEscCheck = getFsEsc();
            // One retry on a transient read blip before resorting to the silence fail-safe below —
            // a single Firestore hiccup shouldn't silently drop the customer's message.
            let convEscData: Record<string, unknown> | undefined;
            try {
              convEscData = (await dbEscCheck.collection('whatsapp_conversations').doc(conversationId).get()).data();
            } catch (readErr) {
              // Retry a transient hiccup ONCE — but never a quota refusal. An immediate re-read
              // after RESOURCE_EXHAUSTED cannot succeed; it just doubles the reads (and the SDK's
              // internal retry backoff) on every inbound message during the exact outage that
              // caused it. The second attempt is also guarded so it can't take the handler down.
              if (isFirestoreQuotaError(readErr)) throw readErr;
              try {
                convEscData = (await dbEscCheck.collection('whatsapp_conversations').doc(conversationId).get()).data();
              } catch {
                convEscData = undefined;
              }
            }
            aiGateConversation = convEscData || aiGateConversation;
            if (convEscData?.escalated === true && convEscData?.assignedToAi !== true) {
              // Auto-resume safety: nothing else in the codebase ever clears `escalated`, so without
              // this an escalated conversation would silence the AI FOREVER. If no human serviced it
              // within the window, let the AI re-engage rather than leave a returning customer in
              // permanent silence. (An actively-handling human is still protected by the 6h handoff
              // guard 3c, which keys off a recent human reply.)
              const escAtMs = (() => {
                const t = convEscData.escalatedAt as { toMillis?: () => number } | undefined;
                return typeof t?.toMillis === 'function' ? t.toMillis() : 0;
              })();
              const ESCALATION_AUTO_RESUME_MS = 24 * 60 * 60 * 1000; // 24h — tune as needed
              if (escAtMs && Date.now() - escAtMs > ESCALATION_AUTO_RESUME_MS) {
                console.log(`[ai] stale escalation (>24h) for ${conversationId} — auto-resuming AI`);
                try { await dbEscCheck.collection('whatsapp_conversations').doc(conversationId).update({ escalated: false }); } catch { /* non-fatal */ }
                // Close the `escalations` record too — the flag came off, so a still-"pending"
                // document would be a ghost in every escalation count (messages.ts does the same
                // when a human reply clears the flag). Nobody serviced this one: say so.
                const staleEscId = convEscData.escalationId as string | undefined;
                if (staleEscId) {
                  try {
                    const { Timestamp: TsEsc } = await import('firebase-admin/firestore');
                    await dbEscCheck.collection('escalations').doc(staleEscId).update({
                      status: 'resolved', resolvedAt: TsEsc.now(), resolvedBy: 'ai-auto-resume', resolution: 'expired_unserviced',
                    });
                  } catch { /* non-fatal */ }
                }
              } else {
                console.log(`[ai-skip] conversation ${conversationId} escalated to human — AI silent`);
                return; // exit AI processing entirely
              }
            }
          } catch (escReadErr) {
            // Fail-safe: if we can't confirm the escalation state, stay silent rather than
            // risk the AI replying over a human who already took the conversation.
            console.error(`[ai-skip] escalation check failed for ${conversationId}; staying silent (fail-safe):`, escReadErr instanceof Error ? escReadErr.message : escReadErr);
            return;
          }

          // Re-read conversation to get latest assignment after possible changes above
          let convIsAiAssigned = assignedToAi;
          // Ownership facts used by the ai_only experiment guard below. Defaults are
          // safe: when assignedToAi is already true the owner IS the AI.
          let convEscalated = false;
          let convAssignedModerator: string | null = assignedToAi ? 'AI' : null;
          if (!assignedToAi) {
            try {
              const { getFirestore: getFsCheck } = await import('firebase-admin/firestore');
              const dbCheck = getFsCheck();
              const freshConv = await dbCheck.collection('whatsapp_conversations').doc(conversationId).get();
              const fresh = freshConv.data();
              aiGateConversation = fresh || {};
              convIsAiAssigned = fresh?.assignedToAi === true;
              convEscalated = fresh?.escalated === true;
              convAssignedModerator = (fresh?.assignedModerator as string | undefined) ?? null;
            } catch { /* use previous value */ }
          }

          if (!(await canAiAutoReply({ conversationId, lineId: 'cveeez', conversation: aiGateConversation, nowMs: Date.now() })).allowed) return;

          // Double-reply guard: In hybrid mode, only AI processes if assigned to AI
          const { getDistributionSettings: getDistSettings } = await import('@/lib/whatsapp-firestore');
          const distSettings = await getDistSettings();
          const isHybridMode = distSettings.distributionMode === 'hybrid' && distSettings.distributionEnabled;
          const scheduleAllowsAi = isAiAllowedBySchedule(distSettings);

          // Should AI process this message?
          //
          // THE INVARIANT: the AI only ever replies to a conversation it OWNS. Ownership
          // is granted by distribution (which now only hands the AI a conversation when
          // nobody is rostered — i.e. at night). This used to be enforced ONLY in hybrid
          // mode: switching distributionMode to load_based/round_robin, or turning
          // distribution off, silently dropped the ownership check and let the AI reply
          // to every message on top of the assigned human. Requiring ownership in every
          // mode fails CLOSED and is what makes "humans by day, AI at night" actually hold.
          //
          // The ai_only A/B bucket is the one deliberate exception, but it must still
          // yield the moment a human takes over — `experimentBucket` is never cleared on
          // handoff, so without this an escalated or human-assigned thread stayed under
          // AI control forever.
          const isAiOnlyExperiment = experimentBucket === 'ai_only'
            && !convEscalated
            && (!convAssignedModerator || convAssignedModerator === 'AI');
          const shouldAiProcess = isAiOnlyExperiment
            ? (settings.aiEnabled && !aiPausedForConv && scheduleAllowsAi)
            : (settings.aiEnabled && convIsAiAssigned && !aiPausedForConv && scheduleAllowsAi);

          if (shouldAiProcess) {
            // SAFETY 1: Toxicity filter — angry clients get immediate human handoff (no AI)
            try {
              const { detectToxicity } = await import('@/lib/toxicity-filter');
              const tox = detectToxicity(messageText);
              if (tox.isToxic && tox.suggestedAction !== 'continue') {
                console.log(`[safety:toxicity] level=${tox.level} keywords=${tox.matchedKeywords.join(',')} → handoff`);
                // Send calming message + escalate
                if (tox.calmingPrefix) {
                  const { sendTextMessage: sendCalm } = await import('@/lib/whatsapp-api');
                  const { saveOutboundMessage: saveCalm } = await import('@/lib/whatsapp-firestore');
                  if (!(await canAiAutoReply({ conversationId, lineId: 'cveeez', conversation: aiGateConversation, nowMs: Date.now() })).allowed) return;
                  const wamidCalm = await sendCalm(waId, tox.calmingPrefix);
                  await saveCalm({
                    to: waId,
                    type: 'text',
                    content: { text: tox.calmingPrefix },
                    waMessageId: wamidCalm,
                    sentBy: 'safety-toxicity',
                  });
                }
                // Trigger escalation
                try {
                  const { createEscalation } = await import('@/lib/escalation-service');
                  await createEscalation({
                    conversationId,
                    brand: 'cveeez', // official Meta line = cveeez brand (per-brand escalation gate)
                    reason: 'negative_sentiment',
                    reasonDetails: `Toxicity ${tox.level}: ${tox.matchedKeywords.join(', ')}`,
                    aiSummary: `العميل غاضب — ${tox.level}`,
                    clientPhone: phoneForRecords,
                    clientName: contact?.profile?.name || undefined,
                  });
                } catch (escErr) { console.error('Toxicity escalation failed:', escErr); }
                return; // AI does not reply
              }
            } catch (toxErr) { console.warn('Toxicity check failed (non-fatal):', toxErr); }

            // SAFETY 2: PII detection — alert if client sent card/CVV/national ID
            try {
              const { detectAndRedactPii } = await import('@/lib/pii-protection');
              const pii = detectAndRedactPii(messageText);
              if (pii.hasPii) {
                console.log(`[safety:pii] detected ${pii.types.join(',')} in conv ${conversationId} — escalating`);
                // Send safe instruction to client (don't echo their PII)
                const { sendTextMessage: sendPii } = await import('@/lib/whatsapp-api');
                const { saveOutboundMessage: savePii } = await import('@/lib/whatsapp-firestore');
                const piiMsg = '🔒 رصدنا بيانات حساسة في رسالتك (بطاقة دفع/رقم قومي). أمانك مهم — حضرتك هتتحوّل لمختص لتلقي بياناتك بأمان.';
                if (!(await canAiAutoReply({ conversationId, lineId: 'cveeez', conversation: aiGateConversation, nowMs: Date.now() })).allowed) return;
                const wamidPii = await sendPii(waId, piiMsg);
                await savePii({ to: waId, type: 'text', content: { text: piiMsg }, waMessageId: wamidPii, sentBy: 'safety-pii' });
                try {
                  const { createEscalation } = await import('@/lib/escalation-service');
                  await createEscalation({
                    conversationId,
                    brand: 'cveeez', // official Meta line = cveeez brand (per-brand escalation gate)
                    reason: 'payment_issue',
                    reasonDetails: `PII detected: ${pii.types.join(', ')}`,
                    aiSummary: 'العميل بعت بيانات حساسة',
                    clientPhone: phoneForRecords,
                    clientName: contact?.profile?.name || undefined,
                  });
                } catch { /* non-fatal */ }
                return; // AI does not reply
              }
            } catch (piiErr) { console.warn('PII check failed (non-fatal):', piiErr); }

            // SKIP RULE: trivial acknowledgements (شكرا، تمام، إيموجي) → no AI call needed
            const { shouldSkipAi } = await import('@/lib/ai-skip-rules');
            const skipResult = shouldSkipAi(messageText);
            if (skipResult.skip) {
              console.log(`[ai-skip] trivial message — skipping AI call for conv ${conversationId}`);
              return; // exit AI processing entirely, save tokens
            }

            // SKIP RULE: a receipt image with a payment caption ("تم التحويل" + screenshot).
            // The payment analyzer / night-sale path owns that turn — it will confirm, open the
            // task, or queue for review. The generic AI answering the caption too gave the client
            // two voices about their money within seconds of each other. Caption-less images never
            // reach here (the messageText gate above), so this only closes the captioned case.
            if (msg.type === 'image') {
              const { captionLooksLikePayment } = await import('./media-handler');
              if (captionLooksLikePayment(messageText)) {
                console.log(`[ai-skip] payment-captioned image for ${conversationId} — analyzer owns this turn`);
                return;
              }
            }

            // FAQ CACHE: instant fixed reply for common operational questions (saves tokens + faster)
            try {
              const { matchFaq } = await import('@/lib/faq-cache');
              const faqMatch = matchFaq(messageText);
              if (faqMatch) {
                console.log(`[faq-cache] matched FAQ ${faqMatch.faqId} for ${conversationId}`);
                // contact_human is a real "transfer me to a person" request, NOT a canned answer.
                // Actually ESCALATE (lock the AI out + alert admins) so the "هتتحوّل لخدمة العملاء"
                // promise is honored — otherwise the customer is told they'll be transferred and then
                // left in silence (the AI just returned). The escalation gate + 24h auto-resume apply.
                if (faqMatch.faqId === 'contact_human') {
                  try {
                    const { getFirestore: getFsCH, Timestamp: TsCH } = await import('firebase-admin/firestore');
                    await getFsCH().collection('whatsapp_conversations').doc(conversationId).set(
                      { escalated: true, escalationReason: 'customer_request', escalatedAt: TsCH.now(), assignedToAi: false }, { merge: true });
                    const { sendPushToUsers } = await import('@/lib/push-fcm');
                    await sendPushToUsers({
                      userIds: [], title: '🙋 عميل طلب موظف', body: `${profileName || waId}: محتاج إنسان`,
                      conversationId, event: 'whatsapp_escalation', includeAdmins: true,
                    });
                  } catch (chErr) { console.warn('[faq contact_human] escalation flag failed (non-fatal):', chErr); }
                }
                const { sendTextMessage: sendFaq } = await import('@/lib/whatsapp-api');
                const { saveOutboundMessage: saveFaq } = await import('@/lib/whatsapp-firestore');
                if (!(await canAiAutoReply({ conversationId, lineId: 'cveeez', conversation: aiGateConversation, nowMs: Date.now() })).allowed) return;
                const wamid = await sendFaq(waId, faqMatch.reply);
                await saveFaq({
                  to: waId,
                  type: 'text',
                  content: { text: faqMatch.reply },
                  waMessageId: wamid,
                  sentBy: 'ai-faq-cache',
                });
                return; // skip AI call entirely
              }
            } catch (faqErr) {
              console.warn('FAQ cache check failed (non-fatal):', faqErr);
            }

            // DEBOUNCE: wait 18s for user to finish typing — avoids replying mid-burst
            try {
              const { sendTypingIndicator } = await import('@/lib/whatsapp-api');
              await sendTypingIndicator(msg.id);
            } catch { /* non-fatal */ }

            const { markPendingReply, isStillLatestPending, clearPendingReply, delay, DEBOUNCE_WAIT_MS } = await import('@/lib/ai-debounce');
            const myStamp = await markPendingReply(conversationId);
            await delay(DEBOUNCE_WAIT_MS);
            const stillMine = await isStillLatestPending(conversationId, myStamp);
            if (!stillMine) {
              console.log(`[ai-debounce] newer message took over for ${conversationId} — abandoning this run`);
              return; // a newer message will trigger its own AI run
            }
            // NOTE: the pending stamp is intentionally NOT cleared here. It is re-checked again right
            // before the send (FINAL PRE-SEND GUARD) to close the burst double-send race where a
            // sibling run marks AFTER this point, then cleared only once the reply is actually sent.
            // Re-fetch latest message text in case of burst (use the most recent inbound)
            try {
              const { getConversationMessages: getMsgsForBurst } = await import('@/lib/whatsapp-firestore');
              const recentMsgs = await getMsgsForBurst(conversationId, 5);
              // getConversationMessages returns ASC (oldest→newest), so scan from the END to get the
              // LATEST inbound of the burst. (.find() from the front returns the OLDEST inbound — the
              // opposite of intent, which would make us reply to an earlier burst message.)
              let latestInbound: Record<string, unknown> | undefined;
              for (let i = recentMsgs.length - 1; i >= 0; i--) {
                if ((recentMsgs[i] as Record<string, unknown>).direction === 'inbound') { latestInbound = recentMsgs[i] as Record<string, unknown>; break; }
              }
              const latestText = ((latestInbound?.content as { text?: string } | undefined)?.text) as string | undefined;
              if (latestText && latestText.trim() && latestText !== messageText) {
                console.log(`[ai-debounce] burst: replying to latest message for ${conversationId}`);
                messageText = latestText;
              }
            } catch (burstErr) { console.warn('[ai-debounce] burst latest-message fetch failed (using original):', burstErr instanceof Error ? burstErr.message : burstErr); }
            // Get conversation history for context
            let conversationHistory = '';
            let lastOutboundText = '';
            let lastOutboundByHuman = false;
            let lastOutboundAt = 0;
            try {
              const { getConversationMessages } = await import('@/lib/whatsapp-firestore');
              // 12 recent turns is enough context for a reply; 20 inflated input tokens.
              const msgs = await getConversationMessages(conversationId, 12);
              conversationHistory = msgs.map((m: Record<string, unknown>) => {
                const dir = m.direction === 'inbound' ? 'العميل' : 'CVeeez';
                const content = m.content as { text?: string } | undefined;
                // Cap per-message text so a pasted CV / long message can't bloat the prompt.
                return `${dir}: ${(content?.text || '[ملف/صورة]').slice(0, 500)}`;
              }).join('\n');
              // Last thing WE sent — used below to break repeat loops + defer to an active human.
              // Every non-human, non-AI automated sender. AI replies all start with 'ai' (caught
              // below); humans use a Firebase uid. The `endsWith('-system')` catch-all future-proofs
              // any new *-system sender so a benign system message isn't misread as a human takeover.
              const SYSTEM_SENDERS = ['escalation-system', 'payment-system', 'smart-follow-up', 'cross-sell', 'broadcast', 'system', 'feedback-system', 'optout-system', 'safety-toxicity', 'safety-pii', 'scheduled'];
              for (let i = msgs.length - 1; i >= 0; i--) {
                const mm = msgs[i] as Record<string, unknown>;
                if (mm.direction !== 'inbound') {
                  lastOutboundText = ((mm.content as { text?: string } | undefined)?.text) || '';
                  const sb = String(mm.sentBy || '');
                  lastOutboundByHuman = !!sb && !sb.startsWith('ai') && !sb.endsWith('-system') && !SYSTEM_SENDERS.includes(sb);
                  const ts = mm.timestamp as { toMillis?: () => number } | undefined;
                  lastOutboundAt = (typeof ts?.toMillis === 'function' ? ts.toMillis() : 0) || 0;
                  break;
                }
              }
            } catch { /* ignore */ }

            // Get starred replies for few-shot examples (manual selections from moderator)
            let starredExamples = '';
            // Message-matched knowledge (objection playbook + field/LinkedIn expertise). Kept
            // SEPARATE from the generic examples so it survives the EXAMPLES_CHAR_BUDGET cut below —
            // it is the content most relevant to THIS message.
            let priorityKnowledge = '';
            try {
              const { getStarredReplies } = await import('@/lib/whatsapp-firestore');
              const starred = await getStarredReplies();
              if (starred.length > 0) {
                starredExamples = starred.slice(0, 8).map((s, i) =>
                  `مثال ${i + 1}:\nالعميل: ${s.clientMessage}\nالرد الناجح: ${s.moderatorReply}`
                ).join('\n\n');
              }
            } catch { /* ignore */ }

            // RAG: Find similar successful conversations (auto-learned from purchased tags)
            try {
              const { findRelevantSuccessfulExamples, formatExamplesForPrompt } = await import('@/lib/successful-examples');
              // Quick intent guess from message for filtering
              const lower = messageText.toLowerCase();
              let inferredIntent: 'greeting' | 'pricing' | 'objection' | 'closing' | 'service_request' | 'inquiry' = 'inquiry';
              if (/^(السلام|اهلا|مرحبا|hi|hello)/i.test(messageText.trim())) inferredIntent = 'greeting';
              else if (/سعر|تكلفة|كام|بكام/.test(lower)) inferredIntent = 'pricing';
              else if (/مكلف|غالي|خصم/.test(lower)) inferredIntent = 'objection';
              else if (/هبدأ|هدفع|ازاي ادفع|عاوز اشترك/.test(lower)) inferredIntent = 'closing';
              else if (/سيرة|cv|لينكدإن|بورتفوليو/.test(lower)) inferredIntent = 'service_request';

              const relevant = await findRelevantSuccessfulExamples(inferredIntent, messageText, 3);
              if (relevant.length > 0) {
                const ragBlock = formatExamplesForPrompt(relevant);
                starredExamples = starredExamples
                  ? `${starredExamples}\n\n=== أمثلة من بيعات ناجحة سابقة (تعلّم آلي) ===\n${ragBlock}`
                  : ragBlock;
                console.log(`[rag] injected ${relevant.length} successful examples for intent ${inferredIntent}`);
              }

              // Inject negative examples (things to AVOID) — recent thumbs-downs
              try {
                const { getFirestore: getFsNeg } = await import('firebase-admin/firestore');
                const dbNeg = getFsNeg();
                const negSnap = await dbNeg.collection('negative_examples')
                  .orderBy('createdAt', 'desc')
                  .limit(5)
                  .get();
                if (!negSnap.empty) {
                  const negBlock = negSnap.docs.map((d, i) => {
                    const data = d.data();
                    return `❌ مثال ${i + 1} (تجنب الأسلوب ده):\nالعميل: ${data.clientMessage}\nرد سيء: ${data.badReply}\nالسبب: ${data.reason}`;
                  }).join('\n\n');
                  starredExamples += `\n\n=== أمثلة سيئة لتجنبها ===\n${negBlock}`;
                }
              } catch { /* ignore */ }

              // Inject objection playbook if message matches a known objection
              try {
                const { matchObjection, formatPlaybookForPrompt } = await import('@/lib/objection-playbook');
                const matched = matchObjection(messageText);
                if (matched) {
                  priorityKnowledge += `\n\n${formatPlaybookForPrompt([matched])}`;
                  console.log(`[playbook] matched objection: ${matched.id}`);
                }
              } catch { /* ignore */ }

              // Inject field expertise (ATS / HR / أنواع / الخليج) — keyword-gated, zero cost otherwise
              try {
                const { getFieldKnowledge } = await import('@/lib/field-knowledge');
                const fieldBlock = getFieldKnowledge(messageText);
                if (fieldBlock) {
                  priorityKnowledge += `\n\n${fieldBlock}`;
                  console.log('[field-knowledge] injected for matching message');
                }
              } catch { /* ignore */ }

              // Inject LinkedIn service knowledge — keyword-gated (was defined but never wired)
              try {
                const { getLinkedInKnowledge } = await import('@/lib/linkedin-knowledge');
                const liBlock = getLinkedInKnowledge(messageText);
                if (liBlock) {
                  priorityKnowledge += `\n\n${liBlock}`;
                  console.log('[linkedin-knowledge] injected for matching message');
                }
              } catch { /* ignore */ }
            } catch (ragErr) {
              console.warn('RAG retrieval failed (non-fatal):', ragErr);
            }

            // Social proof is disabled per owner decision (Jun 2026) — no fabricated or
            // even real stats in client replies. Skip the stats read entirely (saves a
            // Firestore read per inbound). Re-enable ENABLE_SOCIAL_PROOF in sales-stats.ts
            // and restore the getSalesStats() call here to bring it back.
            const socialProofLine: string | undefined = undefined;

            // Cross-conversation memory — recognize returning clients
            try {
              const { getClientHistory, formatHistoryForPrompt } = await import('@/lib/client-history');
              const phoneE164 = waId?.startsWith('+') ? waId : `+${waId}`;
              const history = await getClientHistory(phoneE164, conversationId);
              if (history?.isReturningClient) {
                const block = formatHistoryForPrompt(history, contact?.profile?.name);
                if (block) {
                  starredExamples = starredExamples
                    ? `${starredExamples}\n\n${block}`
                    : block;
                  console.log(`[memory] returning client detected: ${history.conversationsCount} past convs, purchased=${history.hasPurchasedBefore}`);
                }
              }
            } catch (memErr) {
              console.warn('[memory] check failed', memErr);
            }

            // Lead Scoring — calculate buying intent (saved for UI prioritization)
            try {
              const { calculateLeadScore, persistLeadScore } = await import('@/lib/lead-scoring');
              const lead = await calculateLeadScore({ conversationId });
              if (lead) {
                await persistLeadScore(conversationId, lead);
                if (lead.level === 'on_fire' || lead.level === 'hot') {
                  console.log(`[lead-score] ${conversationId}: ${lead.score} ${lead.level} | ${lead.signals.join(', ')}`);
                }
              }
            } catch { /* non-fatal */ }

            // Funnel tracking — record stage transitions for analytics dashboard
            try {
              const { trackFunnelEvent, inferStageFromMessage } = await import('@/lib/funnel-tracker');
              await trackFunnelEvent(conversationId, 'first_message');
              const stage = inferStageFromMessage(messageText);
              if (stage) await trackFunnelEvent(conversationId, stage, messageText);
            } catch { /* non-fatal */ }

            // Client Profile + Industry Detection — tailor tone & content
            // Hoisted out of the try so the AI-decided media resolver below can pick an
            // industry-matched sample without paying for another conversation read.
            let detectedIndustry: string | undefined;
            try {
              const { detectClientProfile, formatProfileForPrompt } = await import('@/lib/client-profile');
              const detection = detectClientProfile(conversationHistory + ' ' + messageText);
              if (detection.confidence > 0) {
                detectedIndustry = detection.industry;
                const profileBlock = formatProfileForPrompt(detection);
                if (profileBlock) {
                  starredExamples = starredExamples
                    ? `${starredExamples}\n\n${profileBlock}`
                    : profileBlock;
                  console.log(`[profile] detected ${detection.profile} | ${detection.industry} (conf=${detection.confidence.toFixed(2)})`);
                }
                // Save to conversation for analytics
                try {
                  const { getFirestore: getFsP } = await import('firebase-admin/firestore');
                  await getFsP().collection('whatsapp_conversations').doc(conversationId).update({
                    clientProfile: detection.profile,
                    clientIndustry: detection.industry,
                  });
                } catch { /* non-fatal */ }
              }
            } catch (pErr) { console.warn('[profile] detection failed', pErr); }

            // Cost guard: the Gemini reply path has no token budget (unlike the Claude
            // path), so cap the two variable blocks to keep input tokens bounded on
            // long/heavy conversations. Keep the most-recent history and the
            // highest-priority examples (which are prepended first).
            const HISTORY_CHAR_BUDGET = 4000;
            const EXAMPLES_CHAR_BUDGET = 5000;
            if (conversationHistory.length > HISTORY_CHAR_BUDGET) {
              conversationHistory = conversationHistory.slice(-HISTORY_CHAR_BUDGET);
            }
            // Protect the message-matched knowledge from the budget cut: reserve its length first,
            // truncate only the generic examples, then prepend the knowledge so it is never dropped.
            const reservedKnowledge = priorityKnowledge.slice(0, EXAMPLES_CHAR_BUDGET);
            const genericExamplesBudget = Math.max(0, EXAMPLES_CHAR_BUDGET - reservedKnowledge.length);
            if (starredExamples.length > genericExamplesBudget) {
              starredExamples = starredExamples.slice(0, genericExamplesBudget);
            }
            starredExamples = [reservedKnowledge, starredExamples].filter(Boolean).join('\n\n');

            // Price-strategy experiment directive (inert unless this conversation is bucketed).
            let priceStrategyInstructions = settings.customInstructions || '';
            if (priceStrategyBucket === 'packages') {
              priceStrategyInstructions = `${priceStrategyInstructions}\n\n🧪 توجيه عرض السعر: ابدأ بمنيو باقات التوظيف بترتيب anchor-down (من الأغلى للأرخص) ورشّح الأنسب لمرحلة العميل — متبدأش بأرخص سعر.`.trim();
            } else if (priceStrategyBucket === 'budget') {
              priceStrategyInstructions = `${priceStrategyInstructions}\n\n🧪 توجيه عرض السعر: ابدأ بأبسط باقة ATS + Cover Letter بـ250 جنيه كمدخل اقتصادي، واعرض الأغلى بس لو العميل طلب أكتر.`.trim();
            }

            let replyResult = await generateAutoReply({
              clientMessage: messageText,
              clientName: contact?.profile?.name || undefined,
              conversationHistory: conversationHistory || undefined,
              customInstructions: priceStrategyInstructions || undefined,
              starredExamples: starredExamples || undefined,
              socialProof: socialProofLine,
            });

            // (Claude tiered-closing model removed — Gemini handles all stages now.)

            // PERSONALIZED CONFIRMATION (Phase 10.2): on commitment, ensure reply has name + industry
            try {
              const { isCommitmentMessage, ensurePersonalizedConfirmation } = await import('@/lib/commitment-reply');
              if (isCommitmentMessage(messageText)) {
                let clientIndustry: string | undefined;
                let jobTitle: string | undefined;
                try {
                  const { getFirestore: getFsConv } = await import('firebase-admin/firestore');
                  const convDoc = await getFsConv().collection('whatsapp_conversations').doc(conversationId).get();
                  const data = convDoc.data() || {};
                  clientIndustry = data.clientIndustry as string | undefined;
                  jobTitle = (data.extractedClientInfo as { jobTitle?: string } | undefined)?.jobTitle;
                } catch { /* non-fatal */ }
                replyResult.reply = ensurePersonalizedConfirmation(replyResult.reply, {
                  clientName: contact?.profile?.name,
                  clientIndustry,
                  jobTitle,
                });
                console.log(`[personalized-confirm] commitment detected for ${conversationId}`);
              }
            } catch { /* non-fatal */ }

            // SENTIMENT TRACKING: record tone, alert admin on negative streak
            try {
              if (replyResult.emotionalTone) {
                const { trackTone } = await import('@/lib/sentiment-tracker');
                await trackTone(
                  conversationId,
                  replyResult.emotionalTone as 'curious' | 'hesitant' | 'urgent' | 'frustrated' | 'ready_to_buy' | 'neutral',
                  contact?.profile?.name
                );
              }
            } catch { /* non-fatal */ }

            // In hybrid mode: AI always auto-sends when assigned (uses hybrid threshold)
            // In normal mode: follows autoSendEnabled setting
            const confidenceThreshold = isHybridMode
              ? (distSettings.hybridAiConfidenceThreshold || 0.5)
              : 0.5;
            // Fallback-provider replies are the Gemini-outage safety net: honor
            // their own shouldAutoSend even if it sits below a high custom
            // confidence threshold, otherwise the bot goes silent precisely
            // during the outage the fallback exists to survive.
            //
            // That comment described an intent the code never implemented: trusted fallbacks
            // return a FIXED confidence 0.7, and the live hybrid threshold is 0.9 — so every
            // outage reply silently failed the gate and the bot did exactly what this comment
            // says it must not do. Trusted fallbacks now use the base 0.5 floor; the custom
            // threshold keeps governing Gemini, whose confidence is genuinely model-graded.
            const isTrustedFallback =
              replyResult.aiProvider === 'diffgemma-fallback' || replyResult.aiProvider === 'nvidia-fallback';

            // ⚠️ A HIGH BAR ONLY HELPS IF SOMEBODY IS BEHIND IT.
            //
            // The custom hybrid threshold (live: 0.9) exists so a shaky reply becomes a
            // SUGGESTION a moderator improves instead of an auto-send. But in hybrid mode
            // auto-send already requires the conversation to be AI-OWNED — which is exactly
            // what distribution does when it finds NO human rostered for this shift. So the
            // strict bar was being applied only where its own premise is false, and the
            // "suggestion" went to a queue nobody reads.
            //
            // The cost was measured, not theorised (audit of 2026-08-04→06 live traffic):
            // a client asked "كم التكلفة؟" at 01:42, the reply missed 0.9, he got the
            // holding line "هرجعلك حالاً" and was never answered — two days later his
            // conversation is still the only one sitting in the morning queue, one of 100
            // flagged needsCoverage (52 of them older than a week).
            //
            // So: the owner's bar governs threads a human can still rescue; an unsupervised
            // one falls back to the safety floor — the same floor trusted fallbacks use, and
            // still gated by the hallucination/repeat/price guards below.
            const AUTOSEND_SAFETY_FLOOR = 0.5;
            const unsupervisedThread = isHybridMode && convIsAiAssigned;
            const effectiveThreshold = isTrustedFallback || unsupervisedThread
              ? Math.min(confidenceThreshold, AUTOSEND_SAFETY_FLOOR)
              : confidenceThreshold;
            if (unsupervisedThread && confidenceThreshold > AUTOSEND_SAFETY_FLOOR
              && replyResult.confidence < confidenceThreshold && replyResult.confidence >= effectiveThreshold) {
              console.log(
                `[ai-send] ${conversationId}: confidence ${replyResult.confidence} is below the custom bar `
                + `${confidenceThreshold} but nobody owns this thread — sending instead of queueing a suggestion nobody reads`,
              );
            }
            const meetsConfidence = replyResult.confidence >= effectiveThreshold;
            const baseAutoSend = isAiOnlyExperiment
              ? meetsConfidence  // experiment: AI auto-sends regardless of global autoSend (confidence gate stays as a safety floor)
              : isHybridMode
                ? (convIsAiAssigned && meetsConfidence)
                : (settings.autoSendEnabled && meetsConfidence);
            // QUALITY GATE: the LLM fallbacks (Groq/Zen/NVIDIA, used when Gemini quota is depleted)
            // produce unreliable Egyptian Arabic — they were the source of 100% of the catalogued
            // garbage (insults, "هزّي رأسك", scaffold leaks "هذا ردّي:", contradictory prices). NEVER
            // auto-send them to the customer; save a suggestion for a human instead. Gemini (good
            // quality) and the SAFE deterministic canned replies still auto-send (the autonomous
            // floor). Re-enable fallback auto-send only via env once a better fallback model is wired.
            const ALLOW_FALLBACK_AUTOSEND = process.env.ALLOW_FALLBACK_AUTOSEND === 'true';
            // DiffusionGemma proved fast (~0.7s) + high-quality in head-to-head testing → TRUSTED to
            // auto-send like Gemini (still gated by the hallucination/quality + price-range guards
            // below). NVIDIA joined the trusted tier 2026-08-05 with gemma-4-31b-it (4-case Arabic
            // sales head-to-head: budget rule followed verbatim, honest identity, clean output).
            // The rest (minimax = slow/timeouts, zen/groq = unreliable Arabic) stay suggestion-only.
            const isLlmFallback = replyResult.aiProvider === 'minimax-fallback' || replyResult.aiProvider === 'zen-fallback' || replyResult.aiProvider === 'groq-fallback';
            const suppressedFallback = isLlmFallback && !ALLOW_FALLBACK_AUTOSEND && baseAutoSend;
            const willAutoSend = baseAutoSend && !(isLlmFallback && !ALLOW_FALLBACK_AUTOSEND);
            const aiSentBy = isHybridMode ? 'ai-hybrid-reply' : 'ai-auto-reply';

            // MEDIA LIBRARY SUGGESTION: if client asked for sample/template, find a matching image
            try {
              const { suggestMediaForMessage } = await import('@/lib/media-library');
              const mediaSuggestion = await suggestMediaForMessage(messageText);
              if (mediaSuggestion) {
                const { getFirestore: getFsMs } = await import('firebase-admin/firestore');
                await getFsMs().collection('whatsapp_conversations').doc(conversationId).set({
                  suggestedMediaId: mediaSuggestion.id,
                  suggestedMediaUrl: mediaSuggestion.r2Url,
                  suggestedMediaName: mediaSuggestion.name,
                  suggestedMediaAt: new Date(),
                }, { merge: true });
                console.log(`[media-suggest] suggested ${mediaSuggestion.name} for ${conversationId}`);
              }
            } catch { /* non-fatal */ }

            await saveAiSuggestion(conversationId, msg.id, {
              suggestedReply: replyResult.reply,
              intent: replyResult.intent,
              confidence: replyResult.confidence,
              shouldAutoSend: willAutoSend,
              suggestedAction: replyResult.suggestedAction || 'none',
              aiProvider: replyResult.aiProvider || 'gemini',
            });

            // DEGRADED-AI ALERT: this reply came from a low-quality LLM fallback (Gemini quota
            // depleted) and was SUPPRESSED (not auto-sent). Without an alert the suggestion sits in
            // the queue unseen and the customer gets silence. Fire a GLOBALLY-throttled push (once /
            // 15 min) so staff know the AI is degraded and to work the review queue.
            if (suppressedFallback) {
              try {
                const { getFirestore: getFsDeg, Timestamp: TsDeg } = await import('firebase-admin/firestore');
                const degRef = getFsDeg().collection('whatsapp_settings').doc('ai_runtime');
                const lastDeg = ((await degRef.get()).data()?.lastDegradedAlertAt as { toMillis?: () => number } | undefined)?.toMillis?.() || 0;
                if (!lastDeg || Date.now() - lastDeg > 15 * 60 * 1000) {
                  await degRef.set({ lastDegradedAlertAt: TsDeg.now() }, { merge: true });
                  const { sendPushToUsers } = await import('@/lib/push-fcm');
                  await sendPushToUsers({
                    userIds: [],
                    title: '⚠️ الـAI شغّال بنموذج احتياطي',
                    body: 'Gemini واقفة — ردود الـAI متعلّقة في قائمة المراجعة بدل ما تتبعت. ادخلوا ردّوا على العملاء.',
                    conversationId,
                    event: 'whatsapp_low_confidence',
                    includeAdmins: true,
                  });
                }
              } catch { /* non-fatal */ }
            }

            // No human is watching the suggestion queue, so a low-confidence reply
            // (willAutoSend=false) would leave the customer in total silence with nobody alerted.
            // Ping admins so someone steps in. (The hallucination/loop guards below alert on their
            // own paths; this covers the plain low-confidence case.)
            //
            // Widened 2026-08-04 from "AI-only experiment" to ANY conversation the AI owns: with
            // the AI running the 16:00–08:00 shift, an ordinary AI-assigned conversation has
            // exactly as little human supervision as an experiment one did.
            const aiIsUnsupervised = isAiOnlyExperiment || convIsAiAssigned;
            if (aiIsUnsupervised && !willAutoSend) {
              // Tell the customer something rather than going quiet, and put the conversation
              // in the morning queue. Cooldown + queueing live in the helper.
              try {
                const { sendHoldingReplyAndQueue } = await import('@/lib/ai-holding-reply');
                await sendHoldingReplyAndQueue({ conversationId, waId, reason: 'low_confidence' });
              } catch { /* non-fatal */ }
            }
            if (isAiOnlyExperiment && !willAutoSend) {
              try {
                // Throttle to once / 30 min per conversation so a persistently-unsure chat doesn't
                // blast admins on every single turn (the push has no dedup otherwise).
                const { getFirestore: getFsLC, Timestamp: TsLC } = await import('firebase-admin/firestore');
                const lcRef = getFsLC().collection('whatsapp_conversations').doc(conversationId);
                const lastLcAt = ((await lcRef.get()).data()?.lastLowConfAlertAt as { toMillis?: () => number } | undefined)?.toMillis?.() || 0;
                if (!lastLcAt || Date.now() - lastLcAt > 30 * 60 * 1000) {
                  await lcRef.set({ lastLowConfAlertAt: TsLC.now() }, { merge: true });
                  const { sendPushToUsers } = await import('@/lib/push-fcm');
                  await sendPushToUsers({
                    userIds: [],
                    title: '🤖 محادثة تجربة محتاجة تدخّل',
                    body: 'الـAI ثقته ضعيفة في محادثة AI-only — مفيش موظف معيّن، راجعها',
                    conversationId,
                    event: 'whatsapp_low_confidence',
                    includeAdmins: true,
                  });
                }
              } catch { /* non-fatal */ }
            }

            if (willAutoSend) {
              // SAFETY 3: Hallucination Guard — validate prices/claims before sending
              try {
                const { validateAiReply } = await import('@/lib/hallucination-guard');
                const guard = validateAiReply(replyResult.reply);
                if (!guard.ok) {
                  console.warn(`[safety:hallucination] BLOCKED reply — reason=${guard.reason} flagged=${guard.flaggedPrice || guard.flaggedPhrase}`);
                  // Don't send the AI reply; mark for moderator review instead
                  await saveAiSuggestion(conversationId, msg.id, {
                    suggestedReply: replyResult.reply,
                    intent: replyResult.intent,
                    confidence: 0.1, // forces moderator review
                    shouldAutoSend: false,
                    suggestedAction: 'assign_moderator',
                  });
                  // Notify admin
                  try {
                    const { sendPushToUsers } = await import('@/lib/push-fcm');
                    await sendPushToUsers({
                      userIds: [],
                      title: '🛡️ Hallucination Guard فعّل',
                      body: `AI كاد يبعت رد فيه خطأ (${guard.reason}) — راجع المحادثة`,
                      conversationId,
                      event: 'whatsapp_low_confidence',
                      includeAdmins: true,
                    });
                  } catch { /* non-fatal */ }
                  // Say SOMETHING and queue for morning — an admin push is invisible to the
                  // customer, and at 3am there is nobody to act on it.
                  try {
                    const { sendHoldingReplyAndQueue } = await import('@/lib/ai-holding-reply');
                    await sendHoldingReplyAndQueue({ conversationId, waId, reason: 'hallucination_guard' });
                  } catch { /* non-fatal */ }
                  return; // do not send the bad reply
                }
              } catch (gErr) { console.warn('Hallucination guard failed (non-fatal):', gErr); }

              // SAFETY 3b: Repeat-loop guard — if the AI is about to send (near-)exactly what it
              // already sent last time, it's stuck in a loop (parroting the same line without
              // answering the question). Don't repeat — hand off to a human instead. Only treat
              // SUBSTANTIAL repeats as loops (>=20 normalized chars): short confirmations like
              // "تمام"/"اوكي"/"تحت أمرك" are legitimately repeatable and shouldn't trigger a handoff.
              const normForLoop = (s: string) => (s || '').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
              const replyNorm = normForLoop(replyResult.reply);
              if (lastOutboundText && replyNorm.length >= 20 && replyNorm === normForLoop(lastOutboundText)) {
                console.warn(`[safety:loop] AI about to repeat its last reply for ${conversationId} — handing off instead of looping`);
                await saveAiSuggestion(conversationId, msg.id, {
                  suggestedReply: replyResult.reply,
                  intent: replyResult.intent,
                  confidence: 0.1,
                  shouldAutoSend: false,
                  suggestedAction: 'assign_moderator',
                });
                try {
                  const { sendPushToUsers } = await import('@/lib/push-fcm');
                  await sendPushToUsers({
                    userIds: [],
                    title: '🔁 AI كرر نفسه',
                    body: 'الـAI كاد يعيد نفس الرد بدون ما يجاوب — محتاج تدخّل بشري',
                    conversationId,
                    event: 'whatsapp_low_confidence',
                    includeAdmins: true,
                  });
                } catch { /* non-fatal */ }
                try {
                  const { sendHoldingReplyAndQueue } = await import('@/lib/ai-holding-reply');
                  await sendHoldingReplyAndQueue({ conversationId, waId, reason: 'repeat_loop' });
                } catch { /* non-fatal */ }
                return; // do not send the repeated reply
              }

              // SAFETY 3c: Human-handoff guard — if the LAST outbound was from a human moderator
              // *recently*, a person is actively handling this chat. Don't auto-send over them (the
              // #1 customer-confusion source: "بعتذر الـAI كان بيرد عليك"). Save a suggestion instead.
              // Bounded by a recency window so the AI re-engages if the human took the chat once and
              // then went idle — otherwise a single human reply would freeze the AI on this
              // conversation FOREVER, and a customer returning later would get pure silence. If we
              // can't determine the human reply's time, we defer (fail toward not talking over them).
              const HUMAN_HANDOFF_DEFER_MS = 6 * 60 * 60 * 1000; // 6h — tune if humans handle slower
              const humanIsActive = lastOutboundByHuman && (!lastOutboundAt || (Date.now() - lastOutboundAt) < HUMAN_HANDOFF_DEFER_MS);
              if (humanIsActive) {
                console.log(`[ai-skip] recent reply was from a human for ${conversationId} — AI won't auto-send (suggestion saved)`);
                await saveAiSuggestion(conversationId, msg.id, {
                  suggestedReply: replyResult.reply,
                  intent: replyResult.intent,
                  confidence: replyResult.confidence,
                  shouldAutoSend: false,
                  suggestedAction: 'none',
                });
                return;
              }

              // FINAL PRE-SEND GUARD — re-validate at the latest possible moment. The escalation/
              // pause/opt-out state was read BEFORE the 18s debounce wait, and a sibling burst run may
              // have become the latest since our earlier check. Re-read fresh conversation state +
              // re-screen the (possibly burst-swapped) message so we never reply over a human who
              // took/paused/escalated the chat during the wait, reply to a customer who just opted
              // out, auto-reply to a toxic message, or double-send.
              try {
                const { getFirestore: getFsFinal } = await import('firebase-admin/firestore');
                const fresh = (await getFsFinal().collection('whatsapp_conversations').doc(conversationId).get()).data() || {};
                if ((fresh.escalated === true && fresh.assignedToAi !== true) || fresh.aiPaused === true || fresh.optedOut === true) {
                  console.log(`[ai-skip] state changed during debounce for ${conversationId} (escalated/paused/optedOut) — AI silent`);
                  return;
                }
                // PAYMENT OWNERSHIP: the payment analyzer / night-sale answered this conversation
                // while we were debouncing (both pipelines fire in parallel off the same webhook).
                // Their reply is authoritative about the client's money — this generic reply would
                // be a second, often contradictory voice seconds later ("تم تأكيد الدفع" beside
                // "ابعتلي الإيصال"). The caption-keyword skip above catches obvious receipts
                // up-front; this catches every remaining path because it checks what actually
                // HAPPENED rather than guessing from the caption.
                const paymentHandledMs = (fresh.paymentHandledAt as { toMillis?: () => number } | undefined)?.toMillis?.() ?? 0;
                if (paymentHandledMs && Date.now() - paymentHandledMs < 5 * 60_000) {
                  console.log(`[ai-skip] payment pipeline replied ${Math.round((Date.now() - paymentHandledMs) / 1000)}s ago for ${conversationId} — AI silent`);
                  return;
                }
                // ADOPTION OWNERSHIP (merge phase 1): the salesman handed this conversation to the
                // CV pipeline while this turn was debouncing. The client's quick reply raced the
                // adoption write — its funnel gate check ran against the PRE-adoption state, so it
                // fell through to this generic path. Without this re-check the client hears the
                // machine's question AND, ~18s later, a generic AI answer on top of it.
                const freshFunnel = fresh.funnelState as { stepId?: string; completedAt?: unknown } | undefined;
                if (freshFunnel?.stepId && !freshFunnel.completedAt) {
                  console.log(`[ai-skip] conversation was adopted into the CV pipeline mid-debounce (${conversationId} @ ${freshFunnel.stepId}) — AI silent`);
                  return;
                }
              } catch (frErr) {
                console.error(`[ai-skip] final state re-read failed for ${conversationId}; staying silent (fail-safe):`, frErr instanceof Error ? frErr.message : frErr);
                return;
              }
              try {
                const { isOptOutMessage } = await import('@/lib/whatsapp/opt-out');
                if (isOptOutMessage(messageText)) { console.log(`[ai-skip] final opt-out check for ${conversationId} — AI silent`); return; }
                const { detectToxicity } = await import('@/lib/toxicity-filter');
                const finalTox = detectToxicity(messageText);
                if (finalTox.isToxic && finalTox.suggestedAction !== 'continue') {
                  console.log(`[ai-skip] final toxicity check for ${conversationId} — not auto-replying`);
                  return;
                }
                const { detectAndRedactPii } = await import('@/lib/pii-protection');
                if (detectAndRedactPii(messageText).hasPii) {
                  // The burst-swapped message carries card/national-ID PII — don't auto-reply to it.
                  // Its own webhook run runs the full PII escalation (safe message + createEscalation).
                  console.log(`[ai-skip] final PII check for ${conversationId} — not auto-replying`);
                  return;
                }
              } catch { /* non-fatal */ }
              if (!(await isStillLatestPending(conversationId, myStamp))) {
                console.log(`[ai-debounce] a newer run took over before send for ${conversationId} — abandoning`);
                return;
              }

              // Prepend AI disclosure on first AI message in this conversation
              let finalReply = replyResult.reply;
              try {
                const { getDisclosureIfFirstTime } = await import('@/lib/ai-disclosure');
                const disclosure = await getDisclosureIfFirstTime(conversationId);
                if (disclosure) finalReply = disclosure + replyResult.reply;
              } catch { /* non-fatal */ }

              const { sendTextMessage, sendMediaByIdMessage, uploadMedia } = await import('@/lib/whatsapp-api');
              const { saveOutboundMessage } = await import('@/lib/whatsapp-firestore');

              // AI-DECIDED MEDIA: the model asked for an attachment via `attachMedia`.
              // Resolved BEFORE sending so the reply rides along as the caption (one message,
              // the way a human sends a sample) and so a resolution miss degrades silently to
              // plain text — the prompt forbids the reply from claiming a file was sent, so a
              // miss is invisible to the client rather than a broken promise.
              let aiMediaItem: Awaited<ReturnType<typeof import('@/lib/ai-media-send').resolveAiMedia>> = null;
              if (replyResult.attachMedia && replyResult.attachMedia !== 'none') {
                try {
                  const { resolveAiMedia } = await import('@/lib/ai-media-send');
                  aiMediaItem = await resolveAiMedia(replyResult.attachMedia, {
                    industry: detectedIndustry,
                    brandScope: 'global',
                    // The client's own words pick the service family — a Europass request must
                    // never be answered with an ATS sample. The reply is included because the
                    // model often names the service it just recommended.
                    requestHint: `${messageText} ${replyResult.reply}`,
                  });
                  console.log(
                    `[ai-media] ${replyResult.attachMedia} for ${conversationId} → ` +
                    (aiMediaItem ? `sending "${aiMediaItem.name}"` : 'no library match, text only'),
                  );
                } catch (mErr) { console.warn('[ai-media] resolve threw', mErr); }
              }

              // VOICE REPLY: if client sent audio + voice replies enabled → reply with voice
              let waMessageId: string;
              let messageType: 'text' | 'audio' | 'image' | 'document' = 'text';
              // The catch below re-sends as plain text. That is correct when the MEDIA/voice
              // attempt failed, but not when a plain-text send already reached WhatsApp and then
              // threw (e.g. a timeout after delivery) — that would deliver the same message twice.
              // Flipped immediately before any text send so the catch can tell the two apart.
              let plainTextAttempted = false;
              try {
                const { generateVoiceReply, shouldSendVoiceReply } = await import('@/lib/voice-reply');
                if (shouldSendVoiceReply({
                  lastInboundType: msg.type,
                  conversationStage: replyResult.conversationStage,
                  emotionalTone: replyResult.emotionalTone,
                  replyLength: finalReply.length,
                })) {
                  const voice = await generateVoiceReply(finalReply);
                  if (voice) {
                    const mediaId = await uploadMedia(voice.audioBuffer, voice.mimeType, 'reply.mp3');
                    if (!(await canAiAutoReply({ conversationId, lineId: 'cveeez', conversation: aiGateConversation, nowMs: Date.now() })).allowed) return;
                    waMessageId = await sendMediaByIdMessage(waId, 'audio', mediaId);
                    messageType = 'audio';
                    console.log(`[voice-reply] sent voice reply for ${conversationId}`);
                  } else {
                    plainTextAttempted = true;
                    if (!(await canAiAutoReply({ conversationId, lineId: 'cveeez', conversation: aiGateConversation, nowMs: Date.now() })).allowed) return;
                    waMessageId = await sendTextMessage(waId, finalReply);
                  }
                } else if (aiMediaItem) {
                  // Media + reply as caption = one message, like a moderator sending a sample.
                  const { sendAiMediaOfficial } = await import('@/lib/ai-media-send');
                  if (!(await canAiAutoReply({ conversationId, lineId: 'cveeez', conversation: aiGateConversation, nowMs: Date.now() })).allowed) return;
                  const sent = await sendAiMediaOfficial(waId, aiMediaItem, finalReply);
                  if (sent) {
                    waMessageId = sent.waMessageId;
                    messageType = sent.type;
                  } else {
                    plainTextAttempted = true;
                    if (!(await canAiAutoReply({ conversationId, lineId: 'cveeez', conversation: aiGateConversation, nowMs: Date.now() })).allowed) return;
                    waMessageId = await sendTextMessage(waId, finalReply);
                  }
                } else {
                  plainTextAttempted = true;
                  if (!(await canAiAutoReply({ conversationId, lineId: 'cveeez', conversation: aiGateConversation, nowMs: Date.now() })).allowed) return;
                  waMessageId = await sendTextMessage(waId, finalReply);
                }
              } catch (vErr) {
                if (plainTextAttempted) {
                  // A plain-text send was already in flight; retrying here risks a double delivery.
                  console.error('[ai-send] text send threw after being attempted — NOT retrying:', vErr);
                  throw vErr;
                }
                console.warn('[voice-reply] fell back to text:', vErr);
                plainTextAttempted = true;
                if (!(await canAiAutoReply({ conversationId, lineId: 'cveeez', conversation: aiGateConversation, nowMs: Date.now() })).allowed) return;
                waMessageId = await sendTextMessage(waId, finalReply);
              }

              await saveOutboundMessage({
                to: waId,
                type: messageType,
                content: {
                  text: finalReply, // keep text for display + transcription record
                  // When the AI attached a library file, record it so the dashboard renders the
                  // actual image/document instead of a bare caption.
                  ...(aiMediaItem && (messageType === 'image' || messageType === 'document')
                    ? {
                      mediaUrl: aiMediaItem.r2Url,
                      mimeType: aiMediaItem.mimeType,
                      fileName: aiMediaItem.name,
                      caption: finalReply,
                    }
                    : {}),
                },
                waMessageId,
                sentBy: aiSentBy,
                aiProvider: replyResult.aiProvider || 'gemini', // internal badge: which engine replied
              });

              // Release the debounce lock now that the reply has actually been sent.
              await clearPendingReply(conversationId);

              // ═══ ADOPTION (merge phase 1) ═══════════════════════════════════════════
              // The client just committed to a CV service. Hand the conversation to the
              // deterministic pipeline: it collects the missing data, renders the blurred
              // preview at the price THIS sale agreed, and takes payment after the client
              // has seen their own CV. Two guards, both required:
              //  • the LLM's structured agreedService signal (knows WHICH service), and
              //  • a deterministic commitment regex on the client's own words (kills the
              //    false-positive where the model marks enthusiasm as agreement).
              // Failure is non-fatal by design — the sale continues on the classic path
              // (the follow-up asks for data manually) rather than dying on a handoff.
              try {
                const agreed = replyResult.agreedService;
                const COMMIT_RE = /هبدأ|ابدأ|أبدأ|هدفع|ادفع|أدفع|موافق|اتفقنا|جاهز|يلا نبدأ|تمام نبدأ|نبدأ|ماشي يلا|اوك نبدأ|خلاص اعمل|اعملها|اعمليها|اعملي|توكلنا|بسم الله|يلا بينا|احجزلي|سجلني|سجّلني|ابعت طريقة الدفع|ابعت رابط/;
                const PROMISE_RE = /هتشوفها|تشوفها بعينك|معاينة|هجهزلك السيرة/;
                // NEGATIVE guard: the PROMISE_RE net must never fire on the model's worst
                // false-positive class — a question misread as agreement.
                const looksLikeQuestion = /[?؟]|بكام|كام\s|ازاي|إزاي|امتى|إمتى/.test(messageText);
                const commit = COMMIT_RE.test(messageText);
                const promiseSent = PROMISE_RE.test(finalReply) && !looksLikeQuestion;
                const agreedCv = !!agreed && agreed.startsWith('cv_');

                // ⚠️ THE PROMISE IS THE CONTRACT — it cannot depend on an LLM field.
                //
                // Adoption used to require `agreedService=cv_*` before it would even look at
                // the other signals, and the only log line lived INSIDE that gate. Live case
                // 201554499107 (2026-08-06 07:48): the client wrote "نبدأ", the AI replied
                // "هجهزلك السيرة وهتشوفها بعينك *قبل ما تدفع أي حاجة*" — both regexes match,
                // proven — but the model never set agreedService, so the machine never took
                // over, NOTHING was logged, and hours later a human collected the data by hand
                // and asked for payment up front. The client was promised a preview and
                // charged first: the exact opposite of what we told him, in writing.
                //
                // Structural, not a fluke: every fallback engine (diffgemma/nvidia/minimax/
                // zen/groq) returns a hardcoded object with no agreedService at all, so during
                // a Gemini outage EVERY commitment hits this wall.
                //
                // So the sent PROMISE is now a sufficient service signal on its own — the
                // prompt only produces that wording for a CV commitment (non-CV services keep
                // the pay-now close), and the template is inferred from what we just said.
                // A bare commitment with neither signal still does NOT adopt (that is the
                // LinkedIn/portfolio false-positive class) — but it is now RECORDED.
                if (agreedCv || promiseSent || commit) {
                  const inferSource = `${finalReply} ${messageText}`;
                  const inferredTemplate: 'ats' | 'standard' | 'gulf' | 'europass' =
                    agreedCv
                      ? (agreed!.replace('cv_', '') as 'ats' | 'standard' | 'gulf' | 'europass')
                      : /europass|يوروباس|أوروب|اوروب/i.test(inferSource) ? 'europass'
                        : /gulf|الخليج|خليجي|السعودية|الإمارات|الامارات/i.test(inferSource) ? 'gulf'
                          : /standard|ستاندرد|ستاندر/i.test(inferSource) ? 'standard'
                            : 'ats';
                  const inferredLanguage: 'ar' | 'en' | 'both' | undefined =
                    replyResult.agreedLanguage
                    ?? (/لغتين|مزدوج|عربي\s*\+\s*إنجليزي|عربي وانجليزي/i.test(inferSource) ? 'both'
                      : /english|إنجليزي|انجليزي|بالانجليزي|بالإنجليزي/i.test(inferSource) ? 'en'
                        : undefined);

                  if (agreedCv || promiseSent) {
                    const { adoptConversationIntoCvPipeline } = await import('@/lib/funnel/runtime');
                    const adoption = await adoptConversationIntoCvPipeline({
                      conversationId,
                      waId,
                      clientName: contact?.profile?.name || undefined,
                      seeds: {
                        cvTemplate: inferredTemplate,
                        cvLanguage: inferredLanguage,
                        agreedPriceEgp: typeof replyResult.agreedPriceEgp === 'number' ? replyResult.agreedPriceEgp : undefined,
                        clientIndustry: detectedIndustry,
                      },
                    });
                    console.log(
                      `[adopt] ${conversationId}: ${adoption.adopted ? `→ ${adoption.stepId}` : `skipped (${adoption.reason})`}`
                      + ` | signals: agreedService=${agreed ?? 'none'} commit=${commit} promise=${promiseSent}`
                      + ` template=${inferredTemplate}${agreedCv ? '' : ' (inferred)'}`,
                    );
                    // A promise went out and the pipeline still did not take it (preflight off,
                    // opted out, no entry step). Persist it: this is the one failure that
                    // strands a client holding a written promise, and it must be queryable
                    // instead of living for 30 days in a log line nobody greps.
                    if (!adoption.adopted && promiseSent) {
                      try {
                        const { getFirestore: getFsAdopt, Timestamp: TsAdopt } = await import('firebase-admin/firestore');
                        await getFsAdopt().collection('whatsapp_conversations').doc(conversationId).set({
                          adoptionMissed: {
                            at: TsAdopt.now(), reason: adoption.reason || 'unknown',
                            agreedService: agreed ?? null, commit, promiseSent,
                          },
                        }, { merge: true });
                      } catch { /* non-fatal */ }
                    }
                  } else {
                    // Commitment words with no CV signal at all — deliberately NOT adopted
                    // (could be LinkedIn, a portfolio, or plain enthusiasm), but recorded so
                    // "the AI closed and the machine never started" stops being invisible.
                    console.log(
                      `[adopt-signal] ${conversationId}: commit words but no CV signal`
                      + ` (agreedService=${agreed ?? 'none'}) — not adopting`,
                    );
                  }
                }
              } catch (adoptErr) {
                console.error('[adopt] failed (non-fatal):', adoptErr);
              }

              // NIGHT-SHIFT OBSERVABILITY: one merge-increment on a per-day doc so the owner can
              // answer "what did the AI do while I was asleep?" without scanning conversations.
              // Same doc the holding-reply helper writes its `stuck.*` counters to.
              try {
                const { FieldValue: FvNight, Timestamp: TsNight } = await import('firebase-admin/firestore');
                const { getFirestore: getFsNight } = await import('firebase-admin/firestore');
                const dayKeyNight = new Intl.DateTimeFormat('en-CA', {
                  timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit',
                }).format(new Date());
                await getFsNight().collection('ai_night_activity').doc(dayKeyNight).set({
                  sent: FvNight.increment(1),
                  ...(messageType !== 'text' ? { [`media.${messageType}`]: FvNight.increment(1) } : {}),
                  updatedAt: TsNight.now(),
                }, { merge: true });
              } catch { /* non-fatal */ }

              // QUOTE SIGNAL: if the auto-sent reply contains a price, flag that this lead
              // has been quoted. The smart follow-up engine uses this to build the
              // "got a price/details but didn't buy" segment (no such signal existed before).
              try {
                // Capture the ACTUAL amounts quoted, not just the fact of a quote. The night-sale
                // auto-close (lib/night-sale.ts) matches an incoming receipt against these numbers
                // to decide it can safely open the task by itself — a menu reply can quote several
                // packages (1490/890/560), so this is a list, newest reply wins outright.
                // المنطق اتنقل لـ`src/lib/whatsapp/quote-detect.ts` عشان مسار الرد
                // البشري يستخدم **نفس** القاعدة. كان هنا inline وبيشتغل على ردود
                // الـAI بس، فعميل سعّرله بني آدم مكانش بيتعلّم «وصله سعر» — لا في
                // البورد ولا في مطابقة إيصالات `night-sale`.
                const { extractQuotedAmounts, quoteUpdate } = await import('@/lib/whatsapp/quote-detect');
                const quotedAmounts = extractQuotedAmounts(finalReply);
                if (quotedAmounts.length) {
                  const { getFirestore: getFsQuote, Timestamp: TsQuote } = await import('firebase-admin/firestore');
                  await getFsQuote().collection('whatsapp_conversations').doc(conversationId).set(
                    quoteUpdate(quotedAmounts, TsQuote.now()),
                    { merge: true },
                  );
                }
              } catch { /* non-fatal */ }

              // Attendance: log any moderators who were observing this conversation when AI replied.
              try {
                const { getFirestore: getFsObs } = await import('firebase-admin/firestore');
                const dbObs = getFsObs();
                const observersSnap = await dbObs.collection('moderator_presence')
                  .where('activeConversationId', '==', conversationId)
                  .get();
                const now = Date.now();
                const OBSERVE_WINDOW_MS = 90_000;
                const observers: { uid: string; name: string }[] = [];
                observersSnap.forEach((d) => {
                  const data = d.data();
                  const last = data.lastHeartbeatAt?.toMillis?.() ?? 0;
                  if (now - last <= OBSERVE_WINDOW_MS && data.tabVisible) {
                    observers.push({ uid: data.uid || d.id, name: (data.name as string) || 'مشرف' });
                  }
                });
                if (observers.length > 0) {
                  const convObs = await dbObs.collection('whatsapp_conversations').doc(conversationId).get();
                  const customerName = (convObs.data()?.clientName as string | undefined)
                    || (convObs.data()?.clientPhone as string | undefined);
                  const { ModeratorActivityHelpersAdmin } = await import('@/lib/activity-logger-admin');
                  await Promise.all(observers.map((o) =>
                    ModeratorActivityHelpersAdmin.aiReplyObserved({
                      moderatorUid: o.uid,
                      moderatorName: o.name,
                      conversationId,
                      customerName,
                    })
                  ));
                }
              } catch (obsErr) {
                console.warn('[ai-handler] observer-log failed (non-fatal):', obsErr);
              }

              // TRUST ENGINE: deliver industry sample / review / guarantee at the right moment.
              // Each signal fires at most once per conversation.
              try {
                const { decideTrustSignal, recordTrustSignalSent } = await import('@/lib/trust-engine');
                const { getFirestore: getFsTrust } = await import('firebase-admin/firestore');
                const dbTrust = getFsTrust();
                const convTrust = await dbTrust.collection('whatsapp_conversations').doc(conversationId).get();
                const convTrustData = convTrust.data() || {};
                // The guarantee card promises "you see it before you pay" — TRUE for the CV
                // pipeline, FALSE for LinkedIn/portfolio/packages, which the prompt closes
                // pay-first. Tell the engine which sale this is; anything unknown gets the
                // wording that holds for every service.
                const isCvDeal = Boolean(
                  replyResult.agreedService?.startsWith('cv_')
                  || (convTrustData.funnelState as { stepId?: string } | undefined)?.stepId,
                );
                const trustResult = await decideTrustSignal({
                  conversationId,
                  industry: (convTrustData.clientIndustry as string | undefined),
                  lastInboundText: messageText,
                  trustSignalsSent: (convTrustData.trustSignalsSent as string[] | undefined) || [],
                  isCvDeal,
                });
                // A deferral guard used to live here ("skip if our reply ends in a
                // question"), and review killed it: the prompt's golden rule is that
                // nearly EVERY reply ends in one question, and the objection that
                // triggers a signal is only ever read from the CURRENT inbound message —
                // so deferring meant never sending it at all. A sample image landing
                // right after "بتشتغل في إيه؟" is what a good moderator does anyway; the
                // 07:17 complaint was never the timing, it was that the file never came.
                //
                // Never a second media message in the same turn, though: if the AI
                // already attached a file to its own reply, the client has one in hand.
                if (trustResult && !(trustResult.media && aiMediaItem)) {
                  // ⚠️ THE ARTIFACT IS THE POINT. This block used to send the text and
                  // then write the file id into `suggestedMedia*` for a moderator to
                  // deliver by hand — so at 07:17 on a shift the AI was covering alone,
                  // a client was told "هبعتلك نموذج CV من مجالك 📎" and received
                  // nothing at all (201554499107, 2026-08-06). The engine had already
                  // RESOLVED the right file; only the send was missing. Media now goes
                  // out with the message as its caption, exactly like the AI's own
                  // attachMedia path two hundred lines above.
                  const { sendTextMessage: sendTrustText } = await import('@/lib/whatsapp-api');
                  let trustWaId: string | null = null;
                  let trustType: 'text' | 'image' | 'document' = 'text';
                  let trustMedia: typeof trustResult.media | null = null;

                  if (trustResult.media) {
                    const { sendAiMediaOfficial } = await import('@/lib/ai-media-send');
                    if (!(await canAiAutoReply({ conversationId, lineId: 'cveeez', conversation: aiGateConversation, nowMs: Date.now() })).allowed) return;
                    const sentMedia = await sendAiMediaOfficial(waId, trustResult.media, trustResult.message);
                    if (sentMedia) {
                      trustWaId = sentMedia.waMessageId;
                      trustType = sentMedia.type;
                      trustMedia = trustResult.media;
                    }
                  }
                  // No artifact, or the send failed: the copy for a media signal
                  // DESCRIBES a file ("ده نموذج…"), so sending it alone would be the
                  // same broken promise in a new costume. Stay silent and leave the
                  // signal unrecorded so it can fire properly on a later turn — only
                  // the artifact-less guarantee card may go out as plain text.
                  if (!trustWaId && !trustResult.media) {
                    if (!(await canAiAutoReply({ conversationId, lineId: 'cveeez', conversation: aiGateConversation, nowMs: Date.now() })).allowed) return;
                    trustWaId = await sendTrustText(waId, trustResult.message);
                  }

                  if (trustWaId) {
                    await saveOutboundMessage({
                      to: waId,
                      type: trustType,
                      content: {
                        text: trustResult.message,
                        ...(trustMedia
                          ? {
                            caption: trustResult.message,
                            mediaUrl: trustMedia.r2Url,
                            mimeType: trustMedia.mimeType,
                            fileName: trustMedia.name,
                          }
                          : {}),
                      },
                      waMessageId: trustWaId,
                      sentBy: 'ai-trust-engine',
                    });
                    await recordTrustSignalSent(conversationId, trustResult.signal);
                    console.log(
                      `[trust-engine] sent "${trustResult.signal}" to ${conversationId}`
                      + (trustMedia ? ` with "${trustMedia.name}"` : ' (text)'),
                    );
                  } else {
                    // Retry, but not forever: a dead r2Url or an unsupported mime would
                    // otherwise re-attempt the same doomed send on every single message
                    // for the life of the conversation. Three strikes, then the signal is
                    // consumed and the failure is made loud — a client who never gets a
                    // sample is a small loss, an infinite retry loop is an outage.
                    const fails = ((convTrustData.trustMediaFailures as number | undefined) || 0) + 1;
                    const exhausted = fails >= 3;
                    await dbTrust.collection('whatsapp_conversations').doc(conversationId)
                      .set({ trustMediaFailures: fails }, { merge: true }).catch(() => {});
                    if (exhausted) {
                      await recordTrustSignalSent(conversationId, trustResult.signal);
                      console.error(
                        `[trust-engine] "${trustResult.signal}" for ${conversationId} failed to send ${fails}x`
                        + ` (media "${trustResult.media?.name}") — giving up on this signal. Check the media library item.`,
                      );
                    } else {
                      console.warn(
                        `[trust-engine] "${trustResult.signal}" for ${conversationId} had an artifact but the send failed`
                        + ` (attempt ${fails}/3) — nothing sent, signal NOT recorded`,
                      );
                    }
                  }
                }
              } catch (trustErr) {
                console.warn('[trust-engine] auto-send failed (non-fatal):', trustErr);
              }

              // INTERACTIVE LIST: if the inbound message matches a service/pricing/delivery
              // trigger, follow up with a tappable list (24h cooldown per template).
              try {
                const { detectTriggerForMessage, pickTemplateForTrigger, recordTemplateSent } = await import('@/lib/list-templates');
                const trigger = detectTriggerForMessage(messageText);
                if (trigger) {
                  const tpl = await pickTemplateForTrigger(trigger, conversationId);
                  if (tpl) {
                    const { sendInteractiveList } = await import('@/lib/whatsapp-api');
                    if (!(await canAiAutoReply({ conversationId, lineId: 'cveeez', conversation: aiGateConversation, nowMs: Date.now() })).allowed) return;
                    const listWaId = await sendInteractiveList(
                      waId,
                      tpl.header,
                      tpl.body,
                      tpl.footer,
                      tpl.buttonText,
                      tpl.sections,
                    );
                    await saveOutboundMessage({
                      to: waId,
                      type: 'interactive',
                      content: {
                        text: `${tpl.header}\n${tpl.body}`,
                        listTemplate: tpl.name,
                        sections: tpl.sections,
                      },
                      waMessageId: listWaId,
                      sentBy: aiSentBy,
                    });
                    await recordTemplateSent(conversationId, tpl.id);
                    console.log(`[list-template] sent "${tpl.name}" (trigger=${trigger}) to ${conversationId}`);
                  }
                }
              } catch (listErr) {
                console.warn('[list-template] auto-send failed (non-fatal):', listErr);
              }

              // Track consecutive AI replies — alert admin if no human on shift covered enough
              try {
                const { getShiftConfig, getCurrentShiftSlot, getOnShiftModerators } = await import('@/lib/shift-service');
                const shiftConfig = await getShiftConfig();
                const { day: shiftDay, shift: currentShift } = getCurrentShiftSlot(shiftConfig);
                const onShiftMods = currentShift ? await getOnShiftModerators(shiftDay, currentShift) : [];
                if (onShiftMods.length === 0) {
                  const { getFirestore: getFsAlert } = await import('firebase-admin/firestore');
                  const { Timestamp: TsAlert } = await import('firebase-admin/firestore');
                  const dbAlert = getFsAlert();
                  const alertRef = dbAlert.collection('shift_alerts').doc('ai_overload');
                  const alertSnap = await alertRef.get();
                  const data = alertSnap.exists ? alertSnap.data() || {} : {};
                  const lastAlertAt = (data.lastAlertAt as { toMillis?: () => number })?.toMillis?.() || 0;
                  const consecutiveCount = (data.consecutiveCount as number) || 0;
                  const newCount = consecutiveCount + 1;

                  // Only alert once per hour to avoid spam
                  const oneHourMs = 60 * 60 * 1000;
                  if (newCount >= shiftConfig.adminAlertThreshold && Date.now() - lastAlertAt > oneHourMs) {
                    const { sendPushToUsers } = await import('@/lib/push-fcm');
                    await sendPushToUsers({
                      userIds: [],
                      title: '🚨 مفيش خدمة عملاء على الشيفت',
                      body: `AI رد على ${newCount} محادثة متتالية — راجع جدول الشيفتات`,
                      event: 'whatsapp_escalation',
                      includeAdmins: true,
                    });
                    await alertRef.set({
                      consecutiveCount: 0,
                      lastAlertAt: TsAlert.now(),
                    }, { merge: true });
                  } else {
                    await alertRef.set({
                      consecutiveCount: newCount,
                      lastIncrementAt: TsAlert.now(),
                    }, { merge: true });
                  }
                } else {
                  // Reset counter when on-shift moderators exist
                  const { getFirestore: getFsReset } = await import('firebase-admin/firestore');
                  await getFsReset().collection('shift_alerts').doc('ai_overload').set({
                    consecutiveCount: 0,
                  }, { merge: true });
                }
              } catch (overloadErr) {
                console.error('AI overload check error (non-fatal):', overloadErr);
              }
            } else if (isHybridMode && convIsAiAssigned && replyResult.confidence < confidenceThreshold) {
              // Low confidence in hybrid mode — notify nearest moderator
              try {
                const { getFirestore: getFsNotif } = await import('firebase-admin/firestore');
                const { Timestamp: TsNotif } = await import('firebase-admin/firestore');
                const dbNotif = getFsNotif();
                // Find any online moderator to notify
                const usersNotif = await dbNotif.collection('users')
                  .where('isActive', '==', true)
                  .where('role', '==', 'moderator')
                  .get();
                const tenMinAgoN = TsNotif.fromMillis(Date.now() - 10 * 60 * 1000);
                const { canAccessBrand } = await import('@/lib/whatsapp/brand-access');
                const onlineNotif = usersNotif.docs.filter(d => {
                  const ls = d.data().lastSeenAt;
                  // official Meta line = cveeez brand — never ping someone scoped to other brands
                  return ls && ls.toMillis() > tenMinAgoN.toMillis() && !d.data().isTrainee && canAccessBrand(d.data(), 'cveeez');
                });
                if (onlineNotif.length > 0) {
                  const targetUid = onlineNotif[0].data().uid;
                  await dbNotif.collection('notifications').add({
                    userId: targetUid,
                    title: '⚠️ AI بثقة منخفضة',
                    message: `AI رد على ${profileName || waId} بثقة ${Math.round(replyResult.confidence * 100)}% — يرجى المراجعة`,
                    type: 'ai_low_confidence',
                    link: `/dashboard/whatsapp?conversation=${conversationId}`,
                    read: false,
                    createdAt: TsNotif.now(),
                  });
                  const { sendPushToUsers } = await import('@/lib/push-fcm');
                  await sendPushToUsers({
                    userIds: [targetUid],
                    title: '⚠️ AI بثقة منخفضة',
                    body: `راجع رد AI على ${profileName || waId}`,
                    conversationId,
                    event: 'whatsapp_low_confidence',
                    includeAdmins: true,
                  });
                }
              } catch { /* non-fatal */ }
            }

            try {
              const suggestedAction = replyResult.suggestedAction || 'none';
              if (suggestedAction === 'create_lead' || suggestedAction === 'create_task') {
                const extractResult = await extractClientInfo({ messages: messageText });
                const clientPhone = phoneForRecords;
                const clientName = extractResult.name || profileName || '';
                if (clientName && clientPhone) {
                  await createClientFromWhatsApp({
                    name: clientName,
                    phone: clientPhone,
                    email: extractResult.email || undefined,
                    country: extractResult.country || undefined,
                  });
                }

                // مجموعة `leads` اتشالت (أغسطس 2026). كان بيتعمل هنا مستند lead
                // لما الـAI يقول `create_lead` — وده كان **أحد سببين** بس لدخول
                // العميل مسار المتابعة (التاني زرار يدوي)، فالنتيجة إن 86% من
                // العملاء عمرهم ما دخلوه، و89% من اللي دخلوا `assignedModerator`
                // فيهم فاضي لأن المحادثة وقتها لسه مكانش ليها صاحب.
                //
                // دلوقتي كل محادثة في المسار بحكم وجودها، والمرحلة بتتشتق
                // (`pipeline-stage.ts`). العميل اتسجّل في `clients` فوق، وده
                // كان الجزء المفيد الوحيد من الفرع ده.
                console.log(`[ai] client captured for conversation ${conversationId} (intent: ${replyResult.intent})`);
              }

              // Handle escalation — AI suggested or rule-based detection
              if (suggestedAction === 'escalate' || suggestedAction === 'assign_moderator') {
                const escalationGate = shouldHonorAiEscalation(messageText, {
                  suggestedAction,
                  conversationStage: replyResult.conversationStage,
                  emotionalTone: replyResult.emotionalTone,
                  intent: replyResult.intent,
                });
                if (!escalationGate.ok) {
                  console.log(`[escalation-blocked] ignored AI suggestedAction=${suggestedAction} for ${conversationId}; client did not explicitly request support/commit/complain`);
                  return;
                }

                try {
                  const { createEscalation, sendEscalationReplyToClient } = await import('@/lib/escalation-service');

                  let aiSummary = '';
                  try {
                    const summaryResult = await summarizeConversation(conversationHistory || messageText);
                    aiSummary = summaryResult.summary || '';
                  } catch { aiSummary = `آخر رسالة: ${messageText.substring(0, 200)}`; }

                  await createEscalation({
                    conversationId,
                    brand: 'cveeez', // official Meta line = cveeez brand (per-brand escalation gate)
                    reason: escalationGate.reason === 'explicit_request'
                      ? 'explicit_request'
                      : escalationGate.reason === 'complaint'
                        ? 'negative_sentiment'
                        : 'complex_question',
                    reasonDetails: `الذكاء الاصطناعي اقترح التصعيد — النية: ${replyResult.intent}`,
                    aiSummary,
                    clientPhone: phoneForRecords,
                    clientName: profileName || undefined,
                  });

                  await sendEscalationReplyToClient(waId || '');
                  console.log(`Escalated conversation ${conversationId} — AI suggestedAction: ${suggestedAction}`);
                } catch (escError) {
                  console.error('Escalation error (non-fatal):', escError);
                }
              }
            } catch (followUpError) {
              console.error('Auto follow-up error (non-fatal):', followUpError);
            }
          }
        } catch (aiError) {
          console.error('AI processing error (non-fatal):', aiError);
        }
      }

      // AI Client Classification (runs after at least 3 messages)
      if (messageText && conversationId) {
        try {
          const { getFirestore: getFsCls } = await import('firebase-admin/firestore');
          const { Timestamp: TsCls } = await import('firebase-admin/firestore');
          const dbCls = getFsCls();
          const convCls = await dbCls.collection('whatsapp_conversations').doc(conversationId).get();
          const convClsData = convCls.data();
          const msgCount = convClsData?.messageCount || 0;
          const existingClassification = convClsData?.clientClassification;
          const classifiedAt = convClsData?.classifiedAt?.toMillis?.() || 0;
          const lastMsgAt = convClsData?.lastMessageAt?.toMillis?.() || Date.now();
          // Classify once at 3+ messages, then RE-classify only every 10th new message
          // (was every 5th) — and never re-run once a client is already flagged 'urgent'
          // (the top state already notified the moderator). This roughly halves the
          // recurring classifyClient (Gemini) calls, which fire on every active
          // conversation regardless of whether the AI replied.
          const messagesChangedSince = classifiedAt ? (lastMsgAt - classifiedAt > 0) : true;
          const alreadyTopFlagged = existingClassification === 'urgent';
          const shouldClassify =
            msgCount >= 3 &&
            !alreadyTopFlagged &&
            (!existingClassification || (msgCount % 10 === 0 && messagesChangedSince));
          if (shouldClassify) {
            // Fetch recent messages for context
            let classifyHistory = '';
            try {
              const clsMsgs = await dbCls.collection('whatsapp_messages')
                .where('conversationId', '==', conversationId)
                .orderBy('timestamp', 'desc')
                .limit(10)
                .get();
              classifyHistory = clsMsgs.docs.reverse().map(m => {
                const d = m.data();
                const dir = d.direction === 'inbound' ? 'العميل' : 'CVeeez';
                const text = d.content?.text || '[ملف/صورة]';
                return `${dir}: ${text}`;
              }).join('\n');
            } catch { /* ignore */ }

            if (classifyHistory) {
              const { classifyClient } = await import('@/ai/flows/classify-client');
              const clsResult = await classifyClient({
                conversationHistory: classifyHistory,
                clientName: convClsData?.clientName || profileName || undefined,
                messageCount: msgCount,
              });

              await dbCls.collection('whatsapp_conversations').doc(conversationId).update({
                clientClassification: clsResult.classification,
                classificationConfidence: clsResult.confidence,
                classificationReason: clsResult.reason,
                classifiedAt: TsCls.now(),
              });

              // Mirror the top «urgent» heat into the «عاجل/urgent» category tag so it
              // gets the red row tint + appears in the tag filter (additive, non-fatal).
              if (clsResult.classification === 'urgent') {
                try {
                  const { addConversationTags } = await import('@/lib/whatsapp/conversations');
                  await addConversationTags(conversationId, ['urgent']);
                } catch { /* non-fatal */ }
              }

              // Notify moderator if hot or urgent
              if (clsResult.classification === 'hot' || clsResult.classification === 'urgent') {
                const modId = convClsData?.assignedModerator;
                if (modId) {
                  try {
                    const clsTitle = clsResult.classification === 'hot' ? '🔥 عميل ساخن!' : '⚡ عميل عاجل!';
                    await dbCls.collection('notifications').add({
                      userId: modId,
                      title: clsTitle,
                      message: `${convClsData?.clientName || waId} — ${clsResult.reason}`,
                      type: 'client_classification',
                      link: `/dashboard/whatsapp?conversation=${conversationId}`,
                      read: false,
                      createdAt: TsCls.now(),
                    });
                    const { sendPushToUsers } = await import('@/lib/push-fcm');
                    await sendPushToUsers({
                      userIds: [modId],
                      title: clsTitle,
                      body: `${convClsData?.clientName || waId}`,
                      conversationId,
                      event: 'whatsapp_classification',
                      includeAdmins: true,
                    });
                  } catch { /* non-fatal */ }
                }
              }
              console.log(`Classified ${conversationId} as ${clsResult.classification} (${Math.round(clsResult.confidence * 100)}%)`);
            }
          }
        } catch (clsError) {
          console.error('Client classification error (non-fatal):', clsError);
        }
      }

      // Rule-based escalation detection (runs even if AI is disabled)
      if (messageText && conversationId) {
        try {
          const { detectEscalation, createEscalation, sendEscalationReplyToClient } = await import('@/lib/escalation-service');

          // Count AI messages in conversation to detect long conversations
          let aiMessageCount = 0;
          try {
            const { getFirestore: getFs3 } = await import('firebase-admin/firestore');
            const db3 = getFs3();
            const aiMsgCount = await db3.collection('whatsapp_messages')
              .where('conversationId', '==', conversationId)
              .where('sentBy', '==', 'ai-auto-reply')
              .count()
              .get();
            aiMessageCount = aiMsgCount.data().count;
          } catch { /* non-fatal */ }

          // Check if conversation is already escalated
          const { getFirestore: getFs4 } = await import('firebase-admin/firestore');
          const db4 = getFs4();
          const convCheck = await db4.collection('whatsapp_conversations').doc(conversationId).get();
          const convCheckData = convCheck.data();

          if (!convCheckData?.escalated) {
            // Funnel position decides WHICH "going nowhere" rule applies — a
            // running data-collection flow is legitimately 10-15 AI messages,
            // so the raw message-count rule must not fire for it.
            const convFunnelState = convCheckData?.funnelState as
              | { stepId?: string; completedAt?: unknown; repliesOnCurrentStep?: number }
              | undefined;

            const escalationResult = await detectEscalation({
              conversationId,
              messageText,
              clientPhone: phoneForRecords,
              aiMessageCount,
              funnel: convFunnelState?.stepId
                ? {
                    active: !convFunnelState.completedAt,
                    repliesOnCurrentStep: convFunnelState.repliesOnCurrentStep || 0,
                  }
                : undefined,
              revisionRequests: (convCheckData?.revisionRequests as number | undefined) || 0,
            });

            if (escalationResult) {
              await createEscalation({
                conversationId,
                brand: 'cveeez', // official Meta line = cveeez brand (per-brand escalation gate)
                reason: escalationResult.reason,
                reasonDetails: escalationResult.details,
                aiSummary: `آخر رسالة: ${messageText.substring(0, 200)}`,
                clientPhone: phoneForRecords,
                clientName: profileName || undefined,
              });

              await sendEscalationReplyToClient(waId || '');
              console.log(`Rule-based escalation for ${conversationId}: ${escalationResult.reason}`);
            }
          }
        } catch (ruleEscError) {
          console.error('Rule-based escalation error (non-fatal):', ruleEscError);
        }
      }

      // Shift-based escalation check — fires every webhook to escalate stuck conversations
      try {
        const { checkAndEscalateStuckConversations } = await import('@/lib/escalation-check');
        // PromptMaster's official line too: its own webhook is far quieter, so a customer
        // left waiting there would otherwise only be re-checked when ANOTHER PromptMaster
        // customer happened to write. One extra (usually empty) query per inbound here.
        const [result, salesResult] = await Promise.all([
          checkAndEscalateStuckConversations(),
          checkAndEscalateStuckConversations('sales_whatsapp_conversations'),
        ]);
        if (result.escalated + salesResult.escalated > 0) {
          console.log(`[escalation] notified ${result.escalated} stuck conversations (+${salesResult.escalated} promptmaster)`);
        }
      } catch (escCheckErr) {
        console.error('Escalation check error (non-fatal):', escCheckErr);
      }
    } catch (err) {
      console.error('after() AI/distribution error:', err);
    }
  });
}
