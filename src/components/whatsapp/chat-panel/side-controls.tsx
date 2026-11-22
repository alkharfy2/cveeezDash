'use client';
// The conversation controls that used to crowd the chat header (AI, stage, sale, line, 24h window,
// owner, transfer). On xl+ ChatPanel portals them into «ملف العميل» — `SideControlsCard` while the
// panel is open, `SideControlsRail` while it is folded — so the state and handlers stay in
// ChatPanel and nothing about how they behave changes, only where they sit.
import dynamic from 'next/dynamic';
import type { ReactNode } from 'react';
import { ArrowRightLeft, Banknote, Bot, BotOff, CheckCircle2, ChevronDown, Loader2, Lock, MessagesSquare, SlidersHorizontal, StickyNote } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import type { WhatsAppChannel } from '@/lib/channel-config';
import { LEAD_STAGE_CONFIG } from './helpers';

const InternalNotes = dynamic(() => import('../internal-notes').then((m) => m.InternalNotes), { ssr: false });
const TransferDialog = dynamic(() => import('../transfer-dialog').then((m) => m.TransferDialog), { ssr: false });
const UnlockOwnershipButton = dynamic(() => import('../unlock-ownership-button').then((m) => m.UnlockOwnershipButton), { ssr: false });

/** `none` = gateway numbers: no 24h window, always sendable. */
export type ServiceWindow = { kind: 'none' } | { kind: 'open'; hoursLeft: number | null } | { kind: 'closed' };

export interface SideControlsProps {
  conversationId: string;
  channel: WhatsAppChannel;
  userId: string;
  aiPaused: boolean;
  aiLoading: boolean;
  onToggleAi: () => void;
  stage: string | null;
  stageLoading: boolean;
  onChangeStage: (stage: string) => void;
  canRegisterSale: boolean;
  onRegisterSale: () => void;
  /** The number / channel chip. */
  line: ReactNode;
  serviceWindow: ServiceWindow;
  ownerName: string;
  ownerLocked: boolean;
  lockedOwnerName?: string;
  assignedModeratorId?: string;
  /** Transfer + unlock — management roles only, same gate the header used. */
  canManageOwnership: boolean;
  /** Rating / QC badges, when the conversation has them. */
  signals?: ReactNode;
  sanadControl?: ReactNode;
  sanadRail?: ReactNode;
}

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('') || '؟';

function StageMenu({ stage, onChangeStage, children }: { stage: string; onChangeStage: (s: string) => void; children: ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-40">
        {/* «جديد» is where a conversation starts, not a choice — same filter as the header menus (b73955b). */}
        {Object.entries(LEAD_STAGE_CONFIG).filter(([key]) => key !== 'new').map(([key, cfg]) => (
          <DropdownMenuItem
            key={key}
            onClick={() => onChangeStage(key)}
            disabled={key === stage}
            className={cn('text-xs flex items-center justify-between cursor-pointer', key === stage && 'font-bold bg-muted', cfg.color)}
          >
            <span>{cfg.label}</span>
            {key === stage && <CheckCircle2 className="h-3.5 w-3.5" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function WindowChip({ w }: { w: ServiceWindow }) {
  const chip = 'rounded-full px-2 py-0.5 text-xs font-medium';
  if (w.kind === 'none') return <span className={cn(chip, 'bg-surface-muted text-text-muted')}>مش بتقفل</span>;
  if (w.kind === 'closed') return <span className={cn(chip, 'bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300')}>مقفولة</span>;
  const left = w.hoursLeft == null ? '' : w.hoursLeft < 1 ? ' · باقي أقل من ساعة' : ` · باقي ${w.hoursLeft} س`;
  return <span className={cn(chip, 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300')}>مفتوحة{left}</span>;
}

const card = 'rounded-2xl border border-border bg-background p-3 space-y-2.5';
const row = 'flex min-h-8 items-center justify-between gap-2';
const label = 'shrink-0 text-xs text-text-muted';
const heading = (icon: ReactNode, text: string) => <h3 className="flex items-center gap-2 text-sm font-bold">{icon}{text}</h3>;

export function SideControlsCard(p: SideControlsProps) {
  const stageCfg = p.stage ? LEAD_STAGE_CONFIG[p.stage] : null;
  return (
    <div className="space-y-3">
      <section className={card} aria-label="التحكم في المحادثة">
        {heading(<SlidersHorizontal size={16} className="text-primary" />, 'التحكم')}
        {p.sanadControl}
        <div className={cn('flex items-center justify-between gap-2 rounded-xl px-3 py-2', p.aiPaused ? 'bg-orange-50 dark:bg-orange-950/30' : 'bg-emerald-50 dark:bg-emerald-950/30')}>
          <div className="flex min-w-0 items-center gap-2">
            {p.aiPaused
              ? <BotOff size={18} className="shrink-0 text-orange-600 dark:text-orange-400" />
              : <Bot size={18} className="shrink-0 text-emerald-600 dark:text-emerald-400" />}
            <div className="leading-tight">
              <p className="text-sm font-medium">الرد الآلي (AI)</p>
              <p className={cn('flex items-center gap-1 text-xs', p.aiPaused ? 'text-orange-600 dark:text-orange-400' : 'text-emerald-600 dark:text-emerald-400')}>
                {p.aiLoading && <Loader2 className="h-3 w-3 animate-spin" />}
                {p.aiPaused ? 'موقوف' : 'نشط'}
              </p>
            </div>
          </div>
          <Switch
            checked={!p.aiPaused}
            onCheckedChange={p.onToggleAi}
            disabled={p.aiLoading}
            aria-label={p.aiPaused ? 'تشغيل الـ AI' : 'إيقاف الـ AI مؤقتاً'}
            className="data-[state=checked]:bg-emerald-500"
          />
        </div>
        {p.stage && (
          <div className={row}>
            <span className={label}>مرحلة العميل</span>
            <StageMenu stage={p.stage} onChangeStage={p.onChangeStage}>
              <Button
                variant="outline"
                size="sm"
                disabled={p.stageLoading}
                className={cn('h-8 min-h-0 min-w-[118px] justify-between gap-1.5 rounded-lg border px-2.5 text-xs font-medium', stageCfg?.bgColor, stageCfg?.color)}
              >
                {p.stageLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : (
                  <>
                    <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-current" />{stageCfg?.label || p.stage}</span>
                    <ChevronDown className="h-3 w-3 opacity-60" />
                  </>
                )}
              </Button>
            </StageMenu>
          </div>
        )}
        {p.canRegisterSale && (
          <Button onClick={p.onRegisterSale} className="h-10 min-h-0 w-full gap-2 rounded-xl bg-emerald-600 text-sm font-semibold text-white hover:bg-emerald-700 dark:bg-emerald-600 dark:hover:bg-emerald-500">
            <Banknote className="h-4 w-4" />
            تسجيل بيع
          </Button>
        )}
      </section>

      <section className={card} aria-label="المحادثة">
        {heading(<MessagesSquare size={16} className="text-primary" />, 'المحادثة')}
        <div className={row}><span className={label}>الرقم</span>{p.line}</div>
        <div className={row}><span className={label}>نافذة الـ 24 ساعة</span><WindowChip w={p.serviceWindow} /></div>
        <div className={row}>
          <span className={label}>المسؤول</span>
          <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary text-[10px] text-primary-foreground">{initials(p.ownerName)}</span>
            <span className="truncate">{p.ownerName}</span>
            {p.ownerLocked && <Lock className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-label="محادثة حصرية" />}
          </span>
        </div>
        {p.canManageOwnership && (
          <div className="flex gap-2">
            <TransferDialog
              conversationId={p.conversationId}
              currentModeratorId={p.assignedModeratorId}
              channel={p.channel}
              trigger={
                <Button variant="outline" size="sm" className="h-8 min-h-0 flex-1 gap-1.5 rounded-lg text-xs">
                  <ArrowRightLeft className="h-3.5 w-3.5" />
                  تحويل لمودريتور
                </Button>
              }
            />
            {p.ownerLocked && (
              <UnlockOwnershipButton conversationId={p.conversationId} ownerName={p.lockedOwnerName} channel={p.channel} label="فك الحصرية" className="rounded-lg" />
            )}
          </div>
        )}
        {p.signals && <div className="flex flex-wrap items-center gap-1.5 border-t border-border pt-2.5">{p.signals}</div>}
      </section>
    </div>
  );
}

export function SideControlsRail(p: SideControlsProps) {
  const btn = 'h-9 w-9 min-h-0 rounded-xl'; // min-h-0: the global 44px button rule made the rail icons 36×44
  const stageCfg = p.stage ? LEAD_STAGE_CONFIG[p.stage] : null;
  return (
    <div className="flex flex-col items-center gap-2 py-3">
      {p.sanadRail}
      <Button
        variant="ghost"
        size="icon"
        onClick={p.onToggleAi}
        disabled={p.aiLoading}
        title={p.aiPaused ? 'الـ AI موقوف — اضغط للتشغيل' : 'الـ AI نشط — اضغط للإيقاف'}
        aria-label={p.aiPaused ? 'تشغيل الـ AI' : 'إيقاف الـ AI مؤقتاً'}
        className={cn(btn, p.aiPaused
          ? 'bg-orange-50 text-orange-600 hover:bg-orange-100 dark:bg-orange-950/40 dark:text-orange-400 dark:hover:bg-orange-950/60'
          : 'bg-emerald-50 text-emerald-600 hover:bg-emerald-100 dark:bg-emerald-950/40 dark:text-emerald-400 dark:hover:bg-emerald-950/60')}
      >
        {p.aiLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : p.aiPaused ? <BotOff className="h-4 w-4" /> : <Bot className="h-4 w-4" />}
      </Button>
      {p.stage && (
        <StageMenu stage={p.stage} onChangeStage={p.onChangeStage}>
          <Button
            variant="ghost"
            size="icon"
            disabled={p.stageLoading}
            title={`مرحلة العميل: ${stageCfg?.label || p.stage}`}
            aria-label={`مرحلة العميل: ${stageCfg?.label || p.stage}`}
            className={cn(btn, stageCfg?.bgColor, stageCfg?.color)}
          >
            {p.stageLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <span className="h-2.5 w-2.5 rounded-full bg-current" />}
          </Button>
        </StageMenu>
      )}
      {p.canRegisterSale && (
        <Button size="icon" onClick={p.onRegisterSale} title="تسجيل بيع" aria-label="تسجيل بيع" className={cn(btn, 'bg-emerald-600 text-white hover:bg-emerald-700')}>
          <Banknote className="h-4 w-4" />
        </Button>
      )}
      <div className="my-0.5 h-px w-6 bg-border" />
      <InternalNotes
        conversationId={p.conversationId}
        userId={p.userId}
        channel={p.channel}
        trigger={
          <Button variant="ghost" size="icon" title="ملاحظات داخلية" aria-label="ملاحظات داخلية" className={cn(btn, 'text-amber-600 hover:bg-amber-50 dark:text-amber-400 dark:hover:bg-amber-950/40')}>
            <StickyNote className="h-4 w-4" />
          </Button>
        }
      />
      {p.canManageOwnership && (
        <TransferDialog
          conversationId={p.conversationId}
          currentModeratorId={p.assignedModeratorId}
          channel={p.channel}
          trigger={
            <Button variant="ghost" size="icon" title={`تحويل المحادثة — المسؤول: ${p.ownerName}`} aria-label="تحويل المحادثة" className={btn}>
              <ArrowRightLeft className="h-4 w-4" />
            </Button>
          }
        />
      )}
      {p.canManageOwnership && p.ownerLocked && (
        <UnlockOwnershipButton conversationId={p.conversationId} ownerName={p.lockedOwnerName} channel={p.channel} className={btn} />
      )}
    </div>
  );
}
