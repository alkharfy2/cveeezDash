VERDICT: needs-changes
READY FOR PHASE B: yes — Job intake and supply measurement handle only public posts with zero customer data or active transports, provided live provider calls in B0 enforce the spend guard or fall back to manual entry.

## Round-3 fixes not correct

- **R7**: B0 brings L0 forward but defers the D3 spend guard under the assertion that free tiers cost nothing, directly violating Decision #1 (paid Gemini billing active on GCP) and S7 ($30/month cap).
- **R11**: §10.1 provides only a high-level ID-to-section mapping table, failing to record finding descriptions, individual dispositions, or verifying test links for F1–F30.

## New findings

### H1 [critical] Omission of identity scopes in C2 makes Gmail address retrieval, MIME generation, and email failover impossible

**Where:** `PLAN.md:133–140` (C2), `:141–146` (C3), `:168–170` (E6); `SANAD_BRIEF.md:164–165`, `:235`.

**Problem:** C2 restricts OAuth scopes strictly to `gmail.send` and explicitly mandates that the callback reject any other scope set. Under Google OAuth 2.0, exchanging an authorization code for `gmail.send` returns only an access token and refresh token—no ID token or email claim is issued. Furthermore, the Gmail REST API endpoint `users.getProfile` returns HTTP 403 Forbidden under `gmail.send` (it requires `gmail.readonly`, `gmail.metadata`, or `gmail.modify`). Because the user's email address cannot be programmatically retrieved, `sanad_customers.gmail.address` cannot be populated, C3 cannot construct the required RFC 5322 `From:` header, and E6 cannot verify the email fallback destination.

**Evidence:** `PLAN.md` C2:
> "Exactly `gmail.send`, `access_type=offline`, `prompt=consent`; PKCE; `state` single-use, expiring, bound to the onboarding session and the PKCE verifier; callback rejects any other scope set"

`PLAN.md` E6:
> "Email: only the Gmail address the customer connected through OAuth. Dispatch checks opt-in for the actual destination and channel. An unverified destination → hold and alert staff."

**Fix:** Update C2:
> "OAuth scopes: `https://www.googleapis.com/auth/gmail.send` plus `openid` and `https://www.googleapis.com/auth/userinfo.email` (non-sensitive scopes to retrieve and verify the customer's authenticated email address via ID token or userinfo endpoint). The callback rejects any elevated or unapproved scopes. Store the verified address in `sanad_customers.gmail.address` for MIME `From:` construction and fallback verification."

---

### H2 [major] Fallback WhatsApp verification in E6 directly contradicts F3 onboarding and blocks failover

**Where:** `PLAN.md:168–170` (E6), `:185–186` (F3); `DECISIONS.md` #11.

**Problem:** E6 requires that WhatsApp fallback destinations be verified at onboarding via an inbound message to the backup number to prove control and open the chat, failing closed if contact details are merely typed in. However, F3 only collects "phone (for backup)" as a typed text question and specifies no inbound verification flow. Furthermore, the backup number has not been provisioned (DECISIONS #11 remains open). Consequently, every customer's backup number will be unverified, causing E6 dispatch to fail closed ("hold delivery and alert staff") upon any primary number ban.

**Evidence:** `PLAN.md` E6:
> "Every fallback destination is verified, never just typed in. WhatsApp: at onboarding the customer sends one message from their own WhatsApp to the backup number. That proves control and opens the chat; a same-account LID/phone mapping also counts... Dispatch checks opt-in for the actual destination and channel. An unverified destination → hold and alert staff."

`PLAN.md` F3:
> "Questions: residency, military status, notice, salary floor, excluded companies, phone (for backup); current employer auto-excluded."

**Fix:** Replace the backup phone prompt in F3 and update E6:
> "In F3, present a `wa.me` verification link to the backup number with a single-use token (`?text=VERIFY-<token>`); receipt of this inbound message binds and verifies the backup destination. If the backup number is not yet active at onboarding, mark WhatsApp fallback unconfigured, disable WhatsApp failover for that customer, and rely exclusively on verified Gmail OAuth until the backup number is provisioned and verified."

---

### H3 [major] Phase B0 provider path bypasses the S7 spend guard on a billing-enabled GCP project

**Where:** `PLAN.md:111–114` (B0), `:150–158` (D3); `DECISIONS.md` #1, #14.

**Problem:** B0 defers the spend guard to Phase D under the claim that "While the ladder runs on free tiers it costs nothing; the spend guard (D3) is required before any paid provider is called." However, DECISIONS #1 established that billing is enabled on the GCP project ("Paid Gemini. Billing goes on in the dashboard's existing GCP project"), meaning live Gemini OCR and parsing calls in Phase B are billable. Without D3's pre-call atomic reservation, Phase B intake can exhaust or exceed the $30/month budget before Phase D is built.

**Evidence:** `PLAN.md` B0:
> "While the ladder runs on free tiers it costs nothing; the spend guard (D3) is required before any paid provider is called."

`DECISIONS.md` #1:
> "Paid Gemini. Billing goes on in the dashboard's existing GCP project, with a monthly cap."

`DECISIONS.md` #14:
> "30 USD a month for all Sanad calls, fallbacks included. Enforced before each call."

**Fix:** Replace B0's spend statement with:
> "Move D3's spend reservation ledger and monthly cap counter into Phase B0 ahead of live provider intake. Wrap all Phase B Gemini OCR and parsing calls in the D3 reservation and settlement lifecycle, charging against the $30/month budget. If spend limits are reached or providers are unavailable, fall back to manual field entry."

---

### H4 [major] Missing digest delivery ack indefinitely halts autopilot and deadlocks the vacancy reservation ledger

**Where:** `PLAN.md:195–198` (H4), `:209–211` (J2).

**Problem:** J2 requires a verified delivered or read ack (`message.ack`) to start the 2-hour autopilot cancel window, pausing autopilot if no ack arrives ("No ack → autopilot holds"). If a customer is offline or an ack is dropped, autopilot never runs, yet H4 provides no timeout to release unacknowledged reserved vacancies. These vacancies remain locked in `reserved` status on the ledger, preventing other subscribers from being allocated those seats and letting fresh jobs expire.

**Evidence:** `PLAN.md` J2:
> "The 2-hour cancel window starts at a verified delivered or read ack for the digest (E3), not at HTTP acceptance. No ack → autopilot holds."

`PLAN.md` H4:
> "Release rules for cancel, definite failure, and needs_review (an ambiguous send keeps its slot)."

**Fix:** Add to J2 and H4:
> "If no delivery acknowledgment is received within 4 hours of digest dispatch (or by 14:00 Cairo), autopilot holds for that customer, and all unapproved reserved vacancy slots for that digest are released back to the ledger so they can be re-allocated to other active candidates before the working day ends."

---

### H5 [major] PDF gate's strict string equality causes false-rejection of valid CVs due to line wrapping and Arabic extraction artifacts

**Where:** `PLAN.md:204–207` (I4).

**Problem:** I4 enforces a PDF gate where "extracted text equals approved content". Raw text extraction via `pdf-parse` includes line wraps, layout headers, bullet characters (`•`), and PDF.js bidirectional/presentation-form artifacts on Arabic text. Exact string equality will falsely reject 100% of properly generated PDFs.

**Evidence:** `PLAN.md` I4:
> "PDF gate: extracted text equals approved content; Arabic shaping and clipping checked by rendering fixtures; page rule 1 page ≤ 5 years, max 2; readable minimum font size; a non-empty text layer alone never passes."

**Fix:** In I4, replace "extracted text equals approved content" with:
> "The normalized extracted text must contain all claims and sections from the approved content without additions or omissions. Text extraction normalizes whitespace, line breaks, bullet glyphs, and Unicode bidirectional presentation forms before comparison against the approved claim set."

---

### H6 [minor] Mid-day clarification questions compete with and starve the 2-proactive-message daily cap

**Where:** `PLAN.md:164–168` (E4), `:188` (F5), `:192` (H1), `:201` (I2), `:214` (J5); `SANAD_BRIEF.md` §7.4.

**Problem:** S2 and E4 strictly cap proactive messages at ≤ 2 per Cairo day, which the brief reserves for the 09:00 digest and 19:00 summary. When H1 or I2 triggers an asynchronous clarification question for unknown facts, dispatching it as a proactive message consumes the daily allowance and causes the outbox dispatcher to block the 19:00 evening summary.

**Evidence:** `PLAN.md` E4:
> "Outbox + dispatcher: idempotency key; ≤ 2 proactive/customer/Cairo day; random gaps; wording variants"

`PLAN.md` H1:
> "Unknown blocks allocation and triggers a question."

`PLAN.md` I2:
> "the unknown-answer question goes to the customer."

**Fix:** Add to E4, H1, and I2:
> "Clarification and eligibility questions are never dispatched as standalone proactive messages. They must either be batched into the 09:00 morning digest as interactive prompts or sent as an immediate conversational reply following an inbound customer message."

---

### H7 [minor] Traceability section §10.1 omits finding descriptions, dispositions, and acceptance test links

**Where:** `PLAN.md:323–342` (§10.1); `r3-codex.md` R11.

**Problem:** Round-3 finding R11 required preserving the original text of F1–F30, recording each finding's disposition, the resolving section, and the specific test demonstrating resolution. §10.1 in v0.4 merely provides a high-level grouping table mapping IDs to sections, making regression auditing impossible.

**Evidence:** `r3-codex.md` R11 Fix:
> "§10.1 Round-1 traceability: preserve the original text of F1–F30. For each finding, record its disposition, the resolving plan section, and the implementation or acceptance test that demonstrates resolution. Preserve rejected findings and their reasons."

`PLAN.md` §10.1:
> Table lists only `Ids | Resolved in`.

**Fix:** Replace the table in §10.1 with:
> "A structured traceability matrix for F1–F30 listing: Finding ID, Original Summary, Disposition (Accepted/Rejected/Modified), Resolving Section, and the Specific Acceptance Test (L0–L6) that demonstrates resolution."
