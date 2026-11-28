'use client';

import { useEffect, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useLanguage } from '@/contexts/LanguageContext';
import { apiFetch } from '@/lib/api-client';
import type { ConversationItem } from '../conversation-list';
import { SanadActivateButton, sanadSubscriptionChip, useSanadActivation } from './sanad-activate';
import { dogfoodReasonText } from './sanad-reasons';

interface SanadSnapshot {
  eligible: boolean; action: 'transfer' | 'return'; reasonIfNot?: string; sessionMode: string;
  sanad: { owner: string; seq?: number; protected?: boolean; stopped?: boolean; stage?: string; handoff?: { reason: string } | null } | null;
}
class SanadApiError extends Error {}
export function useSanadControl(conversationId: string | undefined, channel: string, liveSanad?: ConversationItem['sanad'], session?: string) {
  const key = channel === 'gateway' ? conversationId : undefined;
  const hasSanad = liveSanad != null;
  const eligibilityKey = `${key}:${session}:${liveSanad?.seq ?? ''}:${hasSanad}`;
  const [state, setState] = useState<{ key: string; data: SanadSnapshot } | null>(null);
  const [error, setError] = useState<{ key: string; text: string } | null>(null);
  const [pending, setPending] = useState(false);
  const request = useRef<{ key: string; promise: Promise<SanadSnapshot> } | null>(null);
  const active = useRef(key), posting = useRef(false);
  const { t } = useLanguage();
  const activation = useSanadActivation(conversationId, channel, liveSanad?.seq, hasSanad, session);
  active.current = key;
  useEffect(() => {
    let cancelled = false;
    setError(null);
    if (!key) { request.current = null; setState(null); return; }
    if (request.current?.key !== eligibilityKey) request.current = { key: eligibilityKey, promise: (async () => {
      const params = new URLSearchParams({ conversationId: key, session: session ?? '', hasSanad: String(hasSanad) });
      const response = await apiFetch(`/api/sanad/gateway/conversation?${params}`, { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok) throw new SanadApiError(data.error);
      return data as SanadSnapshot;
    })() };
    void request.current.promise.then(data => { if (!cancelled) setState({ key, data }); })
      .catch(e => { if (!cancelled) setError({ key, text: e instanceof SanadApiError ? e.message : '' }); });
    return () => { cancelled = true; };
  }, [key, eligibilityKey, session, hasSanad]);
  const snapshot = state && state.key === key ? state.data : null;
  // Live stage/ownership updates reuse the inbox stream; eligibility is fetched once per ownership sequence.
  const data = snapshot && liveSanad && liveSanad.seq >= (snapshot.sanad?.seq ?? 0)
    ? { ...snapshot, sanad: liveSanad, eligible: snapshot.eligible && liveSanad.owner === 'human' && !liveSanad.stopped,
      action: liveSanad.protected ? 'return' as const : 'transfer' as const } : snapshot;
  async function act() {
    if (!key || !data?.eligible || posting.current) return;
    if (!window.confirm(t(data.action === 'return' ? 'inbox.sanad.confirm_return' : 'inbox.sanad.confirm_transfer'))) return;
    posting.current = true; setPending(true); setError(null);
    try {
      const response = await apiFetch('/api/sanad/gateway/conversation', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conversationId: key, action: data.action }) });
      const body = await response.json();
      if (!response.ok) throw new SanadApiError(body.error);
      activation.refresh();
      if (active.current === key) setState({ key, data: { ...data, eligible: false,
        sanad: body.sanad !== undefined ? body.sanad : { owner: 'sanad', stage: body.stage,
          seq: (data.sanad?.seq ?? 0) + 1, handoff: null } } });
    } catch (e) {
      if (active.current === key) setError({ key, text: e instanceof SanadApiError ? e.message : '' });
    } finally { posting.current = false; setPending(false); }
  }
  return { data, error: error && error.key === key ? error.text : null, pending, act, activation };
}
export function SanadControl({ control, compact = false }: { control: ReturnType<typeof useSanadControl>; compact?: boolean }) {
  const { t, language } = useLanguage(), { data, error, pending, act, activation } = control;
  if (!data) return error === null ? null : <p role="alert" className="break-words text-xs text-destructive">{dogfoodReasonText(error) || error || t('inbox.sanad.error')}</p>;
  const staffReason = dogfoodReasonText(data.reasonIfNot) || dogfoodReasonText(activation.data?.reasonIfNot);
  const canActivate = !!activation.data && (activation.data.eligible || !!activation.data.pendingActivation || !!activation.data.activationNotice);
  if (!data.eligible && !data.sanad && !canActivate) return staffReason ? <p className="text-xs text-muted-foreground">{staffReason}</p> : null;
  const chip = sanadSubscriptionChip(activation, t, language);
  const detail = data?.sanad?.handoff?.reason ?? data?.sanad?.stage;
  const detailKey = detail ? `inbox.sanad.detail.${detail}` : '';
  const detailText = detailKey && t(detailKey) !== detailKey ? t(detailKey) : '';
  const row = <div className="min-w-0 space-y-1.5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-xs text-muted-foreground">{t('inbox.sanad.name')}</span>
      <Badge variant="secondary" className="max-w-full whitespace-normal text-[10px]">
        {t(data?.sanad?.owner === 'sanad' ? 'inbox.sanad.owned' : 'inbox.sanad.human')}{detailText && ` · ${detailText}`}{chip && ` · ${chip}`}
      </Badge>
      {data?.eligible && <Button size="sm" variant="outline" className="h-8 min-h-0 px-2 text-xs" disabled={pending} onClick={() => void act()}>
        {t(pending ? 'inbox.sanad.pending' : data.action === 'return' ? 'inbox.sanad.return' : 'inbox.sanad.transfer')}
      </Button>}
      {canActivate && <SanadActivateButton activation={activation} />}
    </div>
    {staffReason && <p className="text-xs text-muted-foreground">{staffReason}</p>}
    {error !== null && <p role="alert" className="break-words text-xs text-destructive">{dogfoodReasonText(error) || error || t('inbox.sanad.error')}</p>}
  </div>;
  if (!compact) return row;
  return <Popover><PopoverTrigger asChild>
    <Button variant="ghost" size="icon" className="h-9 w-9 min-h-0 rounded-xl text-xs" title={t('inbox.sanad.name')}>{t('inbox.sanad.name')}</Button>
  </PopoverTrigger><PopoverContent side="left" className="w-72">{row}</PopoverContent></Popover>;
}
