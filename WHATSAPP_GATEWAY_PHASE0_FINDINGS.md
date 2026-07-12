# WAHA Gateway — Phase 0 Verified Findings (real capture, not docs)

> **Captured live on Jul-11-2026** from a real WAHA deployment (Contabo VPS `169.58.4.4`, WAHA **2026.6.2 Core**, engine **WEBJS**, Chromium) with a real linked WhatsApp number (`201029010778@c.us`, pushName "Company Accounts") and real inbound text/image/document/voice messages. These facts **override doc-derived assumptions** in `WHATSAPP_GATEWAY_PLAN.md`. Companion to that plan.

---

## 0) The one that blocked everything: `--shm-size`
- **WEBJS Chromium crashes with `Error: Attempted to use detached Frame` unless `/dev/shm` is enlarged.** Docker default `/dev/shm` = 64 MB → QR/pairing never completes, `request-code` 500s. **Fix (mandatory): run with `--shm-size=2g`** (or `--ipc=host`). After this, pairing worked first try. → **Phase 1 deploy MUST set `--shm-size` (compose: `shm_size: 2gb`).**
- Deploy that worked: `docker run -d --name waha --restart always --shm-size=2g -p 3000:3000 -e WAHA_API_KEY=... -e WHATSAPP_DEFAULT_ENGINE=WEBJS -e WAHA_LOCAL_STORE_BASE_DIR=/app/.sessions -e WHATSAPP_FILES_LIFETIME=0 -e WAHA_MEDIA_STORAGE=LOCAL -e WHATSAPP_FILES_FOLDER=/app/.media -v /opt/waha/sessions:/app/.sessions -v /opt/waha/media:/app/.media devlikeapro/waha:latest`

## 1) Auth / linking
- Lifecycle: `STARTING → SCAN_QR_CODE → WORKING` (`FAILED` on error).
- **Pairing code beats QR.** `POST /api/{session}/auth/request-code {phoneNumber}` → `{"code":"HA23-46Q4"}` linked reliably; QR scanning kept not completing (partly the shm bug, partly WhatsApp "try later" throttle after repeated attempts). **Phase 1 admin UI: offer pairing-code as primary, QR as fallback.**
- On WORKING: `GET /api/sessions/{s}` → `me.id = "201029010778@c.us"`, `me.pushName`. **Number↔session = `me.id` stripped of `@c.us`.**
- ⚠️ On link, WhatsApp floods **~47 `e2e_notification` message events** (encryption setup). One-time burst. **They exhausted the free webhook.site 50-req cap.** → don't rely on webhook.site for capture at scale; and **Phase 1 MUST skip `_data.Type === 'e2e_notification'`** (and `call_log`).

## 2) Webhook envelope (every event)
```json
{ "id":"evt_01kwd...","timestamp":1782854914034, "event":"session.status|message|message.ack",
  "session":"pilot", "metadata":{"label":"pilot","brandId":"cveeez"},
  "me":{"id":"201029010778@c.us","pushName":"..."} , "payload":{...},
  "engine":"WEBJS", "environment":{"version":"2026.6.2","engine":"WEBJS","tier":"CORE","browser":"/usr/bin/chromium"} }
```
- `session` (which of our numbers) + `metadata` (our `brandId`,`label`) **round-trip on every event** → use them, no lookup table needed.

## 3) HMAC (verified headers)
When per-session `config.webhooks[].hmac.key` is set, WAHA sends:
- `x-webhook-hmac` = **SHA512 HMAC of the raw body** · `x-webhook-hmac-algorithm: sha512` · `x-webhook-timestamp` (ms) · `x-webhook-request-id`.
- The `session` is in the **body**, not a header → a **single global hmac key** avoids the "need secret before knowing session" problem (confirmed; still §0.5/ب-8). Verify over **raw bytes** before parse.

## 4) `session.status` payload
```json
{"name":"pilot","status":"WORKING","statuses":[{"status":"STARTING","timestamp":...},{"status":"WORKING","timestamp":...}]}
```

## 5) Message payload (REAL shapes, per type)
Common: `{ id, timestamp(SECONDS), from, to, body, fromMe, hasMedia, media:{url,filename,mimetype}, ack, ackName, _data:{...} }`. id = `false_<jid>_<HEX>` (inbound) / `true_<jid>_<HEX>` (outbound). **`timestamp` is in SECONDS → ×1000.**

| type (`_data.Type`) | body | media.mimetype | notes |
|---|---|---|---|
| `chat` (text) | `"تجربة ١٢٣"` | — | hasMedia=false |
| `image` | "" (or caption) | `image/jpeg` | hasMedia=true |
| `document` | filename (`images (6).jpg`) | `image/jpeg` | `media.filename` set |
| `ptt` (voice) | "" | `audio/ogg; codecs=opus` | `_data.waveform` + `_data.duration` |
| `e2e_notification`, `call_log` | "" | — | **SKIP (system noise)** |

## 6) ⚠️⚠️ @lid — the biggest finding (updates the plan)
- On WEBJS 2026.6.2, inbound `from` is **often `<n>@lid`** (LID), e.g. `42030633893910@lid` — **NOT** `@c.us`. Some contacts still arrive `@c.us` (e.g. `201032110207@c.us`). WhatsApp is migrating everyone to LID. **`to` = our number `@c.us`.**
- The message payload **does NOT contain the phone number** for @lid senders (no `remoteJidAlt` — the research's assumed fallback is WRONG for WEBJS).
- **Resolve via WAHA's built-in LID API (clean, definitive):**
  - `GET /api/{session}/lids/{lid}` → `{"lid":"42030633893910@lid","pn":"201032110207@c.us"}`
  - `GET /api/{session}/lids/count` → `1752` (mappings cached on this account)
  - `GET /api/{session}/lids?limit=N` → `[{lid,pn},...]` (bulk)
  - `GET /api/contacts?contactId=<id>` → resolves too + `name,pushname,isBusiness,verifiedName,isMyContact,businessProfile`
- **Phase 1 canonical-phone rule:** `if from endsWith @lid → phone = stripCus( GET /lids/{from}.pn )` (cache it — 1 call per new lid); `else phone = stripCus(from)`. Never persist a raw `@lid` as clientPhone. (This replaces plan §0.5/ب-5 & ب-9 `remoteJidAlt`/quarantine approach with the lids API.)

## 7) Media handling (updates plan)
- `media.url` is built from `WAHA_BASE_URL`; unset → **`http://localhost:3000/api/files/...`** (NOT externally reachable). Two fixes for Phase 1:
  1. Set `WAHA_BASE_URL=https://<gateway-public-url>` so `media.url` is directly fetchable, **or**
  2. **Download server-side** via `GET /api/files/{session}/{messageId}.{ext}` + `X-Api-Key` — **confirmed working** (image → 200 image/jpeg 72369 B; voice → 200 audio/ogg 8564 B). Re-host into R2 (`storedMediaUrl`) at ingest. `WHATSAPP_FILES_LIFETIME=0` keeps files (no 180s expiry).
- The existing `uploadInboundMedia` (Meta `mediaId`) does NOT apply → build `uploadWahaInboundMedia` that pulls the WAHA file URL/API. (Confirms plan §0.5/ب-6.)

## 8) Endpoints exercised (all with `X-Api-Key` header)
`GET /ping` · `GET /api/server/version` · `GET/POST /api/sessions[?all=true]` · `POST /api/sessions/{s}/... ` · `GET /api/{s}/auth/qr?format=image` (Accept: application/json → base64) · `POST /api/{s}/auth/request-code {phoneNumber}` · `GET /api/{s}/chats/overview?limit=N` · `GET /api/{s}/chats/{chatId}/messages?limit=N&downloadMedia=true` · `GET /api/{s}/lids/{lid}` · `GET /api/{s}/lids/count` · `GET /api/contacts?contactId=<id>` · `GET /api/files/{s}/{id}.{ext}`.

## 9) Net effect on Phase 1 mapper
```
skip if payload._data.Type in {e2e_notification, call_log} or payload.fromMe
channelNumberId = envelope.session ; brandId = envelope.metadata.brandId
customerJid = payload.from
phone = customerJid.endsWith('@lid') ? strip( GET /lids/{customerJid}.pn ) : strip(customerJid)   // cache lid→pn
conversationId = `${session}__${phone}` ; providerMessageId = payload.id ; dedupKey = `waha:${session}:${payload.id}`  (docRef.create())
timestamp = payload.timestamp * 1000
type: chat→text, image→image, document→document, ptt→audio ; media via GET /api/files/{session}/{id}.{ext} → R2
verify HMAC-SHA512(rawBody) vs x-webhook-hmac (single global key)
```

## 10) Send path + extra facts (from a live outbound test)
- **Send works:** `POST /api/sendText {session, chatId:"<phone>@c.us", text}` → 200, returns the full message object. **Send with `@c.us`; WAHA resolves it to the contact's `@lid` internally** (response `to` came back `42030633893910@lid`). So Phase 2 send = plain phone `@c.us`, no need to pre-resolve to @lid.
- **`message` webhook event = INBOUND only.** Outbound sent messages do NOT fire `message` (they use `message.any`/`message.create`); delivery/read status uses `message.ack`. → Phase 1 (inbound display) subscribes `message`; the mapper can assume inbound (but still guard `payload.fromMe` just in case).
- Message object (same shape in API + webhook `payload` + send response) top-level: `{id, ack, ackName, hasMedia, body, type, timestamp(sec), from, to, deviceType, isForwarded, forwardingScore, isStatus, isStarred, fromMe, hasQuotedMsg, hasReaction, vCards, mentionedIds, groupMentions, isGif, links, media?, _data}`.
  - **`isStatus:true` = a WhatsApp Status/broadcast → SKIP** (don't make a conversation). Also skip `from`/`to` ending `@g.us` (groups) for the 1:1 inbox, and `@newsletter`/`@broadcast`.
  - Our own number's outbound `from` = **our own `@lid`** (e.g. `234308132466734@lid`) — `me.id` is `@c.us` but message `from` when we send is our `@lid`. Don't treat our own lid as a customer.
- **Not directly re-verified (do on first real Phase-1 webhook):** the exact INBOUND `message` webhook envelope (only `session.status` webhooks were seen live; the message *payload* shape is confirmed via API + send-response, and WAHA's envelope is uniform, so high-confidence — but log the first live inbound webhook to be 100%). `message.ack` shape not captured (recipient offline) — Phase 2 concern.

---
**Pilot still live:** WAHA on `169.58.4.4:3000`, session `pilot` = WORKING (test number `201029010778`, our-own-lid `234308132466734@lid`). Costs ~€5/mo. `POST /api/sessions/pilot/logout` to unlink anytime.
