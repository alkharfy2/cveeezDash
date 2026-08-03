/**
 * The funnel execution engine.
 *
 * Deliberately PURE: it takes a flow, the client's current position and their
 * latest message, and returns the outbound messages plus the next state. No
 * Firestore, no WhatsApp, no clock. Every branching rule in the sales
 * conversation is therefore testable without touching a live thread — which
 * matters because the alternative is discovering a routing bug by reading a
 * customer's chat after the fact.
 *
 * The caller (the webhook AI handler) owns all I/O: it loads the flow, persists
 * `nextState`, and sends `outbound`.
 */

import type { FunnelFlow, FunnelStep, FunnelOption, FunnelAction } from './schema';

/** Serialisable funnel position. Mirrors ConversationFunnelState minus Timestamps. */
export interface EngineState {
  flowId: string;
  flowVersion: number;
  stepId: string;
  vars: Record<string, string>;
  repliesOnCurrentStep: number;
  stepHistory: string[];
  completed?: boolean;
}

export type OutboundMessage =
  | { kind: 'text'; text: string }
  | {
      kind: 'buttons';
      text: string;
      header?: string;
      footer?: string;
      buttons: Array<{ id: string; title: string }>;
    }
  | {
      kind: 'list';
      header: string;
      body: string;
      footer: string;
      buttonText: string;
      sections: Array<{ title: string; rows: Array<{ id: string; title: string; description?: string }> }>;
    };

export interface EngineResult {
  outbound: OutboundMessage[];
  nextState: EngineState;
  /** Server-side actions the caller must run, in order. */
  actions: FunnelAction[];
  /** Set when the flow routed to a handoff step — caller escalates. */
  handoff?: { reason: string };
  /** True when the client's reply did not match any option and we re-prompted. */
  reprompted?: boolean;
  completed?: boolean;
}

/** What the client just sent. `optionId` is set for button/list replies. */
export interface ClientInput {
  text?: string;
  optionId?: string;
  /** Set when the inbound message carried a document/image. */
  hasMedia?: boolean;
  mediaUrl?: string;
  /** True when the inbound message was a voice note (transcription may have failed). */
  isAudio?: boolean;
}

/** Hard stop so a malformed flow can never spin forever. */
const MAX_CHAIN = 25;
/** Longest single free-text answer we store. Generous — no honest answer is cut. */
const MAX_ANSWER_CHARS = 2000;
/** WhatsApp renders at most this many reply buttons. */
const WA_BUTTONS_MAX = 3;

function stepById(flow: FunnelFlow, id: string): FunnelStep | undefined {
  return flow.steps.find((s) => s.id === id);
}

/** A var counts as answered unless it is empty or a placeholder. */
function isAnswered(v: string | undefined): boolean {
  const t = v?.trim();
  return !!t && t !== 'pending';
}

/** Arabic-Indic → ASCII digits, so "٢" and "2" both work as a menu shortcut. */
function normalizeDigits(s: string): string {
  return s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
          .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

function normalizeText(s: string): string {
  return normalizeDigits(s)
    .trim()
    .toLowerCase()
    // Strip Arabic diacritics and tatweel — clients type both forms freely.
    .replace(/[ً-ْـ]/g, '')
    // Unify alef/ya/ta-marbuta variants: "أحمد"/"احمد", "علي"/"على".
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ');
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const YEAR_RE = /\b(19|20)\d{2}\b/;
const PHONE_RE = /^\+?\d[\d\s-]{7,}$/;

function validateAnswer(step: FunnelStep, raw: string): string | null {
  const v = step.validate;
  if (!v || v === 'none') return null;
  const text = normalizeDigits(raw).trim();
  if (v === 'email' && !EMAIL_RE.test(text)) return 'الإيميل ده مش مظبوط — ابعته تاني بالشكل ده: name@example.com';
  if (v === 'year' && !YEAR_RE.test(text)) return 'محتاج سنة بأربع أرقام (مثال: 2019)';
  if (v === 'phone' && !PHONE_RE.test(text)) return 'الرقم ده مش مظبوط — ابعت رقم صحيح';
  return null;
}

/**
 * Resolve which option a free-text reply meant.
 *
 * Clients ignore the buttons constantly — they type "1", or the option's words,
 * or something close to them. Falling straight to "I didn't understand" on a
 * perfectly clear "عايز cv" is the fastest way to lose a lead, so we try, in
 * order: exact id → 1-based index → exact title → title containment.
 *
 * Containment is checked BOTH ways and only for tokens long enough to be
 * meaningful: a 2-character option title would otherwise match almost anything.
 */
export function matchOption(
  options: FunnelOption[],
  input: ClientInput,
  /**
   * The options in the order the CLIENT sees them. When a step defines
   * sections, the rendered order is section order, which the validator allows
   * to differ from array order — so indexing "2" into the raw array routed the
   * client to a row they did not choose. The re-prompt literally invites them
   * to "ابعت رقم الاختيار", so this has to line up with what is on their screen.
   */
  displayOrder: FunnelOption[] = options,
): FunnelOption | null {
  if (input.optionId) {
    const byId = options.find((o) => o.id === input.optionId);
    if (byId) return byId;
  }
  const raw = (input.text || '').trim();
  if (!raw) return null;

  const norm = normalizeText(raw);
  if (!norm) return null;

  const byId = options.find((o) => o.id.toLowerCase() === norm);
  if (byId) return byId;

  // "2" / "٢" → the second row AS DISPLAYED.
  if (/^\d{1,2}$/.test(norm)) {
    const idx = Number(norm) - 1;
    if (idx >= 0 && idx < displayOrder.length) return displayOrder[idx];
  }

  const stripped = options.map((o) => ({ o, t: normalizeText(o.title.replace(/[^\p{L}\p{N}\s]/gu, '')) }));

  const exact = stripped.find((x) => x.t === norm);
  if (exact) return exact.o;

  if (norm.length >= 3) {
    const contains = stripped.filter((x) => x.t.length >= 3 && (x.t.includes(norm) || norm.includes(x.t)));
    // Only accept an unambiguous hit — two candidates means we genuinely don't
    // know, and guessing would silently route the client down the wrong branch.
    if (contains.length === 1) return contains[0].o;
  }

  return null;
}

/**
 * The options in the order the client sees them, and only the ones they see.
 *
 * Buttons past the third are never rendered (WhatsApp's limit) and a sectioned
 * list is displayed in section order, not array order — so this is the list any
 * "type the number" shortcut must index into.
 */
export function visibleOptions(step: FunnelStep): FunnelOption[] {
  const opts = step.options || [];
  if (step.type === 'buttons') return opts.slice(0, WA_BUTTONS_MAX);
  if (step.type === 'list' && step.sections?.length) {
    return step.sections
      .flatMap((s) => s.optionIds)
      .map((id) => opts.find((o) => o.id === id))
      .filter((o): o is FunnelOption => !!o);
  }
  return opts;
}

/**
 * Turn a step into the message(s) that ask it.
 *
 * Exported so the runtime can RE-ASK a question after handling an interrupt
 * (a price question, say) without duplicating the list/button rendering — a
 * second implementation would drift and start showing a different menu than
 * the engine does.
 */
export function renderStep(step: FunnelStep): OutboundMessage[] {
  const opts = step.options || [];

  if (step.type === 'buttons' && opts.length) {
    return [{
      kind: 'buttons',
      text: step.prompt,
      header: step.header,
      footer: step.footer,
      buttons: opts.slice(0, WA_BUTTONS_MAX).map((o) => ({ id: o.id, title: o.title })),
    }];
  }

  if (step.type === 'list' && opts.length) {
    const sections = step.sections?.length
      ? step.sections.map((s) => ({
          title: s.title,
          rows: s.optionIds
            .map((id) => opts.find((o) => o.id === id))
            .filter((o): o is FunnelOption => !!o)
            .map((o) => ({ id: o.id, title: o.title, description: o.description })),
        }))
      : [{
          title: step.header?.slice(0, 24) || 'الاختيارات',
          rows: opts.map((o) => ({ id: o.id, title: o.title, description: o.description })),
        }];

    return [{
      kind: 'list',
      header: step.header || '',
      body: step.prompt,
      footer: step.footer || '',
      buttonText: step.listButtonText || 'اختار',
      sections,
    }];
  }

  return [{ kind: 'text', text: step.prompt }];
}

/**
 * Walk forward from `fromStepId`, emitting prompts, until we reach a step that
 * needs client input (or a terminal step).
 *
 * Steps that don't wait for an answer — messages, actions, and steps whose
 * `skipIfSet` var is already filled — are chained in one pass so a returning
 * client isn't asked for their name again just because the flow restarted.
 */
function advanceToInputStep(
  flow: FunnelFlow,
  fromStepId: string,
  vars: Record<string, string>,
): {
  stepId: string;
  outbound: OutboundMessage[];
  actions: FunnelAction[];
  handoff?: { reason: string };
  completed?: boolean;
  visited: string[];
} {
  const outbound: OutboundMessage[] = [];
  const actions: FunnelAction[] = [];
  const visited: string[] = [];
  let currentId = fromStepId;

  for (let i = 0; i < MAX_CHAIN; i++) {
    const step = stepById(flow, currentId);
    if (!step) {
      // Flow was edited while a client sat mid-conversation and their step is
      // gone. Ending cleanly beats replaying a stale prompt.
      return { stepId: currentId, outbound, actions, completed: true, visited };
    }

    // Already answered on a previous run — don't re-ask.
    //
    // 'pending' is excluded: an upload step stores it when the media URL has
    // not resolved yet, and it is truthy, so a resumed conversation treated an
    // unresolved upload as done and handed the generator the literal string.
    if (step.skipIfSet && isAnswered(vars[step.skipIfSet])) {
      visited.push(step.id);
      if (!step.next) return { stepId: step.id, outbound, actions, completed: true, visited };
      currentId = step.next;
      continue;
    }

    visited.push(step.id);

    if (step.type === 'handoff') {
      outbound.push({ kind: 'text', text: step.prompt });
      return {
        stepId: step.id,
        outbound,
        actions,
        handoff: { reason: step.handoffReason || 'تحويل من الفلو' },
        visited,
      };
    }

    if (step.type === 'action') {
      if (step.prompt.trim()) outbound.push({ kind: 'text', text: step.prompt });
      if (step.action && step.action !== 'none') actions.push(step.action);
      if (step.isFinal || !step.next) {
        return { stepId: step.id, outbound, actions, completed: true, visited };
      }
      currentId = step.next;
      continue;
    }

    if (step.type === 'message') {
      outbound.push({ kind: 'text', text: step.prompt });
      if (step.isFinal || !step.next) {
        return { stepId: step.id, outbound, actions, completed: true, visited };
      }
      currentId = step.next;
      continue;
    }

    // list / buttons / free_text / file_upload — ask and wait.
    outbound.push(...renderStep(step));
    return { stepId: step.id, outbound, actions, visited };
  }

  // Ran past the chain limit. validateFlow() catches non-terminating flows at
  // save time, so reaching here means a flow was written by an older code path
  // — stop rather than hammer the client.
  return { stepId: currentId, outbound, actions, completed: true, visited };
}

/** Begin a flow for a client with no prior state. */
export function startFlow(flow: FunnelFlow, vars: Record<string, string> = {}): EngineResult {
  const r = advanceToInputStep(flow, flow.entryStepId, vars);
  return {
    outbound: r.outbound,
    actions: r.actions,
    handoff: r.handoff,
    completed: r.completed,
    nextState: {
      flowId: flow.id,
      flowVersion: flow.version,
      stepId: r.stepId,
      vars,
      repliesOnCurrentStep: 1,
      stepHistory: r.visited,
      completed: r.completed,
    },
  };
}

/**
 * Feed a client reply into a running flow.
 *
 * `repliesOnCurrentStep` is the value the escalation rule reads: it increments
 * only while the client stays stuck on one step and resets the moment they
 * advance. That is what lets a legitimate 12-message data-collection flow avoid
 * escalating while a client dodging the same question four times does escalate.
 */
export function advanceFlow(flow: FunnelFlow, state: EngineState, input: ClientInput): EngineResult {
  const current = stepById(flow, state.stepId);

  // The step vanished (flow edited mid-conversation) — restart cleanly, keeping
  // everything already collected so the client doesn't re-answer.
  if (!current) {
    return startFlow(flow, state.vars);
  }

  const vars = { ...state.vars };
  let nextStepId: string | undefined;

  if (current.type === 'list' || current.type === 'buttons') {
    // Match against what the client can actually SEE: buttons are capped at 3
    // by WhatsApp, and a sectioned list renders in section order. Without this,
    // typing "4" at a legacy 5-button step selected an invisible option.
    const visible = visibleOptions(current);
    let picked = matchOption(current.options || [], input, visible);

    // A client asked "عندك سيرة قديمة؟" very often just SENDS the file instead
    // of tapping "أيوه". Answering that with "اختار من القايمة" is obtuse — they
    // answered more definitively than the button would have. When a file
    // arrives at a menu and one of its options leads to a file_upload step,
    // that option is what they meant.
    if (!picked && input.hasMedia && !input.isAudio) {
      picked = (current.options || []).find((o) => {
        const target = o.next ? stepById(flow, o.next) : undefined;
        return target?.type === 'file_upload';
      }) || null;
    }

    if (!picked) {
      // Re-prompt rather than guess. The stall counter grows, and after
      // FUNNEL_STALL_REPLIES the escalation rule hands over to a human.
      // Clients answer menus by voice constantly. "معلش مفهمتش" gives them no
      // clue that the problem was the audio, so they send another voice note
      // and burn another step toward escalation.
      const confused = input.isAudio && !input.text?.trim()
        ? 'معلش، الرسالة الصوتية مش واضحة عندي 🙏 اختار من القايمة تحت أو ابعت رقم الاختيار.'
        : 'معلش مفهمتش قصد حضرتك 🙏 اختار من القايمة تحت أو ابعت رقم الاختيار.';
      return {
        outbound: [
          { kind: 'text', text: confused },
          ...renderStep(current),
        ],
        actions: [],
        reprompted: true,
        nextState: { ...state, vars, repliesOnCurrentStep: state.repliesOnCurrentStep + 1 },
      };
    }
    if (picked.set) Object.assign(vars, picked.set);
    if (current.saveAs) vars[current.saveAs] = picked.id;
    nextStepId = picked.next || current.next;

    // The client already sent the file, so consume the upload step here rather
    // than parking on it and asking for the file they just sent.
    if (input.hasMedia && !input.isAudio) {
      const target = nextStepId ? stepById(flow, nextStepId) : undefined;
      if (target?.type === 'file_upload') {
        if (target.saveAs) vars[target.saveAs] = input.mediaUrl || 'pending';
        nextStepId = target.next;
      }
    }
  } else if (current.type === 'file_upload') {
    // `hasMedia` alone is enough to advance. The URL is NOT required: the
    // dashboard's media handler downloads and uploads the file on a separate
    // async path, so at webhook time the URL is usually still unresolved.
    // Requiring it meant a client who sent their CV was answered with "مستني
    // الملف 📎" — breaking the single most valuable shortcut in the flow.
    if (input.hasMedia && !input.isAudio) {
      // Store whatever identifier exists now; the media handler fills the real
      // URL in against the same message id afterwards.
      if (current.saveAs) vars[current.saveAs] = input.mediaUrl || 'pending';
      nextStepId = current.next;
    } else {
      // Let a client bail out of the upload instead of trapping them: "مفيش"
      // is a real answer and the flow has a path for it.
      const said = normalizeText(input.text || '');
      if (/(^|\s)(مفيش|مافيش|معنديش|ماعنديش|مش موجود|لسه|skip|no)(\s|$)|^(لا|لأ)\b/.test(said)) {
        nextStepId = current.next;
      } else {
        return {
          outbound: [{ kind: 'text', text: 'مستني الملف 📎 (PDF أو Word أو صورة واضحة) — أو اكتب "مفيش" ونكمل من غيره.' }],
          actions: [],
          reprompted: true,
          nextState: { ...state, vars, repliesOnCurrentStep: state.repliesOnCurrentStep + 1 },
        };
      }
    }
  } else if (current.type === 'free_text') {
    // A tapped option arriving at a TEXT question is a stale tap — the client
    // double-tapped, or the network retried, and the first tap already moved
    // the flow on. WhatsApp sends the row TITLE as the message body, so
    // accepting it would store "سيرة ذاتية (CV) — ATS تعدّي فلاتر الشركات" as
    // the client's industry and print it on their CV. Re-ask instead.
    if (input.optionId) {
      return {
        outbound: [...renderStep(current)],
        actions: [],
        reprompted: true,
        nextState: { ...state, vars, repliesOnCurrentStep: state.repliesOnCurrentStep + 1 },
      };
    }

    const answer = (input.text || '').trim();
    if (!answer) {
      // An empty body after a VOICE note means transcription failed. The client
      // did answer — out loud — so "مستني رد حضرتك" reads as if we ignored them.
      // Say what actually happened and give them a way through.
      const text = input.isAudio
        ? 'معلش، الرسالة الصوتية مش واضحة عندي 🙏 ممكن تكتبهالي؟'
        : 'مستني رد حضرتك 🙏';
      return {
        outbound: [{ kind: 'text', text }],
        actions: [],
        reprompted: true,
        nextState: { ...state, vars, repliesOnCurrentStep: state.repliesOnCurrentStep + 1 },
      };
    }

    // Cap what one answer can carry. A client pasting their whole life story
    // would otherwise send thousands of characters into the generator on every
    // subsequent call — more cost, worse output, and a Firestore document that
    // grows without bound. Generous enough that no honest answer is cut.
    const capped = answer.length > MAX_ANSWER_CHARS ? answer.slice(0, MAX_ANSWER_CHARS) : answer;
    const invalid = validateAnswer(current, capped);
    if (invalid) {
      return {
        outbound: [{ kind: 'text', text: invalid }],
        actions: [],
        reprompted: true,
        nextState: { ...state, vars, repliesOnCurrentStep: state.repliesOnCurrentStep + 1 },
      };
    }
    if (current.saveAs) vars[current.saveAs] = capped;
    nextStepId = current.next;
  } else if (current.type === 'handoff') {
    // Parked on a handoff. The client was just told a human is coming, so the
    // funnel must NOT move on — the defensive `next` fall-through below set
    // nextStepId to undefined (the validator forbids handoff.next) and returned
    // `completed: true` with no handoff flag, silently closing the funnel
    // underneath the moderator who had just been paged.
    return {
      outbound: [],
      actions: [],
      handoff: { reason: current.handoffReason || 'تحويل من الفلو' },
      nextState: { ...state, vars, repliesOnCurrentStep: state.repliesOnCurrentStep + 1 },
    };
  } else {
    // message / action steps don't consume input; the previous pass should have
    // chained past them. Move on defensively.
    nextStepId = current.next;
  }

  if (!nextStepId) {
    return {
      outbound: [],
      actions: [],
      completed: true,
      nextState: { ...state, vars, completed: true, repliesOnCurrentStep: 0 },
    };
  }

  const r = advanceToInputStep(flow, nextStepId, vars);
  return {
    outbound: r.outbound,
    actions: r.actions,
    handoff: r.handoff,
    completed: r.completed,
    nextState: {
      flowId: flow.id,
      flowVersion: flow.version,
      stepId: r.stepId,
      vars,
      // Reset: the client advanced, so they are not stalled.
      repliesOnCurrentStep: 1,
      stepHistory: [...state.stepHistory, ...r.visited].slice(-50),
      completed: r.completed,
    },
  };
}
