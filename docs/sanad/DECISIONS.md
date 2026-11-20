# Sanad — decision log

Owner's answers to `AUDIT.md` §G, 2026-11-19. A longer English memo was pasted in the same message. Where it differs from these answers (items 2, 5, 6), **these answers are followed** until the owner says otherwise.

## Blocking decisions

| # | Topic | Decision | What it changes |
|---|---|---|---|
| 1 | LLM | **Paid Gemini.** Billing goes on in the dashboard's existing GCP project, with a monthly cap. The owner also asked for a cheaper strong alternative (proposal below). | Customer data must never reach a free tier: Google's pricing page says free-tier content is "used to improve our products". This applies to the **whole dashboard today**, not only Sanad. |
| 2 | WhatsApp infra | **A second WAHA container on the same VPS**, not a separate VPS. **The Sanad number is the company number ending 99** (`gw_cveeez_9b887060`, brand `cveeez`). | Measurements and the conditions it needs are under "Capacity" below. |
| 3 | Payment | For the pilot, keep the **current static Kashier page**. A moderator confirms by hand, then activates the plan. | T-activation is a button that issues the single-use code. No Kashier changes. |
| 4 | CV length | **One page up to 5 years of experience, two pages at most above that.** | The PDF gate takes `maxPages` from experience. Checks are re-implemented on `pdf-parse`. |
| 5 | Git | **Push straight to `main`**, the repo's normal flow. Sanad stays behind `SANAD_ENABLED=false` (default) with `DRY_RUN` on. | No `feature/sanad` branch. Every push deploys, so each commit must leave Sanad inert unless enabled. |
| 6 | Token encryption | **AES-256-GCM**, with the key in the VPS `.env` (`SANAD_TOKEN_KEY`, 32 random bytes, base64). | T5 uses `node:crypto` only; no KMS dependency. |
| 7 | Google | **A new GCP project only for Sanad's Gmail OAuth, plus a separate dev project** for tests. Domain: **`sanad.cveeez.net`** on the VPS (Caddy). | The DNS record and Search Console steps go to the owner before T6 goes live. |

## Correction

The gateway numbers are **company numbers**, not moderators' personal accounts. `AUDIT.md` §A3 is corrected. The header comment in `src/lib/gateway/gateway-autosend.ts` is still wrong.

## Capacity check for decision 2 (VPS, 2026-11-19 21:35 UTC)

| Resource | Value |
|---|---|
| RAM | 7.9 GB total, **2.09 GB available**. Swap is already in use: 1.6 of 4 GB. |
| `waha` (WEBJS) | 4.9 GB for 8 session folders, about 0.6 GB per number on average |
| App slot | 0.63 GB, capped at 1.75 GB. During every deploy both slots run for about 40 s. |
| CPU | 4 cores, load 1.2–1.7 |
| Disk | 27 GB free. The 99 session folder is 1.4 GB. |
| OOM kills, last 14 days | 0 |

**Verdict.** A WEBJS container with two numbers (primary + backup) needs about 1.2–1.4 GB. That would leave about 0.7 GB, and close to zero during a deploy. **It does not fit safely.** It fits if:

- the Sanad container uses a **browserless engine (GOWS or NOWEB)** with a hard `--memory` cap of about 768 MB. The footprint must be measured, and polls and `@lid` behaviour tested, before go-live; or
- RAM is freed or added: the logged-out sessions 38 and 501 are probably still holding a browser each, or the VPS gets an upgrade.

## Number 99

- Today 99 is one of only **two WORKING CVeeez gateway numbers** (63 and 99). 38 and 501 are in `SCAN_QR_CODE`, which means logged out. Moving 99 leaves CVeeez gateway sales on 63 alone **unless 38 or 501 is re-scanned first**.
- Existing 99 customers will keep messaging it. After the move, the Sanad webhook answers a non-subscriber **once** with the sales number and saves nothing else.
- 99 is not the attendance or alert number.
- Sanad still needs a **backup number** (§7.6). It is not chosen yet.

## LLM alternative

Prices are USD per 1M input / output tokens, from the official pricing pages on 2026-11-19.

| Model | Price now | Note |
|---|---|---|
| Gemini 3.6 / 3.8 Flash | 0.75 / 3.75 | **Doubles to 1.50 / 7.50 on 2027-01-01** |
| **Claude Haiku 5.5** | **0.10 / 0.50** | Prompts ≤ 100K tokens (Sanad prompts are about 10K). Batch is half price. |
| OpenAI gpt-6-luna | 0.10 / 0.50 | Higher price above 272K tokens |
| DeepSeek V4.1 Flash | 0.30 / 1.20 (half off-peak) | Processed in China. **Not for CVs** (PDPL cross-border transfer). |

At about 1,500 applications a month, each using roughly 10K input and 2K output tokens:

| Model | Monthly cost |
|---|---|
| Gemini Flash | ~$22 now, **~$45 from January** |
| Haiku 5.5 or gpt-6-luna | **~$3** |

Gemini "thinking" tokens could raise its figure further *(unverified)*.

**Quality is not proven by price.** Before switching, run a bake-off on Sanad's fixtures: 15 job posts plus 5 CVs through Haiku 5.5, gpt-6-luna and Gemini Flash, scored on field accuracy, Arabic quality and fact-validator misses. It costs under $1, but it needs a funded key.

**Proposal:** primary Claude Haiku 5.5, fallback paid Gemini. Both are paid tiers, so neither trains on the data. Owner to decide.

## Side findings (not Sanad)

- **WAHA port 3000 is public.** It listens on `0.0.0.0:3000` and `[::]:3000`, and `ufw` is inactive. The app reaches WAHA through the public IP (`WAHA_BASE_URL=http://169.58.4.4:3000`), so closing the port first needs the app moved to the Docker network.
- **`ATTENDANCE_WAHA_SESSION=gw_cveeez_45f977a6` has no session folder in WAHA.** WhatsApp alerts from `alert.sh` and attendance messages over WAHA are probably not being sent; the local alert log still records them. *(Not verified by a send.)*

## Round 2, 2026-11-20

| # | Topic | Decision |
|---|---|---|
| 8 | LLM | **Claude Haiku 5.5 primary, paid Gemini fallback, after the bake-off.** The Anthropic key comes **last**, once the owner has actually funded it. Until then everything is built and tested against a fake provider. |
| 9 | Sanad WAHA engine | **GOWS** (browserless) with a hard `--memory 768m`. Measure the real footprint and test polls and `@lid` before go-live. |
| 10 | Numbers | The owner re-links **38** using «إعادة ربط» (reconnect), which keeps the session name `gw_cveeez_e895cf80` so its history stays attached. **501 is retired for good** (access lost): the owner deletes it from the dashboard, and the guarded delete archives its record to `gateway_sessions_archive`. 99 moves to Sanad after 38 is WORKING. |
| 11 | Backup number | The owner will send it later. |
| 12 | Pasted English memo | **Not the owner's decisions.** It was copied from another Claude session without being read. Only the owner's own answers count. Anything from it comes back only as a new question. |

**Engineering rule that follows from #1 and #8:** Sanad sends customer data (CVs, profiles, voice, matching, tailoring) **only to paid providers**: Haiku 5.5 and paid Gemini. It never sends it to the free Groq/Zen/NVIDIA steps of `runStructuredWithFallback`. Public job posts may use the existing ladder.

## Round 3, 2026-11-20 (goals for `PLAN.md`)

| # | Topic | Decision |
|---|---|---|
| 13 | VPS memory headroom (safety goal S5) | **≥ 0.5 GB available on the host at peak**, measured during a deploy with concurrent PDF rendering. |
| 14 | Monthly LLM cap (S7) | **30 USD a month** for all Sanad calls, fallbacks included. Enforced before each call. |
| 15 | PDPL (S8) | **The pilot may start while the PDPL licence and cross-border permit filings are in progress.** The owner takes the legal risk; this is not legal advice. |
| 16 | Supply measurement | The owner proposed measuring supply by searching the internet and job sites. A public Telegram sample was done (`PLAN.md` §0). LinkedIn/Facebook automation is ruled out: it breaks the brief's non-goals and LinkedIn's terms. Moderators reading by hand is fine. |

## Round 4, 2026-11-20

| # | Topic | Decision |
|---|---|---|
| 17 | Voice transcription | **Groq Whisper stays the transcriber** for Sanad voice notes. Groq's services agreement (per third-party summaries) forbids training on inputs, and by default it keeps no inference data. Recommended: turn on Zero Data Retention in the Groq console. Zen, NVIDIA and free-tier Gemini remain excluded for customer data. |
| 18 | Scope and pilot size | **Full scope before the first real customer** (no reduced pilot): autopilot, Day-0 and the status page all ship. **The owner delegated pilot size and the decisive metric to Claude**, to be fixed after Phase B: seats per track from the seat rule, engineers only if accountants fail it, decisive metric O2 ≥ 40% at day 30, early stop on O4 < 4% at day 14. Revenue per conversation (O5) is post-pilot. |
| 19 | Reviewers | **آيات (primary) and آية (backup)**, 10:00–18:00 Cairo on working days. Primary/backup order follows the owner's message. |
| 20 | Deletion | «امسح بياناتي» → purge after **30 days**; only a log without personal data (hashed ids) is kept as proof. |

## Round 5, 2026-11-21

| # | Topic | Decision |
|---|---|---|
| 21 | Freshness | **Friday, Saturday and Egyptian public holidays don't age a post.** "Fresh" = posted less than 72 hours ago, counting working days only; the 10-day maximum stays in calendar days. Customer-facing copy says «وظايف جديدة من آخر 3 أيام شغل». |
| 22 | Gmail scopes | **`gmail.send` + `openid` + `email`.** The identity scopes are non-sensitive; they let Sanad store the connected address and use it as the verified email fallback. The callback rejects any other scope set. |
| 23 | Email extractor review | **Closed by the owner** after 9 rounds: rare RFC syntax (quoted local parts, comments, obsolete forms) is out of scope for now. Safety rests on: strict whole-token extraction (48 regression cases), auto-fill only with exactly one valid address and no other `@` in the post, and moderator approval of every job. |

## Still open

1. Side findings above: the public WAHA port and the missing attendance session.
2. Sanad's backup number (owner, #11).
