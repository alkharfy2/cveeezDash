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

## Still open

1. LLM: stay on Gemini, or Haiku 5.5 primary with Gemini fallback (after the bake-off).
2. Sanad WAHA engine: GOWS, NOWEB, or WEBJS with freed or added RAM.
3. Sanad's backup number, and whether 38 or 501 is re-scanned before 99 moves.
4. Whether the non-conflicting parts of the pasted English memo count as decisions (non-blocking answers, 3-week scope cut, Day-0 line).
