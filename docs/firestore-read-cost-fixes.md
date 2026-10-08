# Firestore read-cost repairs

## Behavior

- Ownership handoff filters unread conversations to the last 24 hours in Firestore, before downloading documents. The date-leading index also avoids scanning old unread counters. Purchaser locking and coverage rules remain in place.
- Presence sweeps only read online/away records that need a transition. The offline and away windows are disjoint.
- The live moderator board shares server listeners for the current Cairo day's activities and presence. A warm process reads the initial result once, then applies changed/deleted documents, including late-arriving activities. Its API response refreshes every minute. Listeners close after ten minutes without viewers.
- Tasks and clients use authenticated, server-filtered pages. Shared task listeners preserve arbitrary text search, full-result financial summaries and exports without downloading every task/customer to each browser. The first request on a cold/idle process still reads the matching dataset. List pages refresh while visible every minute; explicit refresh and mutation refresh are available.
- Scoped task conversations load the newest 100 messages initially, then request changes using server `updatedAt` and Firestore read-time cursors. Message creation, receipts, media and transcription writes stamp `updatedAt`. Hidden/closed panels pause polling. Five-minute reconciliation retains compatibility with legacy writes/deletions; an overflowing delta resets the newest-100 window.
- The AI bot-message counter uses an aggregation instead of downloading its reply history.
- The backup cron maintains a managed daily backup schedule with at least 30-day retention. It retains the existing export until a completed, fresh backup of the current database and sufficient retention is verified. Missing permissions or stale backups keep the export fallback and report warnings. Existing longer-retention and weekly schedules are preserved.

## Production rollout

1. Publish the four new indexes before the application update:

   ```powershell
   firebase deploy --only firestore:indexes --project cveeezdashfinal --non-interactive
   ```

   Wait until the indexes are ready in Firestore. The new handoff query intentionally does not fall back to downloading the archive. Message delta queries retain a compatibility fallback while their indexes are unavailable.

2. Deploy the application through the repository's existing deployment workflow. Code edits and local tests do not change the running production version.

3. For managed backups, the existing server service account needs `roles/datastore.backupSchedulesAdmin` and `roles/datastore.backupsViewer` in addition to its current database metadata/read and export access. The cron never grants IAM permissions. Until that access is configured and a valid managed backup completes, billable exports continue so recovery coverage is retained. Check the cron's `mode`, `backup_snapshot_time`, and `warnings`.

Managed backups incur backup-storage/restore charges. Export operations incur document reads that do not appear in the Firestore Usage dashboard. See [managed backups](https://docs.cloud.google.com/firestore/native/docs/backups) and [export/import billing](https://firebase.google.com/docs/firestore/manage-data/export-import).

## Verification

Run `npm test` and `npm run typecheck`. Compare Billing Reports by SKU and Firestore Usage for comparable days after rollout. Actual savings depend on traffic, matching conversation counts, connected viewers, server-process restarts and backup permissions; no fixed bill reduction is assumed.

Local validation on 2026-10-05: all 27 test suites passed; the final task-list changes passed 13 focused checks; TypeScript and the complete production build passed. The first build ran out of local memory during page generation; the retry used one worker without changing application configuration:

```powershell
$env:NODE_ENV='production'
$env:CIRCLE_NODE_TOTAL='2'
node node_modules/next/dist/bin/next build
```

No production deployment, index publication or IAM changes were made during this repair.
