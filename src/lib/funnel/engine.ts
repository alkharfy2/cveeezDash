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
import { normalizeDigits, normalizeText, normalizeLoose } from './arabic';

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
  /**
   * A picture from the team's media library, sent by URL.
   *
   * Three of the most common things buyers ask are answered better by one image
   * than by any amount of text: "إيه الفرق بين ATS و Standard" (43% of buyers),
   * "ممكن أشوف نماذج" (59%), and "ينفع أحط صورتي؟". The team already has a
   * designed comparison sheet that answers all three at once, and sends it by
   * hand — this lets the flow send the same one.
   */
  | { kind: 'image'; url: string; caption?: string }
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

// Moved to ./arabic so the completeness gate uses the SAME normalisation. It
// used to match raw text, which meant the words the engine accepted as "I have
// none" were stored by the gate as real data.

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const YEAR_RE = /\b(19|20)\d{2}\b/;
const PHONE_RE = /^\+?\d[\d\s-]{7,}$/;

/**
 * "I don't have that" — an ANSWER, not a value to validate or store as content.
 *
 * ONE list, shared with the file_upload bail-out below. They used to be written
 * separately and drifted apart in both directions: "مش موجود" got a client past
 * the upload step but failed the email step, looping them on "الإيميل ده مش
 * مظبوط" until a human was paged — the same words meaning the same thing, two
 * questions apart, with opposite results.
 */
const NONE_ANSWER_RE =
  /(^|\s)(لا|لاء|مفيش|مافيش|مفيشي|معنديش|ماعنديش|معنديهاش|معندناش|مش معايا|مش عندي|مش موجود|مالوش|مالقيتهاش|ضاعت|none|no|n\/a|na|skip)(\s|$)/;

function isNoneAnswer(raw: string): boolean {
  // normalizeLoose, not normalizeText: the pattern needs whitespace or
  // end-of-string after the keyword, and normalizeText keeps punctuation. So
  // "مفيش." and "معنديش!" matched nothing and looped the client on "مستني
  // الملف 📎" — or on "الإيميل ده مش مظبوط" — until a human was paged.
  return NONE_ANSWER_RE.test(normalizeLoose(raw));
}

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

  // Match TEXT only against what the client can actually see. A tapped id is
  // honoured against the full set above (they tapped a row that was really
  // rendered), but nobody can type their way into an option that was never
  // displayed.
  const pool = displayOrder.length ? displayOrder : options;

  // BOTH sides stripped of punctuation and emoji. Only the titles used to be,
  // so a client who pasted a button's own label back — "سيرة ذاتية (CV)" — was
  // compared against "سيره ذاتيه cv" and matched nothing. The option titles
  // carry emoji, which made every paste fail.
  const loose = normalizeLoose(raw);
  const stripped = pool.map((o) => ({ o, t: normalizeLoose(o.title) }));

  const exact = stripped.find((x) => x.t === loose);
  if (exact) return exact.o;

  // NEGATED TEXT NEVER FUZZY-MATCHES — and this has to sit ABOVE containment,
  // not just above the overlap stage.
  //
  // A negation flips the meaning of every word after it, so any fuzzy strategy
  // reading those words reaches the opposite conclusion. "مش عايز حاجة تانية"
  // CONTAINS the title "حاجة تانية", so containment happily returned the very
  // option the client was refusing and sent them to a human.
  //
  // Exact-title stays above this, so an option literally titled "لا" still works.
  const NEGATION = /(^|\s)(مش|مب|مو|لا|لاء|معرفش|مفهمتش|مفهمت|مفيش|مافيش|عنديش|معنديش|ماعنديش|ما عنديش|ما عندي|مانيش|ولا)(\s|$)/;
  // …except when the negation IS the answer. "مفيش مشكلة" and "مش مشكلة" are
  // agreement, not refusal, and a blanket veto answered a client saying "no
  // problem, go ahead" with "معلش مفهمتش".
  const NEGATION_IS_ASSENT = /(^|\s)(مفيش مشكله|مش مشكله|ولا يهمك|مفيش مانع|مش فارقه)(\s|$)/;

  if (NEGATION.test(loose) && !NEGATION_IS_ASSENT.test(loose)) {
    // A NEGATIVE option is exactly what a negative answer wants. The shipped
    // flow's "do you have an old CV?" buttons are "أيوه، هبعتها" and "لأ، مفيش",
    // so a client writing "ما عنديش سيرة قديمة" — a perfectly clear no — was
    // refused by the guard and looped on "معلش مفهمتش". When precisely one
    // option on screen is itself a refusal, that is the answer.
    const negativeOptions = stripped.filter((x) => NEGATION.test(x.t));
    if (negativeOptions.length === 1) return negativeOptions[0].o;
    return null;
  }

  if (loose.length >= 3) {
    const contains = stripped.filter((x) => x.t.length >= 3 && (x.t.includes(loose) || loose.includes(x.t)));
    // Only accept an unambiguous hit — two candidates means we genuinely don't
    // know, and guessing would silently route the client down the wrong branch.
    if (contains.length === 1) return contains[0].o;
  }

  // Word overlap, last.
  //
  // Containment needs the WHOLE title inside the message, so the single most
  // natural reply to the opening menu — "عايز سيرة ذاتية", "عايز cv" — matched
  // nothing and was answered with "معلش مفهمتش". At the first message of the
  // funnel, on traffic paid for by a Facebook ad. Scoring shared words instead
  // handles the way people actually reply.
  //
  // Filler words carry no intent, and one of them is also an option title.
  //
  // "حاجة" is the most common filler in Egyptian Arabic AND a word in the
  // catch-all option "حاجة تانية", so a single shared filler was enough to win
  // outright: "في حاجة أرخص؟" — a price objection — scored 1-0 for that option
  // and sent a customer asking about money to a human handoff instead.
  const STOPWORDS = new Set([
    'حاجه', 'حاجات', 'عايز', 'عاوز', 'محتاج', 'ممكن', 'كده', 'ايه', 'انا', 'احنا',
    'ازاي', 'ليه', 'علشان', 'عشان', 'بالنسبه', 'يعني', 'بردو', 'برضو', 'شويه',
    // "تانية" is the ONLY scoring token left in the catch-all option "حاجة
    // تانية" once "حاجة" is stopworded — so "عايز نسخة تانية" (a returning
    // customer, i.e. a sale) won it outright and was dumped into the human
    // handoff. Typing the title exactly still matches, one stage earlier.
    'تانيه', 'تاني', 'تانى', 'اخرى', 'اخري',
    // "عندي سؤال عن السيرة" is a question, not an answer to a menu.
    'عندي', 'عندى', 'معايا',
  ]);
  const significant = (w: string) =>
    !STOPWORDS.has(w) && (/^[a-z0-9]{2,}$/.test(w) || w.length >= 3);
  const words = new Set(loose.split(' ').filter(significant));
  if (words.size) {
    const scored = stripped
      .map((x) => ({ o: x.o, score: x.t.split(' ').filter((w) => significant(w) && words.has(w)).length }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score);
    // A clear winner only: a tie means two options share the client's words and
    // picking either would be a guess.
    if (scored.length === 1 || (scored.length > 1 && scored[0].score > scored[1].score)) {
      return scored[0].o;
    }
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

  // A picture goes FIRST, so the client is looking at it while they read the
  // question it explains. Sent as its own message rather than as the list's
  // header, because WhatsApp interactive headers cap at 60 characters of text
  // and cannot carry an image at all.
  const lead: OutboundMessage[] = step.imageUrl
    ? [{ kind: 'image', url: step.imageUrl, caption: step.imageCaption }]
    : [];

  if (step.type === 'buttons' && opts.length) {
    return [...lead, {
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

    return [...lead, {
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
 * Begin a flow for an ADOPTED conversation: entry at a chosen step, vars pre-seeded.
 *
 * The merge's handoff primitive. The AI salesman closes the agreement (service, language,
 * negotiated price), then hands the conversation to this machine to collect what is still
 * missing — so the entry point is NOT the welcome menu (the sale already happened) but the
 * data-collection stretch. Every collection step carries `skipIfSet`, so whatever the sale
 * already established is walked past automatically and the client is only asked what the
 * machine genuinely does not know.
 */
export function adoptFlowAt(
  flow: FunnelFlow,
  entryStepId: string,
  vars: Record<string, string> = {},
): EngineResult {
  const r = advanceToInputStep(flow, entryStepId, vars);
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
        // A FILE is not confusion. Clients send their old CV the moment they
        // think of it, often before any question asks for one — and the runtime
        // reads it and says "قريت سيرتك وفيها 5 معلومات ✅" in the same turn. So
        // "معلش مفهمتش قصد حضرتك" landed directly underneath that, telling the
        // client in consecutive messages that we had read their CV and that we
        // had no idea what they meant.
        : input.hasMedia && !input.text?.trim()
          ? 'وصلني الملف ✅ اختار من القايمة تحت عشان أعرف أساعدك في إيه بالظبط.'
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
    // The TITLE, not the id. `saveAs` on a menu step feeds a CV field, and an
    // id is an internal routing slug — storing it put "opt_hr" in the client's
    // industry, straight through the generator's fact whitelist and onto the
    // page. Routing still uses `picked.next`, so nothing depends on the id
    // being what gets saved. (`set:` remains the way to store a coded value.)
    if (current.saveAs) vars[current.saveAs] = picked.title || picked.id;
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
      const said = normalizeLoose(input.text || '');
      // NO `\b` ANYWHERE HERE. JS word boundaries are ASCII-only, and Arabic
      // letters are not word characters — so the old `^(لا|لأ)\b` could never
      // match ANY Arabic string. "لا" is the most natural possible answer to
      // "عندك سيرة قديمة؟", and it looped the client on "مستني الملف 📎" until
      // the stall rule paged a human.
      //
      // Deferrals ("لسه", "هبعتها بعدين") advance too, deliberately: the old CV
      // is a shortcut, not a requirement, and parking the flow on a file the
      // client has already said is coming later would hold their order hostage.
      // If it does arrive, the runtime imports it at whatever step they are on.
      if (NONE_ANSWER_RE.test(said) || /(^|\s)(لسه|هبعتها بعدين|بعدين|هدور عليها)(\s|$)/.test(said)) {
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
        // The counter is NOT incremented. It measures "this client is stuck on
        // this question", and a stale tap is no evidence of that — they answered
        // the PREVIOUS question, twice. Old menus stay tappable forever in
        // WhatsApp, so counting these pushed clients toward a human handoff
        // without them ever having sent a wrong answer.
        nextState: { ...state, vars },
      };
    }

    const answer = (input.text || '').trim();
    if (!answer) {
      // An empty body after a VOICE note means transcription failed. The client
      // did answer — out loud — so "مستني رد حضرتك" reads as if we ignored them.
      // Say what actually happened and give them a way through.
      //
      // A FILE with no caption is the same problem: photographing an old CV or
      // a certificate is a normal way to answer, and replying "مستني رد حضرتك"
      // to someone who just sent one reads as though it was thrown away. (The
      // runtime does read the file — it imports before advancing — so this is
      // only about not appearing to ignore them.)
      const text = input.isAudio
        ? 'معلش، الرسالة الصوتية مش واضحة عندي 🙏 ممكن تكتبهالي؟'
        : input.hasMedia
          ? 'وصلني الملف ✅ بس محتاج الرد مكتوب هنا عشان أظبطه صح.'
          : 'مستني رد حضرتك 🙏';
      return {
        outbound: [{ kind: 'text', text }],
        actions: [],
        reprompted: true,
        nextState: {
          ...state,
          vars,
          // A FILE is cooperation, not a stall. This audience answers with
          // photos of certificates and old CVs constantly, and counting each one
          // walked a client who was actively helping toward an escalation.
          repliesOnCurrentStep: input.hasMedia
            ? state.repliesOnCurrentStep
            : state.repliesOnCurrentStep + 1,
        },
      };
    }

    // Cap what one answer can carry. A client pasting their whole life story
    // would otherwise send thousands of characters into the generator on every
    // subsequent call — more cost, worse output, and a Firestore document that
    // grows without bound. Generous enough that no honest answer is cut.
    const capped = answer.length > MAX_ANSWER_CHARS ? answer.slice(0, MAX_ANSWER_CHARS) : answer;
    // "I don't have one" is a valid answer to a validated question, and for the
    // email step it is a COMMON one — plenty of clients here have no email at
    // all. Running the format check on it produced "الإيميل ده مش مظبوط" no
    // matter what they wrote, forever, until the stall rule paged a human: the
    // flow demanding something the client cannot produce. The completeness gate
    // already accepts a phone instead, and their WhatsApp number is filled in
    // automatically, so nothing downstream needs this field.
    const invalid = isNoneAnswer(capped) ? null : validateAnswer(current, capped);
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
    // A FINAL step has no `next` by design — that is what final means. A client
    // writing again after the flow has ended is not a broken graph, and calling
    // it one produced a live escalation reading "الفلو انتهى عند خطوة من غير
    // تكملة" every time a finished client said "ها اي الاخبار في جديد ؟".
    // Close cleanly and let the normal pipeline answer them.
    if (current.isFinal) {
      return {
        outbound: [],
        actions: [],
        completed: true,
        nextState: { ...state, vars, completed: true, repliesOnCurrentStep: 0 },
      };
    }
    // A genuine dead end: a non-final step with nowhere to go. The validator
    // rejects this shape, so it means a flow was hand-edited into an invalid
    // state — and the old behaviour was to close with an EMPTY outbound, i.e.
    // the client taps the last option and gets absolute silence with nobody
    // notified. Hand over: a client mid-purchase must never be dropped without
    // a word.
    return {
      outbound: [],
      actions: [],
      handoff: { reason: 'الفلو انتهى عند خطوة من غير تكملة — محتاج مراجعة' },
      nextState: { ...state, vars, completed: false, repliesOnCurrentStep: 0 },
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
