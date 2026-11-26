# Codex xhigh reviews of C, J and K: triage (2026-11-26)

Claude checked every finding against the code before deciding. "Fix" means a Codex fix task (`F1`–`F4`, DECISIONS #72).
"Defer" means a rare race or edge case (owner's rules #23 and #33): it needs a crash, a millisecond window or an unusual
setup, and it never sends anything the customer did not approve. Deferred items stay listed here so a later phase can
pick them up if real use shows them.

## Phase J, part a (`j1-codex-a.md`)
| ID | Verdict | Reason |
|---|---|---|
| A1 | Fix (F3) | Confirmed: no quoted-message id reaches the funnel, so «1» quoting yesterday's digest approves today's item 1. Swipe-reply is common on WhatsApp. Same as B1. |
| A2 | Fix (F2) | Confirmed: the Gmail sender awaits token and attempt I/O after the queue's last check. K1 requires the check right before each transport call. Same as K2. |
| A3 | Defer | «لا» during the seconds an item is authorised: the item was already in flight. |
| A4 | Defer | Needs a bare number sent within the minute before the bounce question arrives. The effect is conservative (an inbox suppressed). |
| A5 | Defer | Needs vacancy metadata to change inside the 2-hour window and land between 60 and 80. |
| A6 | Fix (F1) | Same as B4 and K7. |
| A7 | Defer | Needs a crash after the ack plus a handoff before recovery. |
| A8 | Fix (F2) | Confirmed: dry-recorded and held rows never leave the query, so a long dry pilot starves later items. |
| A9 | Defer | Dry-mode fidelity only: the dry path skips the inbox-cap check. |

## Phase J, part b (`j1-codex-b.md`)
| ID | Verdict | Reason |
|---|---|---|
| B1 | Fix (F3) | Same as A1. |
| B2 | Fix (F1) | Confirmed: «1 👎» strips the emoji and approves. |
| B3 | Fix (F1) | Confirmed: `normalizeText` keeps the period, so «وقّف التلقائي.» is missed. Withdrawal must be easy. |
| B4 | Fix (F1) | Confirmed: dispatch checks the file and the summary, never the kit's allocation or approval. A reviewer rejection (K-T2) can land after the summary is built. |
| B5 | Defer | The status page stays readable to its own holder for the seconds before the worker processes STOP. |
| B6 | Defer | Needs an ack at 23:59:59 plus a crash before recovery. |
| B7 | Fix (F1) | Cheap: the link moves into the PDF caption, so the acknowledged message carries it. |
| B8 | Fix (F1) | Confirmed: the kit text tells the customer «قدّمت N», but nothing parses it (`reportKitSubmission` has no caller). |
| B9 | Fix (F1) | Confirmed: kits delivered with the Thursday summary are never asked about. This happens every week. |
| B10 | Defer | A bounce report on the evening of a day whose summary had no sends. |
| B11 | Fix (F1) | Cheap, with C11: invisible marks are removed first. |
| B12 | Defer | Only matters while production forces digests and summaries dry, and no wet proactive entry exists there. |

## Phase C (`c1-codex.md`)
| ID | Verdict | Reason |
|---|---|---|
| C1 | Fix (F2) | Covered by the sender's final-authorisation callback (the grant is checked there). |
| C2 | Fix (F2) | Same callback in the staff smoke path. |
| C3 | Defer | Needs two Sanad customers on one Google account who connect and disconnect at the same moment. |
| C4 | Defer | Needs a delayed callback for a flow the customer approved, then a disconnect in between. |
| C5 | Fix (F3) | Confirmed: after a handoff, «افصل الإيميل» creates no Sanad work. Consent withdrawal must always work. This was a known limit in the Phase C status. |
| C6 | Fix (F2) | Confirmed and trivial: filter by `connected` before the limit. |
| C7 | Defer | Needs a deploy without the Google client secret. |
| C8 | Defer | Needs Google to return a malformed id_token. |
| C9 | Defer | Needs a scope mismatch plus a 503 on cleanup. |
| C10 | Defer | Two connect tabs in one browser: both fail, and the customer retries. |
| C11 | Fix (F1) | With B11. |

## Phase K (`k1-codex.md`)
| ID | Verdict | Reason |
|---|---|---|
| K1 | Fix (F4) | The prune age goes to 72 hours (DECISIONS #73). |
| K2 | Fix (F2) | Same as A2. |
| K3 | Fix (F2) | Confirmed: a kill after authorisation releases the approved email for good. That contradicts #68. |
| K4 | Defer | A reply queued during a kill that was lifted before the next dispatch. Lifting the kill means sending is wanted again. |
| K5 | Defer (wording) | Matches brief G12 ("first 3 CVs"). #69's wording is corrected by #74. |
| K6 | Defer | While the global kill is on, erasure waits for the worker. Kill is an emergency stop, and erasure has 30 days. Listed as a known limit. |
| K7 | Fix (F1) | Same as B4. |
| K8 | Fix (F4) | Cheap: one transaction. |
| K9 | Fix (F4) | Cheap: a strict schema and merge onto the current config. |
| K10 | Fix (F4) | Cheap: strict route schemas. |
| K11 | Fix (F4) | Simulator events are kept out of live O7, or O7 is labelled shared. |
| K12 | Defer | A reviewer approval in the seconds before the worker records STOP. Sending stays blocked by STOP. |
| K13 | Fix (F4) | Confirmed: the S5/S8 check counted manual rows as coded. |
| K14 | Defer | A kill in the millisecond window between snapshot and reservation; nothing is sent (dispatch and the queue block). |

## Review of the fix diff (`ckj-fix-codex.md`, `ckj-fix-gemini.md`)
| ID | Verdict | Reason |
|---|---|---|
| Codex R1 | Fix (F6 Q1) | Confirmed: a token failure inside the sender returned `failed_definite` and released the approved email. |
| Codex R2 | Fix (F6 Q2) | Confirmed: the quote gate also blocked a quoted «1» on the autopilot offer, a quoted answer to the bounce question, and a quoted outcome on a later day. |
| Codex R3 | Defer | Only when the apply link exceeds ~850 characters; the PDF then carries the job line and «قدّمت N», and the link rides in the next message. |
| Codex R4 | Fix (F6 Q3) | Confirmed: «قدّمت 1» quoting Monday's summary bound to Tuesday's kit 1. |
| Gemini G1 | Refuted | `cancelAuthorisation` does every read (allocation, slots, inbox, day) before its first write; `writeSlots` does not read. |
| Gemini G2 | Refuted as stated | A quoted bare number on the weekly report reaches the outcome code. The related autopilot-offer case is real (Codex R2). |
| Gemini G3 | Refuted | The patch is merged onto the full current config, and zod adds no key for an absent optional field. |
| Gemini G4 | Fix (F6 Q4) | «قدمت على 2» is the natural phrasing. |
| Gemini G5 | Refuted | Every event's convId gets a map entry, including missing conversations. |
