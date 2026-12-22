'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiFetch } from '@/lib/api-client';
import { dogfoodReasonText } from './sanad-reasons';
import type { SanadTrack } from '@/lib/sanad/tracks';

type Track = SanadTrack;
interface Plan { id: string; track: Track; labelAr: string; priceEgp: number | null; durationDays: number; returning: boolean; sellable: boolean }
interface Payment {
  id: string; amountEgp: number; provider: string | null; receivedAtMs: number;
  senderName: string | null; payerPhoneLast4: string | null; reference: string | null;
}
export interface SanadActivationSnapshot {
  payments: Payment[];
  eligible: boolean; reasonIfNot?: string; test: boolean; plans: Plan[];
  seats: Record<Track, { held: number; cap: number | null }> | null;
  subscription: { status: 'none' | 'active' | 'expired' | 'ended'; track: Track | null; planId: string | null; endsAtMs: number | null; test: boolean; awaitingFirstList?: boolean } | null;
  profileTrack: Track | null; waitlisted: boolean; pendingActivation: { activationId: string; status: string } | null;
  plansReason?: 'plans_config_invalid' | 'returning_not_eligible' | null;
  activationNotice?: 'approval_lapsed' | null;
}
const PAYMENT_METHODS = ['vodafone_cash', 'instapay', 'e_wallet', 'kashier', 'other'] as const;
const KNOWN_ERRORS = ['no_seat', 'price_unset', 'plan_unavailable', 'other_activation_pending', 'track_change', 'stopped',
  'returning_not_eligible', 'trial_used', 'plans_config_invalid', 'activation_needs_review', 'sale_mismatch', 'subscription_missing', 'subscription_changed', 'sale_failed', 'busy', 'payment_required',
  'payment_not_found', 'payment_voided', 'payment_already_linked', 'payment_amount_mismatch', 'payment_too_old', 'payment_unlinked', 'abandoned', 'approval_lapsed', 'test_mode_change', 'period_limit', 'terms_changed'];
// One formatter per language for the whole inbox (formatters are costly to build per render).
const RELATIVE = { en: new Intl.RelativeTimeFormat('en', { numeric: 'auto' }),
  ar: new Intl.RelativeTimeFormat('ar-EG-u-nu-latn', { numeric: 'auto' }) };
const DAY_MONTH = { ar: new Intl.DateTimeFormat('ar-EG-u-nu-latn', { day: 'numeric', month: 'numeric' }),
  en: new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'numeric' }) };
const newKey = () => crypto.randomUUID().replace(/-/g, '');
class ActivationApiError extends Error { constructor(code: string, public detail?: string) { super(code); } }

export function useSanadActivation(conversationId: string | undefined, channel: string, seq: number | undefined, hasSanad: boolean, session?: string) {
  const key = channel === 'gateway' ? conversationId : undefined;
  const fetchKey = `${key}:${session}:${seq ?? ''}:${hasSanad}`;
  const [state, setState] = useState<{ key: string; data: SanadActivationSnapshot } | null>(null);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let cancelled = false;
    if (!key) { setState(null); return; }
    const params = new URLSearchParams({ session: session ?? '', hasSanad: String(hasSanad) });
    void apiFetch(`/api/sanad/gateway/activate?${params}`, { cache: 'no-store', headers: { 'X-Sanad-Conversation': key } })
      .then(async response => { const data = await response.json(); if (response.ok && !cancelled) setState({ key, data }); })
      .catch(() => { /* the row simply shows no activation button */ });
    return () => { cancelled = true; };
  }, [key, fetchKey, session, hasSanad, reload]);
  const data = state && state.key === key ? state.data : null;
  return { conversationId: key, data, refresh: () => setReload(n => n + 1) };
}
export type SanadActivation = ReturnType<typeof useSanadActivation>;

export function sanadSubscriptionChip(activation: SanadActivation, t: (k: string) => string, language: string): string {
  const sub = activation.data?.subscription;
  if (!sub) return '';
  if (sub.status === 'active' && sub.awaitingFirstList) return t('inbox.sanad.activate.awaiting_first_list');
  if (sub.status === 'active' && sub.endsAtMs) {
    return t('inbox.sanad.activate.subscribed_until').replace('{date}', DAY_MONTH[language === 'en' ? 'en' : 'ar'].format(sub.endsAtMs));
  }
  return sub.status === 'expired' || sub.status === 'ended' ? t('inbox.sanad.activate.lapsed') : '';
}

export function SanadActivateButton({ activation }: { activation: SanadActivation }) {
  const { t, language } = useLanguage();
  const { data, conversationId } = activation;
  const [open, setOpen] = useState(false);
  const [planId, setPlanId] = useState(''), [method, setMethod] = useState<string>('');
  const [paymentId, setPaymentId] = useState(''), [pending, setPending] = useState(false);
  const [error, setError] = useState<{ code: string; detail?: string } | null>(null);
  const activationKey = useRef(newKey()), posting = useRef(false);
  // A pending activation replaces the dialog with «كمّل»; never leave the old dialog (and its key) open behind it.
  const pendingId = data?.pendingActivation?.activationId;
  useEffect(() => { if (pendingId) setOpen(false); }, [pendingId]);
  if (!data || !conversationId) return null;
  const pendingActivation = data.pendingActivation;
  const notice = data.activationNotice && <span className="text-xs text-muted-foreground">{t('inbox.sanad.activate.error.approval_lapsed')}</span>;
  if (!data.eligible && !pendingActivation) return notice || null;
  const plans = data.plans.filter(p => p.sellable);
  // Preselect the customer's own track: its returning plan first (the API lists it only to customers eligible
  // for it), else its regular plan. A track with no sellable plan preselects nothing — never another track's
  // plan; staff pick. The track: an active subscription's, else the profile's, else the last subscription's. No known
  // track preselects nothing either, unless every sellable plan belongs to one track.
  const track = (data.subscription?.status === 'active' ? data.subscription.track : null) ?? data.profileTrack ?? data.subscription?.track ?? null;
  const onlyTrack = new Set(plans.map(p => p.track)).size === 1 ? plans[0]?.track : null;
  const trackPlans = plans.filter(p => p.track === (track ?? onlyTrack));
  const preferred = trackPlans.find(p => p.returning) ?? trackPlans[0];
  const plan = plans.find(p => p.id === planId) ?? preferred;
  const candidates = data.payments?.filter(p => p.amountEgp === plan?.priceEgp) ?? [];
  const selected = candidates.find(p => p.id === paymentId);
  function selectPayment(p: Payment) {
    setPaymentId(p.id);
    const provider = p.provider?.toLowerCase();
    if (p.id.startsWith('kashier_') || provider === 'kashier') setMethod('kashier');
    else if (provider === 'vodafone' || provider === 'vodafone_cash') setMethod('vodafone_cash');
    else if (provider === 'instapay') setMethod('instapay');
  }
  const seat = plan && data.seats ? data.seats[plan.track] : null;
  const renewal = data.subscription?.status === 'active' && data.subscription.track === plan?.track;
  const left = seat && seat.cap !== null ? Math.max(0, seat.cap - seat.held) : null;
  const full = !renewal && !data.test && left === 0;
  const fmt = DAY_MONTH[language === 'en' ? 'en' : 'ar'];
  function openDialog() {
    activationKey.current = newKey(); setPlanId(''); setMethod(''); setPaymentId(''); setError(null); setOpen(true); activation.refresh();
  }
  async function post(body: Record<string, unknown>): Promise<boolean> {
    if (posting.current) return false;
    posting.current = true; setPending(true); setError(null);
    try {
      const response = await apiFetch('/api/sanad/gateway/activate', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId, ...body }) });
      const result = await response.json();
      if (!response.ok) throw new ActivationApiError(String(result.error ?? ''), typeof result.detail === 'string' ? result.detail : undefined);
      if (response.status === 202) throw new ActivationApiError('pending');
      return true;
    } catch (e) {
      setError(e instanceof ActivationApiError ? { code: e.message, detail: e.detail } : { code: '' });
      return false;
    } finally { posting.current = false; setPending(false); activation.refresh(); }
  }
  async function activate() {
    if (!plan || !method || (!data!.test && !selected)) return;
    if (await post({ action: 'activate', planId: plan.id, paymentMethod: method, activationKey: activationKey.current, paymentId: selected?.id ?? null,
      expected: { priceEgp: plan.priceEgp ?? null, durationDays: plan.durationDays, test: !!data!.test } })) {
      setOpen(false); activationKey.current = newKey(); setPaymentId('');
    }
  }
  const errorText = error && (dogfoodReasonText(error.code) || (error.code === 'pending' ? t('inbox.sanad.activate.pending')
    : `${t(KNOWN_ERRORS.includes(error.code) ? `inbox.sanad.activate.error.${error.code}` : 'inbox.sanad.activate.error.generic')}${error.detail ? ` — ${error.detail}` : ''}`));
  if (pendingActivation) return <div className="flex flex-wrap items-center gap-2">
    <span className="text-xs text-muted-foreground">{t(pendingActivation.status === 'awaiting_approval'
      ? 'inbox.sanad.activate.awaiting_approval' : pendingActivation.status === 'needs_review'
        ? 'inbox.sanad.activate.error.activation_needs_review' : 'inbox.sanad.activate.pending')}</span>
    {!['awaiting_approval', 'needs_review'].includes(pendingActivation.status) && <Button size="sm" variant="outline" className="h-8 min-h-0 px-2 text-xs" disabled={pending}
      onClick={() => void post({ action: 'resume', activationId: pendingActivation.activationId }).then(ok => {
        // The finished activation's key must never be reused for a new payment: close and start fresh.
        if (ok) { setOpen(false); activationKey.current = newKey(); setPaymentId(''); }
      })}>{t('inbox.sanad.activate.resume')}</Button>}
    {errorText && <p role="alert" className="w-full break-words text-xs text-destructive">{errorText}</p>}
  </div>;
  return <>
    {notice}
    <Button size="sm" variant="outline" className="h-8 min-h-0 px-2 text-xs" onClick={openDialog}>
      {t(data.subscription?.status === 'active' ? 'inbox.sanad.activate.renew_button' : 'inbox.sanad.activate.button')}</Button>
    <Dialog open={open} onOpenChange={v => { if (!pending) setOpen(v); }}>
      <DialogContent className="max-h-[90vh] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('inbox.sanad.activate.title')}</DialogTitle>
          {data.test && <DialogDescription>{t('inbox.sanad.activate.test_notice')}</DialogDescription>}
        </DialogHeader>
        {data.plansReason && <p role="status" className="text-xs text-muted-foreground">{t(`inbox.sanad.activate.error.${data.plansReason}`)}</p>}
        {plans.length === 0 ? <p className="text-sm text-muted-foreground">{t('inbox.sanad.activate.no_plans')}</p> : <div className="space-y-3 text-sm">
          <label className="block space-y-1"><span className="text-xs text-muted-foreground">{t('inbox.sanad.activate.plan')}</span>
            <select className="w-full rounded-md border bg-background px-2 py-1.5 text-sm" value={plan?.id ?? ''} disabled={pending}
              onChange={e => { setPlanId(e.target.value); setPaymentId(''); }}>
              {!plan && <option value="" disabled>{t('inbox.sanad.activate.method_choose')}</option>}
              {/* The owner's label often names the duration already («… – 30 يوم»): don't repeat it. */}
              {plans.map(p => <option key={p.id} value={p.id}>{p.labelAr} – {p.priceEgp ?? '—'} {t('inbox.sanad.activate.egp')}
                {p.labelAr.includes(String(p.durationDays)) ? '' : ` – ${p.durationDays} ${t('inbox.sanad.activate.days')}`}</option>)}
            </select></label>
          {plan && data.profileTrack && plan.track !== data.profileTrack && <p className="text-xs text-destructive">{t('inbox.sanad.activate.track_warning')}</p>}
          {renewal && data.subscription?.endsAtMs && !data.subscription.awaitingFirstList && plan && <p className="text-xs text-muted-foreground">
            {t('inbox.sanad.activate.renewal_line').replace('{date}', fmt.format(data.subscription.endsAtMs + plan.durationDays * 86_400_000))}</p>}
          {!renewal && seat && <p className="text-xs text-muted-foreground">{left === null ? t('inbox.sanad.activate.seats_unlimited')
            : t('inbox.sanad.activate.seats_left').replace('{n}', String(left))}</p>}
          {full ? <div className="space-y-2 rounded-md border p-2">
            <p className="text-xs">{t('inbox.sanad.activate.full')}</p>
            {data.waitlisted
              ? <div className="flex flex-wrap items-center gap-2"><span className="text-xs text-muted-foreground">{t('inbox.sanad.activate.waitlisted')}</span>
                <Button size="sm" variant="outline" disabled={pending} onClick={() => void post({ action: 'unwaitlist' })}>{t('inbox.sanad.activate.unwaitlist')}</Button></div>
              : <Button size="sm" variant="outline" disabled={pending || !plan} onClick={() => void post({ action: 'waitlist', track: plan!.track })}>{t('inbox.sanad.activate.waitlist')}</Button>}
          </div> : <>
            {!data.test && plan && <fieldset disabled={pending} className="space-y-1 text-xs">
              <legend>{t('inbox.sanad.activate.payment')}</legend>
              {candidates.length ? <div className="max-h-40 divide-y overflow-y-auto rounded-md border">
                {candidates.map(p => {
                  const minutes = Math.max(0, Math.floor((Date.now() - p.receivedAtMs) / 60000));
                  const ago = RELATIVE[language === 'en' ? 'en' : 'ar'];
                  return <label key={p.id} className="flex cursor-pointer items-center gap-2 p-2">
                    <input type="radio" name="sanad-payment" checked={paymentId === p.id} onChange={() => selectPayment(p)} />
                    <span className="min-w-0 break-words">{p.amountEgp} {t('inbox.sanad.activate.egp')} · {p.provider ?? '—'} · {' '}
                      {minutes < 60 ? ago.format(-minutes, 'minute') : ago.format(-Math.floor(minutes / 60), 'hour')}
                      <span className="block text-muted-foreground">{p.senderName ?? '—'} · <bdi dir="ltr">{p.payerPhoneLast4 ? `••••${p.payerPhoneLast4}` : '—'}</bdi> · <bdi>{p.reference ?? '—'}</bdi></span>
                    </span>
                  </label>;
                })}
              </div> : <p className="text-muted-foreground">{t('inbox.sanad.activate.no_payment')}</p>}
            </fieldset>}
            <label className="block space-y-1"><span className="text-xs text-muted-foreground">{t('inbox.sanad.activate.method')}</span>
              <select className="w-full rounded-md border bg-background px-2 py-1.5 text-sm" value={method} disabled={pending} onChange={e => setMethod(e.target.value)}>
                <option value="" disabled>{t('inbox.sanad.activate.method_choose')}</option>
                {PAYMENT_METHODS.map(m => <option key={m} value={m}>{t(`inbox.sanad.activate.method.${m}`)}</option>)}
              </select></label>
          </>}
          {errorText && <p role="alert" className="break-words text-xs text-destructive">{errorText}</p>}
        </div>}
        <DialogFooter className="gap-2">
          <Button variant="outline" disabled={pending} onClick={() => setOpen(false)}>{t('inbox.sanad.activate.cancel')}</Button>
          {!full && <Button disabled={pending || !plan || !method || (!data.test && !selected)} onClick={() => void activate()}>
            {t(pending ? 'inbox.sanad.pending' : renewal ? 'inbox.sanad.activate.submit_renew' : 'inbox.sanad.activate.submit')}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}
