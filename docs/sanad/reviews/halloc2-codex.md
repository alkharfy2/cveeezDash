F2, F3, F5–F7 and F9–F13 fix the stated failures. F1, F4 and F8 remain partly fixed; F14 remains unfixed.

1. **Major — F8: late approval bypasses acknowledgment expiry.** [ledger.ts:237](D:/نهائي/cveeezDash-main/src/lib/sanad/alloc/ledger.ts:237)  
   Reserve at 10:00, never mark the digest delivered, and leave the sweeper idle. At 14:00, `markApproved` accepts the correct application ID and sets `digestDeliveredAtMs`, despite the 13:00 acknowledgment deadline; `authoriseSend` then succeeds.  
   **Fix:** Enforce acknowledgment expiry before recording approval, including autopilot approval, and preserve the `ack_timeout` release.

2. **Major — F14: the exact 30-minute boundary still produces an empty cron window.** [config.ts:22](D:/نهائي/cveeezDash-main/src/lib/sanad/alloc/config.ts:22), [sanad-alloc.test.ts:12](D:/نهائي/cveeezDash-main/src/lib/__tests__/sanad-alloc.test.ts:12)  
   `runAtLocal=12:30`, `ackDeadlineLocal=13:00` passes validation. The cron requires time ≥12:30 and <12:30, so allocation never runs; `digestYmdFor` also selects the next working day at that instant. The new test explicitly asserts the wrong acceptance.  
   **Fix:** Require a gap strictly greater than 30 minutes, or consistently change the exclusive cutoff. Update the boundary test.

3. **Major — F4: completion/review restarts the application clocks.** [ledger.ts:136](D:/نهائي/cveeezDash-main/src/lib/sanad/alloc/ledger.ts:136), [sanad-emu-alloc.test.ts:365](D:/نهائي/cveeezDash-main/src/lib/__tests__/sanad-emu-alloc.test.ts:365)  
   Authorise on day 0, record an ambiguous result, then resolve it as sent on day 31. Consumption overwrites the employer entry’s `atMs` and `applied.lastAtMs` with day 31: with a role cap of one, a fresh vacancy remains blocked until day 61 even though the application is already outside the actual 30-day window. The reapply window is similarly extended; the new test endorses moving the timestamp at completion.  
   **Fix:** Preserve `authorisedAtMs` for email application timestamps when consuming or resolving review, including `lastAtMs`; adjust the test accordingly.

4. **Major — new: provisional capacity causes an irreversible release.** [ledger.ts:116](D:/نهائي/cveeezDash-main/src/lib/sanad/alloc/ledger.ts:116), [sanad-emu-alloc.test.ts:337](D:/نهائي/cveeezDash-main/src/lib/__tests__/sanad-emu-alloc.test.ts:337)  
   Reserve A and B while `perVacancy=3`, lower it to one, authorise A, then attempt B. B receives final `over_cap`. If A subsequently completes as `failed_definite`, capacity is entirely free, but B can never be re-offered (`final_release`). No crash is necessary. The same final-release assumption appears in the new tests with authorised blockers.  
   **Fix:** Keep the refusal retryable while in-flight applications are responsible for the block; finalize it only when completed applications establish exhaustion.

5. **Major — new: a definite failure poisons the customer/inbox reapply fence.** [ledger.ts:315](D:/نهائي/cveeezDash-main/src/lib/sanad/alloc/ledger.ts:315), [ledger.ts:338](D:/نهائي/cveeezDash-main/src/lib/sanad/alloc/ledger.ts:338)  
   Reserve two distinct employer identities sharing an inbox for one customer. Authorise A, then complete A as `failed_definite`. Its slots are released, but its inbox customer timestamp remains; B is refused as `customer_inbox_reapply` and permanently released as `vacancy_changed`, despite no application reaching that inbox.  
   **Fix:** Track the pending inbox claim by application identity and clear that claim on definite failure; retain it for successful or unresolved sends.

6. **Minor — F1: test-kit delivery still ignores `includeTest`.** [ledger.ts:370](D:/نهائي/cveeezDash-main/src/lib/sanad/alloc/ledger.ts:370)  
   Reserve a test kit while `includeTest=true`, disable it, then deliver using the correct application ID. Delivery still completes, whereas email dispatch defers with `test_excluded`.  
   **Fix:** Apply the same test-exclusion check before kit consumption, preserving the reservation while disabled.

The two pure allocation suites passed; targeted in-memory reproductions confirmed these sequences. No read-after-write or valid-version callback regression was found. No files were edited or emulator started.

**Verdict: changes required—four incomplete fixes and two new correctness regressions remain.**