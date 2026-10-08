> Hostile review of DASHBOARD_V2_PLAN.md v1.0 by Gemini 3.1 Pro (text-only). Disposition: plan section 11.3.

**CRITICAL**

**1. Payroll Double Jeopardy (Absence = 3x Penalty)**
*   **Issue:** The payroll equation penalizes a single absence multiple times.
*   **Why:** If an agent is absent for a full day, they accumulate 480 minutes of tardiness (shift duration) *and* they miss their 300-minute active target. The formula in **Plan 5.3** subtracts for both: `floor(tardiness / 180)` = 2 days deducted, PLUS `floor(shortfall / 300)` = 1 day deducted. A 1-day absence costs the agent 3 days of pay. 
*   **Concrete Change (Plan 5.3 & 6.1):** Update the payroll equation to cap total daily time-based deductions at 1 day per calendar day. Add a specific clause: "If a full day absence is recorded, apply a strict 1-day deduction and exclude that day from both the tardiness accumulator and the active-minutes shortfall accumulator."

**2. Cycle 1 Financial Data Corruption**
*   **Issue:** Running Cycle 1 payroll before fixing the financial ledger will result in massive overpayments.
*   **Why:** **Plan 8** states Cycle 1 will use the "current method" for sales, while introducing the new 3% commission with *no minimum threshold* (Plan 5.3). However, Report 05 clearly states the current method creates duplicate revenue (OCR receipts and SMS texts create separate sales) and manual task edits inflate totals. Paying uncapped 3% on structurally duplicated revenue will bleed cash.
*   **Concrete Change (Plan 8):** Do not remove the 25,000 EGP minimum threshold or switch to the new commission structure until the `money_events` ledger (Phase 7) is live and verified. Cycle 1 must use the exact legacy payroll calculation for commissions, or Phase 7 must be accelerated to Week 3.

**3. Ledger Deduplication Race Conditions & Date Mismatches**
*   **Issue:** The append-only ledger deduplication strategy will fail in practice.
*   **Why:** **Plan 7.6** proposes deduplication via "Amount + Reference + Day". If an OCR receipt is uploaded at 11:50 PM and the bank SMS arrives at 12:10 AM, they have different dates and will be counted twice. Furthermore, asynchronous webhook arrivals (e.g., Kashier and SMS arriving at the exact same millisecond) will race past the read-check and create duplicate entries before the transaction locks.
*   **Concrete Change (Plan 7.6):** Remove "Day" from the deduplication key; use a sliding 72-hour time window for matching. Enforce a unique database constraint on the `dedupKey` to physically prevent asynchronous race conditions, rather than relying on application-level read-then-write transactions.

**HIGH**

**4. Gameable "First Reply" vs. Unfair "Conversion"**
*   **Issue:** KPI 6 (First Reply) and KPI 8 (Conversion) contradict each other and encourage toxic behavior.
*   **Why:** Agents are graded on the speed of their first reply (**Plan 5.2**). To game this, an agent will reply instantly with a useless placeholder ("One moment please"). However, if the customer is asking a difficult question, the agent has no incentive to actually help them, because if the agent replies first but a *colleague* eventually closes the sale, the first agent takes a hit to their Conversion KPI (Numerator = closed in *her* name, Denominator = all episodes where she replied first).
*   **Concrete Change (Plan 5.2):** Redefine Conversion: "Sales closed by the agent / Unique customers the agent engaged with". Remove the "first reply" requirement from the denominator. Implement a minimum character count or semantic check (via existing AI tools) to ensure "First Reply" is a substantive answer, not a placeholder.

**5. The AI "First Reply" Loophole**
*   **Issue:** Agents can manipulate their SLA by forcing the AI to take the hit.
*   **Why:** **Plan 5.2** explicitly excludes episodes where AI replied first from the agent's SLA. **Plan 4.6** triggers the AI if "no human is active". If a difficult or off-hours message comes in, an agent can intentionally close their dashboard (becoming inactive), let the AI answer first, and then log back in to take over the conversation without any SLA penalty.
*   **Concrete Change (Plan 4.6 & 5.2):** Do not exempt AI-first replies if the message arrived during the agent's scheduled shift. If an agent is on shift and fails to beat the AI to the reply, it should count as a maximum-penalty SLA failure (e.g., 120+ seconds) for that agent, rather than being excluded.

**6. Incomplete Token Revocation Vulnerability**
*   **Issue:** Fired or suspended employees will retain dashboard access.
*   **Why:** Report 01 identifies that API guards check cached user states, and JWT tokens are not revoked. **Plan 3.3** mentions "retry Auth sync and clear guard cache," but this does not invalidate the existing JWT token sitting in the ex-employee's browser, which remains cryptographically valid until it expires.
*   **Concrete Change (Plan 3.3):** Implement a `tokenVersion` or `lastLogoutAt` field on the user document. The middleware or API guard must verify that the JWT's `iat` (issued at) timestamp is strictly greater than the user's `lastLogoutAt` timestamp. Update the deactivation flow to bump this timestamp.

**7. Useless Credentials Vault Encryption**
*   **Issue:** The PromptMaster credentials vault provides security theater, not actual security.
*   **Why:** **Plan 7.5** states credentials will be encrypted at rest and "visible only to you and the seller." If the seller can view the decrypted password in the UI to copy-paste it to the customer, the seller can easily steal it, save it, or use it themselves. 
*   **Concrete Change (Plan 7.5):** Remove the capability for the seller to view the password entirely. The dashboard should have a "Send Credentials to Customer" button that injects the decrypted password directly into a WhatsApp outbound message via the server API. The agent never sees the plaintext password.

**MEDIUM**

**8. Base Salary Overlap in October Transition**
*   **Issue:** Misalignment of base pay during the Oct 1-8 and Oct 9-Nov 9 transition.
*   **Why:** **Plan 8** puts Oct 1-8 under the old system and starts Cycle 1 on Oct 9. Base salary is fixed (3000 EGP). If you pay a pro-rated base for Oct 1-8, and then pay the *full* 3000 EGP base for the 26-day Cycle 1, you are mathematically overpaying the base salary for the calendar month of October. 
*   **Concrete Change (Plan 5.3 & 8):** Add a specific owner question (Question B6) to clarify transition base pay. Define whether Cycle 1 base pay is strictly 3000 EGP, or if Oct 9-31 is pro-rated and standard 9th-to-9th cycles begin in November.

**9. Cross-Sell Forgery**
*   **Issue:** The Cross-Sell KPI is easily manipulated.
*   **Why:** **Plan 5.2** defines cross-sell simply as "sales with a 'cross-sell' mark (brand different from where customer came from)". If this mark is manually checked in the order form, agents will check it on organic single-brand sales to get the bonus, and the owner will have no way to audit it without reading the chat history.
*   **Concrete Change (Plan 7.3 & 5.2):** Make the cross-sell mark server-computed. The server must verify that the `brandId` of the sold item differs from the `brandId` of the `gateway_conversation` where the sale form was submitted. Remove the manual checkbox from the UI.

**10. Form Versioning UI Breakage**
*   **Issue:** Immutable form schemas will crash the UI when viewing historical orders.
*   **Why:** **Plan 7.1** implements form schema versioning to prevent data loss. However, if an old order is tied to schema v1, and the React frontend is updated to expect fields from v3, viewing the old order will result in missing data or UI crashes unless the frontend contains a dynamic renderer capable of parsing every historical schema.
*   **Concrete Change (Plan 7.1):** Store the rendered UI snapshot (or a flattened key-value array of the exact questions and answers) directly on the `order` document at the time of submission. Do not rely on joining the order answers with a historical schema document just to display an old receipt.

**11. Unfair "Follow-up" Quality Metric**
*   **Issue:** The Quality KPI penalizes agents for customers who don't need follow-up.
*   **Why:** **Plan 5.2** (KPI 9) grades agents on "Follow-up within 24 hours" for chats without a sale where the customer went silent. If the customer explicitly said "No thanks, I'm not interested," forcing the agent to send a follow-up just to satisfy the KPI creates spam and annoys the customer.
*   **Concrete Change (Plan 5.2):** Add a "Closed - No Follow Up Needed" status tag that agents can apply to conversations. Exclude conversations with this tag from the Follow-up KPI denominator. Monitor the use of this tag in the Quality Review to ensure it isn't abused.

**LOW**

**12. Daily Value Discrepancy**
*   **Issue:** Absences are financially cheaper than working.
*   **Why:** **Plan 5.3** hardcodes the daily deduction value at 100 EGP. However, a 3000 EGP base divided by 26 working days equals 115.38 EGP per day. If a day's penalty is only 100 EGP, taking an unapproved absence is "cheaper" than what the company actually pays for that day of labor.
*   **Concrete Change (Plan 5.3):** Change the daily value formula to `Base Salary / Calendar Working Days in Cycle`.

**13. GPS "Weak Read" Review Burden**
*   **Issue:** The proposed GPS fallback creates unnecessary administrative work for the owner.
*   **Why:** **Plan 6.3** states that weak GPS reads (IP/Wi-Fi) are not rejected but flagged as "needs review." Agents will quickly realize that disabling their browser location permissions forces an IP fallback, guaranteeing a "weak read" and bypassing automated rejection. The owner will be flooded with manual review requests.
*   **Concrete Change (Plan 6.3):** Hard-reject weak reads for the evening/home shift if the employee has not requested a technical exception. For the office shift, rely strictly on the office Wi-Fi public IP address allowlist (as suggested in Gap vs Target #3) and ignore GPS entirely, eliminating the weak read concept. 

**14. Unaccounted Refund Clawbacks**
*   **Issue:** Negative commission rollover is undefined.
*   **Why:** **Plan 5.3** states that refunds subtract from current cycle collections. If an agent has 0 sales but 5,000 EGP in refunds from the previous month, their commission is negative. The plan says "Salary cannot go below zero, remainder is recorded as unrecovered," but does not explicitly state if negative commission eats into the *Base Salary* before hitting the zero floor.
*   **Concrete Change (Plan 5.3):** Explicitly define whether negative commissions subtract from the Base Salary, or if commissions have a floor of 0 and only carry forward to future commission pools. Add this as an owner question.


