VERDICT: needs-changes (Gemini 3.8 Flash low, part A — conversation logic). The raw answer was a 2,700-line stream of reasoning; only its final labelled findings (A–I) are kept here.

## Findings
### A: «1 صح» and «2 عدّل» in `cardReply`
Where: `funnel-grammar.ts` (`cardReply`), `funnel-engine.ts` (`case 'card'`)
Input: In stage `'card'`, user replies `«1 صح»` or `«2 عدّل»`.
Prompt given to user by Sanad:
`الكلام ده صح؟`
`1️⃣ صح`
`2️⃣ عدّل`
(from `copy.ts` / `profile.ts`: `cardTextAr`).
Spec 4: "A profile card «انت: …» with «1 صح / 2 عدّل», at most 3 edit rounds. A fact counts only once confirmed."
In `funnel-grammar.ts`:
```ts
const confirm = list('1 · صح · صحيح · مظبوط · مضبوط · تمام · تمام كده · كله صح · صح كده · ايوه · ايوا · اه · نعم · yes · ok · okay · اوك');
const edit = list('2 · عدل · تعديل · عايز اعدل · لا · لاء · لأ · غلط · مش صح · no');
export function cardReply(text: string): 'confirm' | 'edit' | null {
  if (text.trim() === '👍') return 'confirm';
  return exact(text, confirm) ? 'confirm' : exact(text, edit) ? 'edit' : null;
}
```
`confirm` does NOT include `"1 صح"`.
`edit` does NOT include `"2 عدل"`.
When the user sends `«1 صح»`:
`cardReply` returns `null`.
In `funnel-engine.ts` (`case 'card'`):
```ts
const action = grammar.cardReply(text);
if (action === 'confirm') await confirmCard();
else if (action === 'edit') { ... }
else if (grammar.isCourtesy(text)) s.unknownCount = 0;
else if (s.stage === 'card' && text.length < 4) await unknown(copy.CARD_REASK);
else if (text) await applyEdit(text);
```
Since `text` is `"1 صح"` (length >= 4 in string), it falls into `applyEdit("1 صح")`!
Wrong result:
Instead of confirming the card, Sanad:
1. Increments `s.editRounds` from 0 to 1 (wasting an edit round).
2. Calls AI service `applyCorrection(s.profile, "1 صح")`.
3. Does NOT confirm facts and does NOT show the job preview!
Fix: Add `'1 صح'` to `confirm` (and `'2 عدل'` to `edit`), or use `menuChoice(text)` which already supports `1 صح` and `2 عدل`.

LET'S CHECK SEVERITY: Major! (Confirmation is blocked on the exact button text printed by Sanad and required by Spec 4).

---

### B: Sanad replies during human ownership when receiving STOP or erasure
Where: `funnel-engine.ts`, function `step` (lines 189-199)
Spec 8: "STOP and «امسح بياناتي» work in every stage and while a human owns the conversation; after STOP Sanad stays silent; after erasure the customer can start again but the number's free preview stays used."
Spec 9: "While a human owns the conversation, Sanad never replies."
Input: Conversation is owned by a human (`s.owner === 'human'`). Customer sends `«STOP»` (or `«امسح بياناتي»`).
Wrong result:
In `funnel-engine.ts`:
```ts
if (grammar.isErasureRequest(m.text)) {
  purgePending();
  Object.assign(s, { stage: 'erased', erasureRequestedAtMs: now, owner: 'sanad', handoff: null, ... });
  result.erase = true; reply(copy.ERASED); event('erased'); return finish();
}
if (grammar.isStopRequest(m.text)) {
  if (s.stage !== 'stopped') reply(copy.STOPPED);
  go('stopped'); s.stoppedAtMs = now; s.awaiting = null; event('stopped'); return finish();
}
```
Because this executes before `if (s.owner === 'human') return finish();`, Sanad emits `copy.STOPPED` (`تمام، مش هنبعتلك رسايل تاني من سند.`) or `copy.ERASED` into `result.replies`, violating Spec 9 ("While a human owns the conversation, Sanad never replies"). Furthermore, on erasure, it improperly steals ownership back from the human (`owner: 'sanad'`).
Fix: If `s.owner === 'human'`, update stage/state and flags (`result.erase = true`), but do not call `reply(...)` and do not reset `owner` to `'sanad'`.

LET'S CHECK SEVERITY: Major! (Direct violation of Spec 9 and Spec 8).

---

### C: Provider failure triggers a second `claimExtraction`, burning extraction attempts
Where: `funnel-engine.ts`, function `runExtraction` (lines 150-155)
Spec 3: "One free preview attempt per phone number, at most 2 extraction attempts and 1 replacement upload."
Priority: "(2) wrong stage transitions, loops, a double-claimed preview, attempts burnt without a provider call"
Input: User submits CV (PDF or text). `claimExtraction({ replacement })` claims attempt 1. `services.extractCv` returns `{ ok: false, error: 'unavailable' }` (or `'invalid_output'`).
Code:
```ts
let r: ExtractOutcome = await service(() => services.extractCv(s.cvParts, { pool, dataClass }), unavailable);
let releasedReplacement = replacement;
if (!r.ok && ['invalid_output', 'unavailable'].includes(r.error)) {
  const retry = await service(() => services.claimExtraction({ replacement: false }), null);
  if (!retry?.ok) { await extractionFailed(r.error); return; }
  releasedReplacement = false;
  r = await service(() => services.extractCv(s.cvParts, { pool, dataClass }), unavailable);
}
```
Wrong result:
The code calls `services.claimExtraction` a second time for an automatic internal retry. This burns the customer's 2nd extraction attempt (the maximum allowed is 2). If the customer previously had 1 attempt, `retry.ok` returns false (`attempts`), failing extraction immediately with `handoff('extraction_failed')`. Moreover, if the retry fails with `budget_exhausted` or `no_provider`, line 158 only calls `releaseExtraction` once (`releasedReplacement: false`), leaving the first claimed attempt permanently deducted without any successful provider extraction.
Fix: Do not call `claimExtraction` again on automatic provider retries. Retry `extractCv` under the existing claim, or if retrying is unbudgeted, release the claim if no provider succeeded.

LET'S CHECK SEVERITY: Major!

---

### D: Tatweel (Kashida) breaks STOP recognition
Where: `funnel-grammar.ts` / `opt-out.ts`, function `normalizeOptOutText` / `isOptOutMessage`
Spec 10: "Arabic matching must normalise both sides (alef/ya/ta-marbuta forms, diacritics, tatweel, Arabic-Indic digits), and must not treat conversational uses of words like «وقف» inside a sentence as STOP."
Spec 8: "STOP and «امسح بياناتي» work in every stage"
Input: Customer texts `«وقـف»` or `«إلغـاء»` (using Arabic tatweel/kashida `ـ` U+0640).
Code in `opt-out.ts`:
```ts
function normalizeOptOutText(text: string): string {
  return (text || '')
    .toLowerCase()
    .replace(/\p{M}/gu, '')             // strip combining marks (Arabic tashkeel)
    .replace(/[أإآ]/g, 'ا')             // normalize alef variants → ا
    .replace(/ى/g, 'ي')                 // normalize alef maqsura → ي
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')  // drop punctuation / emoji
    .replace(/\s+/g, ' ')
    .trim();
}
```
Wrong result:
Tatweel (`ـ`) has Unicode category `\p{Lm}` (Letter, modifier), so neither `\p{M}` nor `[^\p{L}\p{N}\s]` removes it. The normalized string retains tatweel (`"وقـف"`), which does not match `'وقف'` in `OPT_OUT_EXACT`. `isStopRequest` returns `false`, so Sanad fails to stop and continues messaging the customer.
Fix: Add `.replace(/ـ/g, '')` (or strip `\p{Lm}`) and normalize alef/hamza forms in `normalizeOptOutText` (or use `normalizeLoose` from `arabic.ts`).

LET'S CHECK SEVERITY: Major!

---

### E: Payment and subscription messages in `card` and `editing` stages are treated as profile edit text
Where: `funnel-engine.ts`, `case 'card'` and `case 'editing'` (lines 292-302)
Spec 5: "Subscription and payment never go to a bot."
Spec 6: "payment words («دفعت», «ازاي ادفع», «محدش رد», a payment method) or any media → a human at once"
Input: In `card` or `editing` stage, customer sends a payment message such as `«دفعت فودافون كاش»` or `«ازاي ادفع»` or `«عايز اشترك»`.
Code:
```ts
const action = grammar.cardReply(text);
if (action === 'confirm') await confirmCard();
else if (action === 'edit') { ... }
else if (grammar.isCourtesy(text)) s.unknownCount = 0;
else if (s.stage === 'card' && text.length < 4) await unknown(copy.CARD_REASK);
else if (text) await applyEdit(text);
```
Wrong result:
There is no check for payment or subscription intent (unlike `active` stage which explicitly checks `grammar.paywallIntent`). The engine treats the customer's payment message as profile correction text, increments `s.editRounds`, and calls `services.applyCorrection(s.profile, "دفعت فودافون كاش")` instead of handing off to a human moderator (`handoff('payment')` or `handoff('subscribe')`).
Fix: Before falling through to `applyEdit(text)`, check if `grammar.paywallIntent(text)` is `'payment'` or `'subscribe'` and invoke `handoff(intent)` with high priority.

LET'S CHECK SEVERITY: Major!

---

### F: Inbound media captions in `new` and `routing` stages are ignored
Where: `funnel-engine.ts`, `case 'new'` (lines 222-237) and `case 'routing'` (lines 238-250)
Spec 1: "First message: one routing question «بتدوّر على شغل ولا عايز تعمل CV؟» unless the message already says which. A CV request, «معنديش CV», «الاتنين», «بكام» (CV price), and a mix of job-seeking and CV interest go to a human at once."
Input: First message is a PDF or photo sent with caption text: `«عايز اعمل CV جديد»` or `«معنديش CV»` or `«بكام»`.
Code in `case 'new'`:
```ts
if (m.kind === 'text' && await route(grammar.routingIntent(m.text))) break;
if (m.kind === 'voice') reply(copy.WRITE_PLEASE + '\n' + copy.ROUTING_QUESTION);
else {
  if (m.kind === 'pdf' || m.kind === 'image') {
    const part = acceptFile(m); if (!part) break; s.cvParts.push(part);
  }
  reply(copy.ROUTING_QUESTION);
}
```
Wrong result:
Because `m.kind` is `'pdf'` or `'image'`, the engine only checks `if (m.kind === 'text')` for routing intent. The caption in `m.text` is ignored. Sanad replies with `ROUTING_QUESTION` («بتدوّر على شغل ولا عايز تعمل CV؟») instead of immediately handing off to a human as required for CV requests, «معنديش CV», or «بكام». Similarly, in `case 'routing'`, sending a document or photo with caption "1" or "2" triggers `ROUTING_REASK` instead of routing.
Fix: If `m.text` is non-empty, check `grammar.routingIntent(m.text)` (and `menuChoice(m.text)` in routing) regardless of whether `m.kind` is `'text'`, `'pdf'`, or `'image'`.

LET'S CHECK SEVERITY: Minor.

---

### G: `arabic.ts` regex `/[---]/g` fails to strip zero-width and bidi characters
Where: `arabic.ts`, function `normalizeText` (line 39)
Spec 10: "Arabic matching must normalise both sides (alef/ya/ta-marbuta forms, diacritics, tatweel, Arabic-Indic digits)"
Input: Text pasted from WhatsApp containing right-to-left marks (RLM `\u200F`), zero-width joiners (ZWJ `\u200D`), or zero-width non-joiners (ZWNJ `\u200C`).
Code:
```ts
export function normalizeText(s: string): string {
  return normalizeDigits(s)
    .replace(/[---]/g, '')
```
Wrong result:
`/[---]/g` defines a character class matching only the hyphen `-` (from `-` to `-`). The invisible zero-width and bidi characters (U+200B–U+200F, U+FEFF) described in the comment are not removed, while hyphens in text are unintentionally stripped. Any comparison relying on `normalizeText` directly without `normalizeLoose` fails when invisible characters are present.
Fix: Replace `/[---]/g` with `replace(/[\u200B-\u200F\u202A-\u202E\uFEFF]/g, '')`.

LET'S CHECK SEVERITY: Minor.

---

### H: Extraction attempt failures in `collecting` stage force an extraction instead of handoff
Where: `funnel-engine.ts`, `case 'collecting'` (lines 285-288)
Spec 6 & Funnel limits: "unknownBeforeHandoff: 2 — Unknown replies in one stage before the conversation is handed to a human (E3: 'can't classify')."
Priority: "(2) wrong stage transitions, loops, a double-claimed preview, attempts burnt without a provider call"
Input: In `collecting` stage (e.g. after uploading 1 photo), customer sends 2 unclassified text messages (e.g. "مش فاهم" followed by "ممكن مساعدة؟").
Code:
```ts
} else {
  s.unknownCount += 1;
  if (s.unknownCount >= FUNNEL_LIMITS.unknownBeforeHandoff) await runExtraction(replacement);
  else reply(copy.COLLECT_HINT);
}
```
Wrong result:
When `unknownCount` reaches 2, instead of calling `handoff('unclassified')` as done in every other stage, the code calls `runExtraction(replacement)`. This attempts extraction on incomplete CV parts and prematurely burns the user's extraction attempt.
Fix: Replace `await runExtraction(replacement);` with `await handoff('unclassified');`.

LET'S CHECK SEVERITY: Minor.

---

### I: Profile match schema failure in `confirmCard` misreports `no_track`
Where: `funnel-engine.ts`, function `confirmCard` (lines 207-208)
Input: User confirms card in `card` stage, but `toMatchProfile(s, id)` returns `null` because of schema validation or missing city/governorate data (while `p.track` is valid, e.g. `'engineering'`).
Code:
```ts
const mp = toMatchProfile(s, id);
if (!mp) { await handoff('no_track'); return; }
```
Wrong result:
When `handoff('no_track')` is triggered, Sanad replies with `copy.NO_TRACK` («سند لسه بيخدم المحاسبين والمهندسين بس 🙏»). The user is an engineer or accountant who already passed track classification at extraction, but is told Sanad only serves accountants and engineers.
Fix: If `s.profile.track !== null`, hand off with reason `'preview_failed'` instead of `'no_track'`.

LET'S CHECK SEVERITY: Minor.
