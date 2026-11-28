# R2 key rotation and history scrub — owner only

This is an owner-executed checklist, not authorization for an agent to change production or rewrite history. **Rotate first. Scrubbing history alone does not protect a leaked key.** Never include, print, quote, log, or paste credential values into commands, tickets, screenshots, or this document.

`fix-r2-env.ps1` was present in commit `ede2257` and deleted in `e7c41f3`. Do not open its contents. [DECISIONS.md](DECISIONS.md), decision #51, records that the historical key matched production on 2026-11-23; current validity is unverified. The owner must coordinate rotation before the first real Sanad customer (Phase L), and decide whether to scrub before Phase L or schedule the scrub separately. If neither can be scheduled, postpone Phase L.

## Inventory (names only)

| Environment variable names | Code that reads them |
|---|---|
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | `src/lib/r2.ts`; fallback credentials in `src/lib/sanad/storage/r2-private.ts` |
| `SANAD_R2_ACCESS_KEY_ID`, `SANAD_R2_SECRET_ACCESS_KEY` | Preferred private-storage credentials in `src/lib/sanad/storage/r2-private.ts` |
| `R2_ACCOUNT_ID`, `R2_S3_ENDPOINT`, `R2_BUCKET_NAME` | `src/lib/r2.ts`; private storage uses the account/endpoint as fallbacks and bucket name for separation checks |
| `SANAD_R2_BUCKET`, `SANAD_R2_S3_ENDPOINT` | `src/lib/sanad/storage/r2-private.ts` |
| `NEXT_PUBLIC_R2_PUBLIC_URL` | `src/lib/r2.ts`; also read directly by `src/lib/cv-v2/render/primitives.tsx` |

The first two rows hold credentials; the remaining rows are account, endpoint, bucket, and public URL configuration. `R2_BUCKET` and `R2_PUBLIC_URL` are exported code constants, not environment variable names. `src/app/api/whatsapp/debug-media/route.ts` also inspects the shared R2 environment configuration; do not capture its credential diagnostics during this work.

The shared client serves dashboard uploads and media reads across profile/upload, media-library, Messenger, WhatsApp, WAHA, MCP media tools, and CV workflows. Inventory all shared consumers before revoking anything; Sanad may use the shared fallback even when separate credentials were intended.

Locations to update, without recording values:

- VPS `/opt/cveeez-dash/.env`, as documented in [deploy/vps/README.md](../../deploy/vps/README.md). Account for both blue/green slots, `cveeez-dash-a` and `cveeez-dash-b`, and their future restarts.
- Owner-managed local `.env` and `.env.local`, plus any other local environment files used by developers or deployment tooling. Inventory file names only; do not inspect or copy contents into the review.
- Any approved secret stores or other services discovered to use the same credentials. Record consumer names and completion status only.

## Rotate before scrubbing

1. [ ] Owner inventories shared and Sanad consumers and selects a maintenance/rollout window. In Cloudflare R2, create replacement token(s) with least privilege: only required buckets and object operations. Shared uploads/reads and Sanad private put/get/delete must keep working; separate credentials where appropriate.
2. [ ] Make a dated, access-restricted backup of the VPS `.env` in an approved secret location outside Git, then update the credential variables through the owner's secure secret workflow. Update approved stores and local environments too. Treat backups as secrets; remove obsolete copies under the owner's retention policy after success. Never restore revoked credentials during rollback.
3. [ ] Roll out using the procedure in the VPS README (`bash /opt/cveeez-dash/rollout.sh cveeezdash:latest` for the same image after an environment change). Confirm the active slot uses the replacement credentials. Ensure both blue/green slots are recreated from the updated `.env` before serving traffic; no running or future slot may retain the old pair. Repeat the documented rollout as needed to cover both slots.
4. [ ] Verify uploads and reads through the dashboard using an owner-controlled harmless file, including reading an existing object. Verify private Sanad storage with an owner-controlled object if configured, including required deletion. Use storage-only flows; do not send WhatsApp messages or emails. Record time, consumer, and pass/fail only, without sensitive URLs or object contents.
5. [ ] Revoke the old token in Cloudflare only after replacement access works for all consumers. Using a secure owner-controlled client, verify an authenticated R2 operation with the old credentials is rejected and the same operation with the new credentials succeeds. A public URL read does not prove credential rejection. Do not expose credentials through shell history or diagnostic output.
6. [ ] Review available R2 access/audit logs for unexpected operations, sources, and activity from the exposure period through revocation. Record findings without credentials or customer data; investigate anomalies. If historical logging was unavailable, record that coverage gap rather than assuming no misuse.

Do not change `SANAD_ENABLED`, `SANAD_DRY_RUN`, or `SANAD_KILL` semantics during this procedure.

## Sanad link-signing key rotation

`SANAD_FILE_LINK_KEY` signs private-file, status and Gmail-connect links and derives Gmail OAuth PKCE verifiers. Routine rotation must preserve old links and in-flight OAuth; no phone-pseudonym migration is needed.

1. [ ] Generate a fresh, base64-encoded key of at least 32 random bytes and a new, unique `SANAD_FILE_LINK_KEY_ID` (1–64 letters, digits, `_` or `-`). Only one previous key is supported: finish any existing overlap before replacing it.
2. [ ] First stage the new key/ID as `SANAD_FILE_LINK_KEY_PREV` / `SANAD_FILE_LINK_KEY_PREV_ID` on both blue/green slots while keeping the old current pair. Recreate both slots through the documented VPS rollout so each can verify the new key before either starts issuing with it.
3. [ ] Set the new pair as `SANAD_FILE_LINK_KEY` / `SANAD_FILE_LINK_KEY_ID`, and the old pair as `SANAD_FILE_LINK_KEY_PREV` / `SANAD_FILE_LINK_KEY_PREV_ID`. Roll out to both slots and update their restart environment. Record when the last slot stopped issuing with the old key. Retain the old pair for **at least seven full days after that time** (status links last seven days), and until old-key Gmail OAuth flows have completed or expired; PKCE uses the recorded key ID. Do not roll back to old-key issuance without restarting the overlap clock.
4. [ ] After the overlap, remove the previous pair from the deployment environment and recreate both slots. Record key IDs, rollout times and retirement only; never key values or bearer URLs.

**Compromise:** do not preserve a compromised key for routine overlap. Replace the current pair and remove compromised current/previous keys from both slots and their restart environment immediately. This deliberately invalidates affected links and in-flight OAuth; users must request fresh links and restart Gmail connection where needed.

## Dispose of bootstrap source secrets

Before running [bootstrap-secrets.ps1](../../deploy/vps/bootstrap-secrets.ps1), restrict the caller-supplied `.env.production.local` (or custom `-EnvSource`) to the provisioning owner using local file permissions/ACLs, outside Git and shared/synced folders. The script consumes this source and removes its temporary upload copy in `finally`; it does not delete the caller-owned source.

After successful bootstrap and verification of the approved secret handoff, delete the local `.env.production.local` (or custom source) and any redundant transfer copies. Keep recovery secrets only in the approved restricted secret store. Moving provisioning from root to a restricted account is separate infrastructure work.

## Coordinate history scrubbing separately

History rewriting is disruptive and requires an owner-approved window. It rewrites every commit hash after `ede2257` on affected history, including the affected commit itself. Coordinate contributors, CI, open PRs, all branches/tags, other remote refs, forks, worktrees, and cached artifacts before proceeding.

1. [ ] Complete rotation and old-credential rejection checks first. Freeze pushes and agree on recovery arrangements that cannot reintroduce the compromised history.
2. [ ] In a **fresh mirror clone**, outside this implementation worktree, run:

   ```sh
   git filter-repo --path fix-r2-env.ps1 --invert-paths
   ```

3. [ ] Verify the path is absent from every rewritten branch and tag without displaying file contents or credentials. Coordinate removal of other remote refs and fork copies retaining the affected history. Confirm the intended remote before publishing; `git filter-repo` may remove its configuration.
4. [ ] With the owner's coordinated authorization, force-push all rewritten branches and tags. Arrange any required protection changes with the repository administrator, then restore protections. Verify remote branch/tag history no longer contains the path without displaying its contents.
5. [ ] Every worktree/clone must be replaced by a fresh clone of the rewritten repository. Preserve needed uncommitted work securely without retaining or pushing the old history. Coordinate fork owners and CI caches so an old clone cannot restore affected refs.
6. [ ] Ask GitHub Support to purge cached views and retained references for the affected history, identifying `fix-r2-env.ps1` and commits `ede2257` / `e7c41f3` without supplying credential values. Track remaining fork, PR-ref, and artifact cleanup with the owner.
7. [ ] Record completion dates and owner verification results for rotation, revocation, access-log review, and scrub separately. Do not claim exposure is resolved by file deletion or history rewriting alone.

No automated tests apply to this documentation change. Replacement-access and old-credential rejection checks are performed by the owner, not by repository tests or the implementer.
