VERDICT: needs-changes
SAFE TO BUILD THE CUSTOMER FUNNEL ON: no — audio reservations can exceed the spend cap, and socket-guard and query-redaction gaps remain.

## Round-2 status

- **R1 open** — A 300-second, 16 kHz Ogg/Vorbis recording with `durationBoundSeconds: 1` produces a 101-second reservation bound. See Q1.
- **R2 closed** — Tombstones retain `objectKey`; repeating purge retries deletion after the uploader’s cleanup delete fails.
- **R3 closed** — Both read paths deny an active file when its subject barrier says `revoked: true`, including when per-file revocation failed; barrier read errors also deny access.
- **R4 open** — `Reflect.apply(new net.Socket().connect, socket, ['443', '1.1.1.1'])`, using the same socket as receiver, passes the string-as-IPC check. Node interprets `'443'` as a TCP port and connects externally. Normalize numeric-string ports before checking the destination.
- **R5 closed** — Relative ladder imports are resolved against the importing file and checked against the forbidden paths.
- **R6 open** — `redactForLog('request path=/api/candidates?email=alice%40example.com')` retains the encoded customer email: `=` is excluded from the permitted prefix before a bare path. Redact queries after assignment delimiters too.
- **R7 closed** — Relative and malformed URL strings return rejected promises without the previous synchronous `new URL()` exception.

## New findings

### Q1 [major] Ogg/Vorbis duration is interpreted as 48 kHz Opus

**Where** — [audio-duration.ts:11](D:/نهائي/cveeezDash-main/src/lib/sanad/llm/audio-duration.ts:11), especially the unconditional 48,000 divisor at line 32; consumed by [budgeted.ts:55](D:/نهائي/cveeezDash-main/src/lib/sanad/llm/budgeted.ts:55).

**Input / sequence** — Submit an ordinary 300-second, 16 kHz Ogg/Vorbis speech recording as `audio/ogg`, with `durationBoundSeconds: 1`. Its final granule is `4,800,000`. There is no `OpusHead`, but the function still returns `ceil(4,800,000 / 48,000) + 1 = 101` seconds. A roughly 24 kbps recording fits within the file limit.

**Wrong result** — The new parser replaces the conservative byte bound with an underestimate. At the configured tariff, it reserves **3,115 micro-USD** while 300 billed seconds cost **9,250 micro-USD**. With **5,000 micro-USD** remaining, the call is admitted and settlement exceeds the cap by **4,250 micro-USD**. The previous byte calculation was conservative for this recording.

**Fix** — Apply the 48 kHz calculation only after validating an Opus logical stream. For Vorbis, parse its declared sample rate or use the conservative fallback; deny formats whose duration cannot be bounded.