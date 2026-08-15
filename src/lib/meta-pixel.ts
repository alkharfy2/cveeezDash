/**
 * Meta Pixel — DASHBOARD STUB.
 *
 * Upstream the CV editor fires Pixel events so cveeez.net can attribute an
 * upgrade back to the ad that produced it. The dashboard has no ads, no
 * checkout and no visitors: its users are employees who are already inside a
 * paid order. Reporting an `InitiateCheckout` from here would pollute the real
 * ad account's conversion data with internal activity.
 *
 * (The dashboard does have Meta CAPI wiring for actual client purchases —
 * src/lib/meta-capi.ts — which is a different thing entirely: server-side,
 * about the CLIENT's purchase, and untouched by this stub.)
 *
 * Kept as a module so the editor's three call sites port unedited.
 */

export function trackCustomEvent(_name: string, _params?: Record<string, unknown>): void {
  /* no-op — see the file header */
}

export function trackInitiateCheckout(
  _items?: unknown,
  _value?: number,
  _currency?: string,
): void {
  /* no-op — see the file header */
}
