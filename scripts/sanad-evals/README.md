# Sanad I5 model evaluations

These scripts are **offline by default**. Merely importing a script, or running it
without `--live`, never initializes Firebase, obtains providers, calls a provider,
or writes a results file. They do not load `.env` files. A human supplies an
already-configured environment and funded keys.

```sh
npx tsx scripts/sanad-evals/parser-eval.mts --live
npx tsx scripts/sanad-evals/tailor-eval.mts --live
npx tsx scripts/sanad-evals/false-block-eval.mts --live
```

Before the first live call each script prints provider/model names and a worst-case
USD estimate using the current Sanad tariffs, the actual planned requests, every
fallback, and reserved Gemini thinking tokens. Missing tariffs fail closed.
`getSanadLlmProviders` wraps every actual attempt with the Sanad budget reservation.
Current provider configuration exposes paid providers even for the free budget
pool; these scripts do not add an unbudgeted free provider ladder.

`--provider gemini-paid` (or `anthropic`) runs one provider only.

## Sales answers: required before a changed prompt is deployed

`sales-answer-eval` puts the 49 questions of `data/sales-questions.json` to the
model through the live code path (`answerCustomer`, guard included) and grades what
would reach the customer: `ok`, `off` (sendable, but missing the point), `dropped`
(the guard stopped it; they get the fixed menu), `wrong`. It passes with 90% `ok`
and no `wrong` on a critical question, and then writes `receipts/sales-answer.json`.
Commit the receipt together with the prompt: `sanad-eval-receipts.test.ts` fails
the deploy when the prompt, its schema or the questions have no passing receipt.

The keys live only in the production container, so run it there. Nothing is
written on the server and nothing deployed changes; the calls are booked in the
normal budget ledger (about USD 0.11 on Gemini):

```sh
SANAD_EVAL_SSH="-i ~/.ssh/<key> <user>@<host>" npx tsx scripts/sanad-evals/on-server.mts --live --provider gemini-paid
# While editing, only a few questions (no receipt, a cent or less):
SANAD_EVAL_SSH="…" npx tsx scripts/sanad-evals/on-server.mts --live --provider gemini-paid --only alone,best-site
```

## The reader: required before a changed prompt is deployed

`read-turn-eval` (DECISIONS #176) puts the messages of `data/read-turn.json` to
`readMessage`, which says what a customer means, and a few questions to the answers
given before the consent. `wrong` = an act the code should not get, `off` = the act
is right and a fact is not. The same line: 90% `ok`, no `wrong` on a critical one, and
`receipts/read-turn.json`. Claude only, about USD 0.02:

```sh
SANAD_EVAL_SSH="…" npx tsx scripts/sanad-evals/on-server.mts --live --provider anthropic --eval read-turn
```

A deploy replaces the container and stops a running eval: run it again.
A new question goes into the data file reworded, never copied from a chat: this
repository is public.

Results are written to `.tmp/sanad-evals/<script>-<timestamp>.json` (ignored by git).
Exit codes: 0 = evaluation passed, 1 = failed/evaluation error, 2 = refused.
Only synthetic built-in CV masters can use `public`. No messages, file uploads,
application records, translation approvals or master records are written. Live
runs write the normal provider budget ledger.

## Scores and annotations

`parser-eval` includes all eight I-T2 posts, ten JSearch fixtures and the three
text-bearing messages belonging to `Test_Jobs_Eg`. JSearch input joins the fixture's
title, employer and description. Image-only/no-text messages are excluded. Expected
values are annotated independently: the intentionally invented I-T2 instructions
are absent, and named employers match the actual post. Subject/field instructions
are rechecked with the exact I-T2 verbatim helper. Roles allow taxonomy-equivalent
wording; other text fields normalize presentation whitespace and Arabic forms.
Critical fields must reach 95%, apply email 100%. Recipient extraction and source
authority are separate: the publisher-support address fixture checks extraction,
not permission to email that address.

`tailor-eval` reports all pieces, omitted pieces, violation codes and the ten pairs
with the lowest fraction of used pieces. A fallback is **false** only when there
is independent evidence that the proposed piece was safe. Verbatim supported
proposals provide an automatic reference; other paraphrases remain unadjudicated.
The false-fallback rate is `null` when no safe proposal was identified. For a
complete human-adjudicated rate, rerun with `--annotations path/to/labels.json`:

```json
{ "civil:site/summary": { "safe": true, "textHash": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" } }
```

Copy each piece's `textHash` from the results. Labels mean safe/unsafe and use the
pair/piece IDs in the result file. A label is applied only to an identical proposed
text and citation set on a subsequent run. Do not equate
all rejected model output with false fallback. The raw proposed pieces remain in
the synthetic results file for human review.

`false-block-eval` measures exactly six invented Arabic profiles × the five
English I-T2 posts (30 sequential translation calls). It checks translation
invariants and the final CV, email and kit validators. An ephemeral candidate map
simulates the input *after* a bilingual review; it never saves or grants approval.
The real translation workflow still requires that review. The ≤10% rate measures
mechanical blocking of these positive candidates; the human must also confirm
semantic faithfulness. It does not include PDF rendering or mandatory review as a
false block. Provider failures count as blocks, never as passes.
