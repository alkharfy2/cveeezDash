// Canonical phone normalization + id helpers for the WAHA gateway.
//
// Phase-0-verified rules (see WHATSAPP_GATEWAY_PHASE0_FINDINGS.md):
//  - @lid is NOT a phone. On WEBJS the inbound `from` is OFTEN `<n>@lid`; the real
//    number is resolved via `GET /api/{session}/lids/{lid}` → `{pn}` (see gateway/waha-client.ts),
//    with a persistent cache. This normalizer therefore REJECTS @lid (returns null) so a raw
//    lid can never be persisted as a customer phone (adversarial fix §0.5/ب-9 + Phase-0 review H2).
//  - ONE normalizer applied to BOTH the resolved `from` and the conversation id, so the same
//    customer arriving as "+20..", "20..", "20..@c.us" never splits into 2 threads (§0.5/ب-5).

/**
 * Strip a real WhatsApp phone JID to a canonical digits-only E.164-without-plus form.
 * Handles: "+201001234567", "201001234567", "201001234567@c.us", "201001234567@s.whatsapp.net".
 * REJECTS (returns null): `@lid` (must be resolved first), group `@g.us`, `@newsletter`,
 * `@broadcast`, and anything that isn't 10–15 digits. Callers must quarantine + alert on null,
 * never silently drop.
 */
export function normalizePhoneForConversationId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = String(raw);
  // @lid / group / newsletter / broadcast are NOT phones — reject up-front.
  if (isLidJid(s) || s.includes('@g.us') || s.includes('@newsletter') || s.includes('@broadcast')) {
    return null;
  }
  const beforeAt = s.split('@')[0].trim();
  const digits = beforeAt.replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) return null;
  return digits;
}

/** True if the JID is a "linked id" (@lid) — NOT a real phone; must be resolved via the lids API. */
export function isLidJid(raw: string | null | undefined): boolean {
  return typeof raw === 'string' && raw.includes('@lid');
}

/** True for JIDs that must NOT become a 1:1 customer conversation (groups/status/newsletter). */
export function isNonCustomerJid(raw: string | null | undefined): boolean {
  if (typeof raw !== 'string') return true;
  return (
    raw.includes('@g.us') ||
    raw.includes('@newsletter') ||
    raw.includes('@broadcast') ||
    raw === 'status@broadcast'
  );
}

/** Gateway conversation doc id: namespaced per session so the same customer on two of
 *  our numbers does not collide (§7.3). Takes the RESOLVED normalized phone. */
export function buildGatewayConversationId(sessionName: string, normalizedPhone: string): string {
  return `${sessionName}__${normalizedPhone}`;
}

/**
 * أرقام الـ@lid المجرّدة (`"202086985822288@lid"` → `"202086985822288"`).
 * بترجع `null` لأي حاجة مش lid — فمستحيل رقم تليفون يعدّي من هنا بالغلط.
 */
export function lidDigits(raw: string | null | undefined): string | null {
  if (!isLidJid(raw)) return null;
  const digits = String(raw).split('@')[0].replace(/\D/g, '');
  return digits.length >= 6 ? digits : null;
}

/**
 * مفتاح محادثة على **عنوان lid** بدل رقم.
 *
 * ── ليه ده موجود (6 سبتمبر 2026) ────────────────────────────────────────────
 * النموذج الأصلي كان: أي `@lid` يتحوّل لرقم عن طريق `/lids/{lid}` بتاع WAHA،
 * واللي ما يتحوّلش يروح للحجر الصحي. الافتراض ده وقع في الإنتاج: واتساب حوّل
 * العنونة لـLID، و**399 من كل 400 محادثة** على أرقام البوابة بقت `@lid`، و WAHA
 * بيرد `HTTP 200 {"pn": null}` — يعني الـendpoint شغال بس الرقم نفسه مش متاح.
 * النتيجة كانت 19 رسالة من 9 عملاء (من ضمنهم «لية مش بتردوا على الرسايل»
 * و«هيكلفني كام») متحجّرة ومحدش شافها ولا اتنبّه ليها.
 *
 * فالمحادثة بقت بتتفتح على الـlid نفسه لما الرقم مش متاح. العميل بيبان في
 * الإنبوكس باسمه الظاهر على واتساب والمودريتور بيرد عادي — الرد بيروح على نفس
 * الـlid (`toWahaChatId` بتعدّيه زي ما هو).
 *
 * ⚠️ البادئة `lid_` **مقصودة**: أرقام التليفون بتتخزّن أرقام مجرّدة، فالبادئة
 * بتخلي المفتاحين ما يتلخبطوش أبدًا، وبتخلي أي كود بيقرا الـid يعرف على طول إن
 * ده مش رقم. وده بيحافظ على قاعدة Phase-0 الأصلية: **lid عمره ما يتخزّن في خانة
 * رقم** (`clientPhone` بتفضل `null` هنا، والـlid بيتخزّن في `clientLid`).
 */
export function buildGatewayLidConversationId(sessionName: string, lid: string): string {
  return `${sessionName}__lid_${lidDigits(lid) ?? 'unknown'}`;
}

/** A gateway conversation id of either shape: `<session>__<phone digits>` or `<session>__lid_<digits>`. */
export function isGatewayConversationId(id: string): boolean {
  const sep = id.indexOf('__');
  return sep > 0 && /^(\d{10,15}|lid_\d{5,25})$/.test(id.slice(sep + 2));
}

/**
 * عنوان الإرسال لمحادثة بوابة: الرقم لو موجود، وإلا الـlid.
 *
 * نقطة واحدة عشان مسار النص ومسار الميديا ما يختلفوش — كانوا الاتنين بيقروا
 * `clientPhone` بس، فمحادثة الـlid كانت هترجّع 422 «conversation missing
 * session/phone» على كل رد، والمودريتور يشوف العميل في الإنبوكس ومايقدرش يرد عليه.
 */
export function gatewaySendAddress(
  conv: { clientPhone?: string | null; clientLid?: string | null } | null | undefined,
): string | null {
  const phone = normalizePhoneForConversationId(conv?.clientPhone);
  if (phone) return phone;
  return conv?.clientLid && isLidJid(conv.clientLid) ? conv.clientLid : null;
}

/** Idempotency key / message doc id (§8.3). Includes the source number so the same human
 *  texting two of our numbers is not collapsed. Write with docRef.create() (atomic). */
export function gatewayDedupKey(sessionName: string, providerMessageId: string): string {
  return `waha:${sessionName}:${providerMessageId}`;
}

/** WAHA chatId for sends: digits only + @c.us, no '+' / no leading '00'.
 *  Phase 0 verified: send with @c.us; WAHA resolves it to the contact's @lid internally.
 *
 *  ⚠️ وبيعدّي الـ`@lid` زي ما هو: محادثات الـlid (اللي WAHA مش عارف رقمها) مالهاش
 *  رقم أصلاً، فالإرسال لازم يروح على نفس العنوان اللي الرسالة جت منه. من غير
 *  السطر ده كان هيتبني `"<lid>@lid@c.us"` وكل رد على العملاء دول يفشل. */
export function toWahaChatId(normalizedPhoneOrLid: string): string {
  if (isLidJid(normalizedPhoneOrLid)) return normalizedPhoneOrLid;
  return `${normalizedPhoneOrLid}@c.us`;
}
