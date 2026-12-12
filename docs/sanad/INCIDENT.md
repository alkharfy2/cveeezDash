# Sanad suspected data breach — incident runbook

## 1. First hour
- Record incident ID, discoverer, discovery time in **Africa/Cairo with UTC offset**, matching UTC time, suspected start/end, symptoms and evidence location. Keep an action timeline with actor and time; distinguish facts from unknowns.
- Tell incident lead: **«OWNER TO FILL: name/phone»**; VPS operator: **«OWNER TO FILL: name/phone»**; legal counsel: **«OWNER TO FILL: name/phone»**. Record acknowledgement and next update time. Use a restricted incident record, without credentials or unnecessary customer data.
- Contain promptly, preserve evidence in parallel, and start the notification tracker below. Owner must assign these contacts before the pilot; this document does not assign people.

## 2. Contain Sanad
- Admin: open **«أمان سند»** (`/dashboard/sanad/safety`), choose **«وقّف سند كله دلوقتي»**, then refresh and confirm **«سند موقوف دلوقتي»**. This sets `killed: true` on Firestore document `sanad_config/runtime`, with a `sanad_config_audit` record. Both slots check the runtime kill before transport; an already in-flight send cannot be recalled. Preserve the before/after state. Source: [safety page](../../src/app/dashboard/sanad/safety/page.tsx), [kill implementation](../../src/lib/sanad/safety/kill.ts).
- VPS operator: set `SANAD_KILL=true` in `/opt/cveeez-dash/.env`, then apply the documented blue/green rollout command below. Verify rollout health and the server-kill badge in «أمان سند». If rollout fails, retain the runtime kill and escalate. Do not change `SANAD_ENABLED` or `SANAD_DRY_RUN` as a substitute.

```bash
bash /opt/cveeez-dash/rollout.sh cveeezdash:latest
```

Command source: [VPS README, blue/green deployment](../../deploy/vps/README.md). This contains Sanad; it does not isolate the host or stop the shared WhatsApp session.

## 3. Contain number 99 separately
**Stopping 99 also stops sales on 99.** Incident lead records that impact and tells the sales owner. Identify 99 in **«أرقام وبراندات البوابة»** (`/dashboard/whatsapp/numbers`); cross-check its session ID (`gw_cveeez_9b887060` in [data inventory](DATA_INVENTORY.md)) before any action.

**Unverified stop procedure:** no non-destructive session-stop control or WAHA session-stop command was verified in the dashboard code or deployment docs. VPS operator must confirm the deployed WAHA session-specific stop procedure, record the exact action, stop only 99, and verify it remains stopped. Do not substitute dashboard «حذف»: [the API](../../src/app/api/waha/sessions/route.ts) removes session configuration and records. Restarting the WAHA server is not containment; it auto-restores sessions. Keep Sanad killed while resolving this operational gap.

## 4. Preserve evidence
Copy relevant app-slot Docker logs, Caddy logs, `/var/log/cveeez-cron.log`, `/var/log/cveeez-alerts.log` and available WAHA logs before rotation; documented log-view commands are in the [VPS README](../../deploy/vps/README.md). Preserve relevant Firestore documents: `sanad_config/runtime`, `sanad_config_audit`, customer kills, conversations, consents, gateway work/outbox, mail attempts, alerts and affected gateway messages; include document IDs and timestamps. Preserve affected private objects/media and available backups securely. Record collector, collection time, source and access to each copy. **Do not delete or overwrite originals.** Purge and media expiry can continue despite containment: urgently have counsel and operations agree lawful evidence retention without silently suspending erasure obligations. Export/copy procedures are not verified here.

## 5. Assess data affected
Use [DATA_INVENTORY.md](DATA_INVENTORY.md) to record affected people/counts, fields, systems/providers, exposure period, access/exfiltration evidence and unknowns. Include CVs, private links, OAuth material, sales overlap, backups and applications already sent. Record protective measures and remaining risk; do not put tokens or raw customer files in the timeline.

## 6. Authority notification tracker
Start an **operational 72-hour clock from discovery**, including Cairo offset and UTC deadline. Counsel must validate applicability, trigger, deadline and required content under Egypt's PDPL executive regulation; the legal deadline is **not independently verified by repository evidence**. Authority/channel: **«to be confirmed by counsel»**. Do not wait for a complete investigation to seek counsel's decision.

| Milestone | Owner | Cairo time / deadline | Status / evidence |
|---|---|---|---|
| Discovery; discovery + 72 hours | Incident lead | OWNER TO FILL | Pending |
| Validate duty, authority, channel and content | Counsel | OWNER TO FILL | Pending |
| Decide / submit initial notice; retain receipt | Owner + counsel | OWNER TO FILL | Pending |
| Follow-up facts / next update | Incident lead + counsel | OWNER TO FILL | Pending |

## 7. Customer notification draft
**«OWNER TO FILL: counsel-approved Egyptian Arabic draft, audience, channel, sender and timing»**. Cover what happened/when, affected data, containment, practical customer steps and a contact. Owner approves the final text; record delivery evidence. No customer message is authorized by this runbook alone.

## 8. Recovery and post-mortem
Lead, operator and counsel record recovery approval after fixing the cause, securing affected access and reviewing pending sends. Verify safely with fakes/loopback; do not send test messages to customers. Restore 99 deliberately with sales coordination; lift runtime and environment kills only after reviewing queued work and unchanged dry-run safeguards. Monitor and record recovery time. Schedule a post-mortem with cause, impact, timeline and assigned corrective actions. **Tabletop pending:** named operators and counsel must walk through kills, 99 containment, evidence collection and notification timing, recording date, attendees and gaps before pilot entry.


## Owner entries required before wider launch

Record the evidence in a restricted incident record; link its completion status here without publishing personal contacts or customer wording that has not been approved. These entries are intentionally empty. Number 99 remains shared with sales (#30); the pilot exceptions in #46 and #15 remain in force. The Article-43 entry records counsel's disposition, not a legal conclusion supplied by this runbook.

During a reach-out restriction, sales AI replies continue and outreach stays held (owner decision, Dec 12).

- [ ] Named incident lead and restricted contact record — **OWNER:**
- [ ] Named VPS operator and restricted contact record — **OWNER:**
- [ ] Named counsel and restricted contact record — **OWNER:**
- [ ] Verified deployed procedure to stop only line 99, including verification and sales impact — **OWNER:**
- [ ] Notification authority and channel — **OWNER:**
- [ ] Approved customer wording and approval evidence — **OWNER:**
- [ ] Recorded tabletop: date, attendees, results and remaining gaps — **OWNER:**
- [ ] Dated counsel disposition of the Article-43 question and evidence location — **OWNER:**
