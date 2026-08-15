/**
 * CV editor analytics — DASHBOARD STUB.
 *
 * Upstream this forwards editor events to PostHog and the Meta Pixel, which is
 * how a consumer product learns which AI tool converts. The dashboard is an
 * internal ops tool: there is no funnel to optimise, the "users" are eight
 * employees, and neither PostHog nor the Pixel is wired here.
 *
 * Kept as a real module rather than deleted so the editor's ten `trackAi(...)`
 * call sites survive the port unedited — the same reasoning as the entitlement
 * shim. Swapping this for a real implementation later is one file.
 */

export type CvV2AIEvent = string;

export function trackAi(_event: CvV2AIEvent, _props?: Record<string, unknown>): void {
  /* no-op — see the file header */
}
