/**
 * Run a structured (schema-validated) AI call that survives an exhausted Gemini.
 *
 * WHY THIS EXISTS, measured Aug-2026: the Gemini free tier allows FIVE calls
 * per day PER MODEL — not the 20 this note used to claim. Measured by running
 * one flow twice a minute apart: a full summary in 11 s, then 429
 * RESOURCE_EXHAUSTED on every key in the pool. A CV costs ~3 calls, so the free
 * tier funds roughly a dozen CVs a day for the whole business, and rotating
 * KEYS does nothing because the quota belongs to the PROJECT.
 *
 * Fixing that properly is a billing decision, not a code change. What code CAN
 * do is stop treating Gemini as the only option, so this walks Groq, then Zen,
 * then NVIDIA — whichever is configured — before giving up.
 *
 * The pattern is the site's gateway, reduced to what this app needs: try the
 * strong provider first; on failure, render the same instruction as plain text
 * and replay it against an OpenAI-compatible model in JSON mode; validate the
 * result against the SAME zod schema either way, and give the model exactly one
 * retry with the validator's own complaints fed back to it.
 *
 * FAIL CLOSED. If nothing validates, this returns null and the caller degrades
 * to "do it by hand". A half-parsed CV is worse than an honest failure.
 */

import type { z } from 'genkit';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { generateGroqReply, generateZenReply, generateNvidiaReply } from '@/lib/ai-fallback';

export interface StructuredFallbackOpts<T> {
  /** For logs. */
  label: string;
  /** The primary attempt — the Gemini rotation. May throw. */
  primary: () => Promise<T>;
  /** System instruction for the text replay. Must mention JSON. */
  system: string;
  /** The full user payload for the text replay. */
  user: string;
  /**
   * The contract both paths must satisfy.
   *
   * Typed on the OUTPUT only. Schemas here use `.default()` heavily, which makes
   * a field's input type `T | undefined` while its output is `T` — so the
   * one-argument `ZodType<T>` (which pins input and output together) rejects
   * every real schema in this codebase.
   */
  schema: z.ZodType<T, z.ZodTypeDef, unknown>;
  /**
   * A REDUCED schema for the fallback path, plus a mapper up to the real one.
   *
   * Measured, not theoretical: asked for the full 19-field extraction shape,
   * llama-3.3-70b came back correct except for two fields nothing downstream
   * even reads — `courses[0]` as a string instead of an object, and a null
   * where an enum was required. A whole CV was thrown away over decoration.
   *
   * A fallback is a DEGRADED path by definition, so it should ask for less:
   * only the fields the pipeline actually consumes, with the rest filled in
   * here. Fewer required fields, fewer ways for a weaker model to trip.
   */
  fallbackSchema?: z.ZodType<unknown, z.ZodTypeDef, unknown>;
  adapt?: (lenient: unknown) => T;
  maxTokens?: number;
  /** Override the ceiling on the primary rotation. See the arithmetic below. */
  primaryBudgetMs?: number;
}

/** Models wrap JSON in ```json fences often enough to handle it here. */
function stripFences(s: string): string {
  const t = s.trim();
  const fenced = t.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  return (fenced ? fenced[1] : t).trim();
}

/**
 * Pull the first balanced JSON object out of a reply.
 *
 * Cheaper and more forgiving than demanding a clean response: models prepend
 * "Here is the JSON:" often, and losing an otherwise perfect extraction to a
 * preamble would be an expensive kind of strict.
 */
function extractJson(s: string): unknown | null {
  const text = stripFences(s);
  try {
    return JSON.parse(text);
  } catch {
    /* fall through to brace scanning */
  }
  const start = text.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/**
 * Per-attempt ceiling for the fallback gateway.
 *
 * Sized so TWO sequential structured operations plus their retries fit inside a
 * route's window, with headroom. See THE ARITHMETIC below for the sum this
 * number has to satisfy.
 */
const FALLBACK_TIMEOUT_MS = Number(process.env.CV_FALLBACK_TIMEOUT_MS) || 25_000;

/**
 * Ceiling on the PRIMARY attempt, i.e. the Gemini key/model rotation.
 *
 * The rotation walks every model x every key with no clock of its own. On a
 * healthy key that is invisible — measured at 29 s to structure a real CV and
 * 42 s to write one. In production, where several keys fail slowly,
 * /api/cv/write burned its ENTIRE 300 s function and returned 504 with nothing
 * actually broken: the ladder simply had permission to run forever.
 *
 * Sized from those measurements: ample for a slow-but-working key, while
 * letting BOTH stages plus their fallbacks finish inside the route. The exact
 * sum is spelled out under THE ARITHMETIC below.
 *
 * This lives here, not in the gateway adapter, because this is the one function
 * all three callers share — cv-structure-from-text and cv-write-content call it
 * directly and never touch the gateway. Bounding it there fixed nothing, which
 * is why the 504 survived that attempt.
 */
const PRIMARY_BUDGET_MS = Number(process.env.CV_PRIMARY_BUDGET_MS) || 60_000;

/**
 * THE ARITHMETIC, written down so it stops drifting.
 *
 * /api/cv/write is the tightest caller: maxDuration 300 s, and it runs TWO of
 * these end to end (structure, then write). Worst case per operation is the
 * primary budget plus every fallback attempt:
 *
 *     primary 60 + (fallback 25 x 2 attempts) = 110 s   <- 25 is now REAL
 *     two operations                          = 220 s
 *     headroom for Firestore, verification, network = 80 s
 *
 * The fallback figure only became true once the provider call was wrapped in a
 * wall-clock deadline: generateZenReply applies its timeoutMs PER MODEL and
 * walks up to eight of them, so "25 s" was really up to 200 s. Three rounds of
 * retuning these numbers all still ended in a 504 at exactly 300 s, because the
 * arithmetic was out by a factor of eight, not because the ceiling was missing.
 *
 * If either constant changes, redo this sum.
 */

/**
 * Per-MODEL timeout handed to the provider clients.
 *
 * `generateZenReply` walks up to EIGHT models internally and applies its
 * `timeoutMs` to each one, so that argument is a per-model figure, not a budget
 * for the call. Passing 25 s there bought up to 200 s — the reason three
 * rounds of "fix the budget" all still ended in a 504 at exactly 300 s.
 *
 * 18 s, not 10. Measured against the live Zen account: of the eight models it
 * exposes, exactly ONE answers — ling-3.0-flash-fin-free, in ~2 s for a trivial
 * prompt but longer than 10 s for a real CV payload at maxTokens 5000-8000. At
 * 10 s that single working model was aborted MID-GENERATION on every real call,
 * and the walk then spent the rest of the budget on two models that hang until
 * they are cut off. The whole fallback reported "no fallback provider
 * available" while having a working provider it kept hanging up on.
 *
 * Still bounded by FALLBACK_TIMEOUT_MS above, so a slow chain cannot run away.
 */
const PER_MODEL_TIMEOUT_MS = Number(process.env.CV_FALLBACK_PER_MODEL_MS) || 18_000;

/**
 * TELL THE FALLBACK MODEL WHAT SHAPE TO RETURN.
 *
 * The primary path gets the schema for free — Genkit sends it as the model's
 * structured-output contract. The text replay got NOTHING: `system` said
 * "matching the requested schema" and `user` carried the input, so the model
 * had to guess the wrapper. Measured on a real suggest-skills call with Gemini
 * fully exhausted, the fallback came back with a perfectly good list of skills
 * and failed validation on one line — `- suggestions: Required` — because
 * nothing had ever said the array lives under `suggestions`. The retry then
 * spent a second paid call to be told the same thing.
 *
 * Rendering the zod schema as JSON Schema costs a few hundred tokens and closes
 * that gap. Capped, because a fallback prompt is not the place to spend the
 * context window: an over-long schema is truncated and the model still has the
 * top-level keys, which is the part it was missing.
 */
function describeSchema(schema: z.ZodType<unknown, z.ZodTypeDef, unknown>): string {
  try {
    const json = JSON.stringify(zodToJsonSchema(schema as never, { $refStrategy: 'none' }));
    return json.length > 6_000 ? `${json.slice(0, 6_000)}…(truncated)` : json;
  } catch {
    // Never let schema introspection be the reason a fallback cannot run.
    return '';
  }
}

/** Resolve to null if `p` has not settled in `ms` — a real wall-clock ceiling. */
async function withDeadline<T>(p: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([
      p,
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); }),
    ]);
  } finally {
    clearTimeout(timer!);
  }
}

export async function runStructuredWithFallback<T>(opts: StructuredFallbackOpts<T>): Promise<T | null> {
  // ── 1. The strong path ────────────────────────────────────────────────────
  try {
    const budget = opts.primaryBudgetMs ?? PRIMARY_BUDGET_MS;
    let timer: ReturnType<typeof setTimeout>;
    // Losing this race does not cancel the rotation — Genkit exposes no abort
    // here — but it frees the caller to fall back, which is the whole point.
    return await Promise.race([
      opts.primary(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${opts.label}: primary exceeded ${budget}ms`)),
          budget,
        );
      }),
    ]).finally(() => clearTimeout(timer));
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // Only the message, never the stack: Gemini errors embed the key/attempt
    // inventory and this gets logged in production.
    console.warn(`[${opts.label}] primary failed, falling back — ${msg.slice(0, 160)}`);
  }

  // ── 2. Text replay against whichever fallback gateway is configured ──────
  // The validator the reply will actually be measured against — the reduced
  // one when the caller supplied it, so we never describe a stricter shape than
  // we intend to enforce.
  const schemaJson = describeSchema(opts.fallbackSchema ?? opts.schema);
  const system = schemaJson
    ? `${opts.system}\n\nReturn a JSON object matching EXACTLY this JSON Schema — every required key, and no wrapper around it:\n${schemaJson}`
    : opts.system;

  let lastIssues = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    const user = attempt === 0
      ? opts.user
      : `${opts.user}\n\n⚠️ Your previous reply did not match the required schema. Fix EXACTLY these problems and return the corrected JSON only:\n${lastIssues}`;

    /**
     * Groq, then Zen — whichever is actually configured.
     *
     * This path was Groq-only, and `generateGroqReply` returned null on the
     * first line every time — the Groq key was unusable, and the diagnosis of
     * WHY it was unusable moved twice (unset, then set with stray whitespace;
     * see the .trim() at its own call site). Do not read this paragraph as a
     * current statement about which keys exist: production carries GROQ,
     * OPENCODE_ZEN and NVIDIA keys today, and a local run without them will
     * report "no fallback provider available" for that reason alone. The
     * "fallback" could not run at all: /api/cv/write answered 503 with
     * «غالباً رصيد Gemini خلص» while /api/whatsapp/ai-health reported gemini
     * healthy AND zen healthy. Nothing was out of credit; the one provider
     * wired in here simply did not exist.
     *
     * Zen is the project's other gateway and it fronts a large catalogue
     * (Claude, GPT, Gemini) — strictly more capable than the single Groq model
     * this was built around. It has no JSON mode, which costs nothing here:
     * the brace-matching extractor below was already written because models
     * prepend prose to their JSON.
     */
    const reply = await withDeadline(
      (async () =>
        (await generateGroqReply({
          system,
          user,
          json: true,
          // CV payloads are large; the default 800 truncates them into invalid JSON.
          maxTokens: opts.maxTokens ?? 8000,
          temperature: 0.3,
          timeoutMs: PER_MODEL_TIMEOUT_MS,
        })) ||
        (await generateZenReply({
          system: `${system}\n\nReturn ONLY valid JSON. No markdown fence, no commentary.`,
          user,
          maxTokens: opts.maxTokens ?? 8000,
          temperature: 0.3,
          timeoutMs: PER_MODEL_TIMEOUT_MS,
        })) ||
        /**
         * NVIDIA last, and only because it is measurably fast at this exact job.
         *
         * Probed on this project's own key (scripts/probe-nvidia.mts):
         * diffusiongemma-26b returned strict JSON in 2.8 s. It wraps the object
         * in a ```json fence, which costs nothing here — the brace extractor
         * above was written for exactly that habit.
         *
         * A third gateway is not redundancy for its own sake. Gemini's free
         * tier is FIVE calls per day per model, measured, so on any busy day
         * the primary is simply gone and everything downstream depends on
         * whatever else answers.
         */
        (await generateNvidiaReply({
          system: `${system}\n\nReturn ONLY valid JSON. No commentary.`,
          user,
          maxTokens: opts.maxTokens ?? 8000,
          temperature: 0.3,
          timeoutMs: PER_MODEL_TIMEOUT_MS,
        })))(),
      FALLBACK_TIMEOUT_MS,
    );
    if (!reply) {
      console.warn(`[${opts.label}] no fallback provider available (attempt ${attempt + 1})`);
      continue;
    }

    // CV_AI_DEBUG=1 dumps the raw reply. A schema failure with no visible
    // output is undiagnosable, and this path only runs when the primary
    // provider is already down — exactly when you cannot afford guesswork.
    if (process.env.CV_AI_DEBUG === '1') {
      console.warn(`[${opts.label}] raw groq reply (${reply.text.length} chars):\n${reply.text.slice(0, 1200)}`);
    }

    const json = extractJson(reply.text);
    if (json === null) {
      lastIssues = 'The reply was not valid JSON at all. Return ONLY a JSON object.';
      continue;
    }

    // Validate against the REDUCED schema when one is given — see the note on
    // `fallbackSchema`. The adapter fills everything the lenient shape omits.
    const validator = opts.fallbackSchema ?? opts.schema;
    const parsed = validator.safeParse(json);
    if (parsed.success) {
      console.info(`[${opts.label}] recovered via groq/${reply.model} (attempt ${attempt + 1})`);
      return opts.adapt ? opts.adapt(parsed.data) : (parsed.data as T);
    }

    // Feed the validator's OWN complaints back — a generic "try again" wastes
    // the retry, while naming the paths fixes it most of the time.
    lastIssues = parsed.error.issues
      .slice(0, 12)
      .map((i) => `- ${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('\n');
    // The issues go in the LOG too, not just back to the model. Without them a
    // fallback failure is unactionable: "failed schema" says nothing about
    // whether the model is close or hopeless.
    console.warn(`[${opts.label}] groq output failed schema (attempt ${attempt + 1}):\n${lastIssues}`);
  }

  return null;
}
