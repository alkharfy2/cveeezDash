'use client';
import { Customer360Body } from '@/components/inbox/customer-360-panel';
import { apiFetch } from '@/lib/api-client';

import { useState, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import {
  User,
  Phone,
  Mail,
  MapPin,
  Calendar,
  Briefcase,
  FileText,
  Link2,
  ExternalLink,
  ClipboardList,
  ShieldCheck,
  Megaphone,
} from 'lucide-react';

import { type WhatsAppChannel } from '@/lib/channel-config';

interface ClientData {
  id: string;
  name?: string;
  phone?: string;
  email?: string;
  country?: string;
  source?: string;
  totalTasks?: number;
  completedTasks?: number;
  totalSpent?: number;
  createdAt?: { _seconds: number };
}

interface LeadData {
  id: string;
  clientName?: string;
  stage?: string;
  source?: string;
  notes?: string;
  assignedModeratorName?: string;
  createdAt?: { _seconds: number };
}

interface ConversationData {
  id: string;
  clientName?: string;
  clientPhone?: string;
  status?: string;
  messageCount?: number;
  assignedModeratorName?: string;
  createdAt?: { _seconds: number };
  // CTWA ad attribution (full hierarchy) + the clicked ad's referral text.
  campaign?: {
    adId?: string;
    adName?: string | null;
    adsetId?: string | null;
    adsetName?: string | null;
    campaignId?: string;
    campaignName?: string;
  };
  referral?: {
    sourceUrl?: string | null;
    headline?: string | null;
    // `body` (the full ad creative) is no longer stored — see messages.ts. Older
    // conversations may still carry it until the backfill runs; nothing reads it.
    sourceId?: string | null;
    sourceType?: string | null;
  };
}

interface ClientInfoPanelProps {
  userId?: string;
  currentOwner?: string;
  conversationId: string | null;
  channel?: WhatsAppChannel;
  /** Consolidated "info drawer" extras passed from ChatPanel (it already holds
   *  these), so the moderator sees everything in one place. */
  linkedTaskId?: string | null;
  qcScore?: number | null;
  source?: string;
  fromAd?: boolean;
}

function formatDate(ts: { _seconds: number } | undefined): string {
  if (!ts?._seconds) return '-';
  return new Date(ts._seconds * 1000).toLocaleDateString('ar-EG-u-nu-latn', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function getStageBadge(stage: string): { label: string; className: string } {
  const stages: Record<string, { label: string; className: string }> = {
    new: { label: 'جديد', className: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400' },
    contacted: { label: 'تم التواصل', className: 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400' },
    qualified: { label: 'مؤهل', className: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400' },
    proposal: { label: 'عرض سعر', className: 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-400' },
    won: { label: 'مكسوب', className: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400' },
    lost: { label: 'خسارة', className: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400' },
  };
  return stages[stage] || { label: stage, className: 'bg-gray-100 text-gray-700' };
}

export function ClientInfoPanel({ conversationId, channel = 'cveeez', linkedTaskId, qcScore, source, fromAd, userId, currentOwner }: ClientInfoPanelProps) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [client, setClient] = useState<ClientData | null>(null);
  const [lead, setLead] = useState<LeadData | null>(null);
  const [conversation, setConversation] = useState<ConversationData | null>(null);

  useEffect(() => {
    if (!open || !conversationId) return;
    setLoading(true);
    apiFetch(`/api/whatsapp/client-info?conversationId=${conversationId}&channel=${channel}`)
      .then(r => r.json())
      .then(data => {
        setClient(data.client || null);
        setLead(data.lead || null);
        setConversation(data.conversation || null);
      })
      .catch(console.error)
      .finally(() => setLoading(false));
  }, [open, conversationId]);

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8"
          title="بيانات العميل"
          disabled={!conversationId}
        >
          <User className="h-4 w-4" />
        </Button>
      </SheetTrigger>
      <SheetContent
        side="left"
        className="w-full max-w-[100vw] sm:max-w-[380px] md:max-w-[380px] overflow-y-auto bg-surface border-border text-foreground"
      >
        <SheetHeader className="pr-8">
          <SheetTitle className="text-right md:text-left">بيانات العميل</SheetTitle>
        </SheetHeader>

        {open && conversationId && (
          <Customer360Body embedded conversationId={conversationId} channel={channel} currentOwner={currentOwner || 'غير معين'} userId={userId} />
        )}

        {loading ? (
          <div className="space-y-4 mt-4">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-20 w-full" />
          </div>
        ) : (
          <div className="space-y-4 mt-4">
            {/* Quick links — task, QC, campaign (passed from ChatPanel) */}
            {(linkedTaskId || (qcScore != null) || fromAd || source) && (
              <div className="border rounded-lg p-3 bg-card space-y-2">
                {linkedTaskId && (
                  <a
                    href={`/dashboard/tasks/${linkedTaskId}`}
                    className="flex items-center gap-2 text-sm text-violet-600 dark:text-violet-400 hover:underline"
                  >
                    <ClipboardList className="h-4 w-4 shrink-0" />
                    <span>المهمة المرتبطة</span>
                    <ExternalLink className="h-3 w-3 shrink-0 opacity-60" />
                  </a>
                )}
                {qcScore != null && (
                  <div className="flex items-center gap-2 text-sm">
                    <ShieldCheck className={`h-4 w-4 shrink-0 ${qcScore >= 5 ? 'text-green-600' : qcScore >= 3 ? 'text-amber-600' : 'text-red-600'}`} />
                    <span className="text-muted-foreground">تقييم الجودة (QC):</span>
                    <span className="font-medium">{qcScore}/6</span>
                  </div>
                )}
                {(fromAd || source) && (
                  <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Megaphone className="h-4 w-4 shrink-0" />
                    <span>{fromAd ? 'وصل عبر إعلان (CTWA)' : `المصدر: ${source === 'whatsapp' ? 'واتساب' : source}`}</span>
                  </div>
                )}
              </div>
            )}

            {/* Ad source — full hierarchy (campaign → ad set → ad) for CTWA leads */}
            {conversation?.campaign?.campaignName && (
              <div className="border rounded-lg p-3 bg-card space-y-2">
                <div className="flex items-center gap-2 text-sm font-medium text-amber-600 dark:text-amber-400">
                  <Megaphone className="h-4 w-4 shrink-0" />
                  <span>مصدر الإعلان</span>
                </div>
                <div className="space-y-1 text-[13px]">
                  <div className="flex items-start gap-2">
                    <span className="text-muted-foreground shrink-0 w-16">الحملة:</span>
                    <span className="font-medium break-words">{conversation.campaign.campaignName}</span>
                  </div>
                  {conversation.campaign.adsetName && (
                    <div className="flex items-start gap-2">
                      <span className="text-muted-foreground shrink-0 w-16">المجموعة:</span>
                      <span className="font-medium break-words">{conversation.campaign.adsetName}</span>
                    </div>
                  )}
                  {conversation.campaign.adName && (
                    <div className="flex items-start gap-2">
                      <span className="text-muted-foreground shrink-0 w-16">الإعلان:</span>
                      <span className="font-medium break-words">{conversation.campaign.adName}</span>
                    </div>
                  )}
                  {conversation.referral?.headline && (
                    <div className="flex items-start gap-2">
                      <span className="text-muted-foreground shrink-0 w-16">العنوان:</span>
                      <span className="text-foreground/80 break-words">{conversation.referral.headline}</span>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Client Card */}
            {client ? (
              <div className="border rounded-lg p-4 bg-card">
                <div className="flex items-center gap-3 mb-3">
                  <Avatar className="h-10 w-10">
                    <AvatarFallback className="bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300">
                      {(client.name || '?').slice(0, 2).toUpperCase()}
                    </AvatarFallback>
                  </Avatar>
                  <div className="flex-1 min-w-0">
                    <h3 className="font-medium text-sm truncate">{client.name || 'بدون اسم'}</h3>
                    <Badge variant="outline" className="text-[10px]">
                      {client.source === 'whatsapp' ? 'واتساب' : client.source || 'غير محدد'}
                    </Badge>
                  </div>
                  <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" asChild>
                    <a href={`/dashboard/clients`} target="_blank" rel="noopener noreferrer" title="فتح صفحة العملاء">
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  </Button>
                </div>

                <div className="space-y-2 text-sm">
                  {client.phone && (
                    <div className="flex items-center gap-2 text-muted-foreground">
                      <Phone className="h-3.5 w-3.5 shrink-0" />
                      <span dir="ltr">{client.phone}</span>
                    </div>
                  )}
                  {client.email && (
                    <div className="flex items-center gap-2 text-muted-foreground">
                      <Mail className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{client.email}</span>
                    </div>
                  )}
                  {client.country && (
                    <div className="flex items-center gap-2 text-muted-foreground">
                      <MapPin className="h-3.5 w-3.5 shrink-0" />
                      <span>{client.country}</span>
                    </div>
                  )}
                  {client.createdAt && (
                    <div className="flex items-center gap-2 text-muted-foreground">
                      <Calendar className="h-3.5 w-3.5 shrink-0" />
                      <span>عميل منذ: {formatDate(client.createdAt)}</span>
                    </div>
                  )}
                </div>

                {/* Stats */}
                <div className="grid grid-cols-3 gap-2 mt-3 pt-3 border-t keep-grid">
                  <div className="text-center">
                    <p className="text-lg font-semibold text-foreground">{client.totalTasks || 0}</p>
                    <p className="text-[10px] text-muted-foreground">مهام</p>
                  </div>
                  <div className="text-center">
                    <p className="text-lg font-semibold text-emerald-600">{client.completedTasks || 0}</p>
                    <p className="text-[10px] text-muted-foreground">مكتملة</p>
                  </div>
                  <div className="text-center">
                    <p className="text-lg font-semibold text-blue-600">{client.totalSpent || 0}</p>
                    <p className="text-[10px] text-muted-foreground">إجمالي</p>
                  </div>
                </div>
              </div>
            ) : (
              <div className="border rounded-lg p-4 bg-card text-center">
                <User className="h-8 w-8 mx-auto text-muted-foreground mb-2" />
                <p className="text-sm text-muted-foreground">لا يوجد عميل مرتبط</p>
                <p className="text-xs text-muted-foreground mt-1">
                  سيتم ربط العميل تلقائياً عند استخراج البيانات بالـ AI
                </p>
              </div>
            )}

            {/* Lead Card */}
            {lead && (
              <div className="border rounded-lg p-4 bg-card">
                <div className="flex items-center gap-2 mb-2">
                  <Briefcase className="h-4 w-4 text-purple-500" />
                  <h4 className="font-medium text-sm">Lead — متابعة</h4>
                  <Badge className={`text-[10px] ${getStageBadge(lead.stage || 'new').className}`}>
                    {getStageBadge(lead.stage || 'new').label}
                  </Badge>
                </div>
                <div className="space-y-1.5 text-sm text-muted-foreground">
                  {lead.assignedModeratorName && (
                    <div className="flex items-center gap-2">
                      <Link2 className="h-3.5 w-3.5 shrink-0" />
                      <span>المشرف: {lead.assignedModeratorName}</span>
                    </div>
                  )}
                  {lead.notes && (
                    <div className="flex items-start gap-2">
                      <FileText className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                      <span className="line-clamp-3">{lead.notes}</span>
                    </div>
                  )}
                  {lead.createdAt && (
                    <div className="flex items-center gap-2">
                      <Calendar className="h-3.5 w-3.5 shrink-0" />
                      <span>{formatDate(lead.createdAt)}</span>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Conversation Info */}
            {conversation && (
              <div className="border rounded-lg p-4 bg-card">
                <h4 className="font-medium text-sm mb-2">معلومات المحادثة</h4>
                <div className="space-y-1.5 text-sm text-muted-foreground">
                  <div className="flex justify-between">
                    <span>الحالة:</span>
                    <Badge variant="outline" className="text-[10px]">
                      {conversation.status === 'active' ? 'نشطة' : conversation.status === 'resolved' ? 'محلولة' : conversation.status || '-'}
                    </Badge>
                  </div>
                  <div className="flex justify-between">
                    <span>عدد الرسائل:</span>
                    <span className="font-medium text-foreground">{conversation.messageCount || 0}</span>
                  </div>
                  {conversation.assignedModeratorName && (
                    <div className="flex justify-between">
                      <span>المشرف:</span>
                      <span className="font-medium text-foreground">{conversation.assignedModeratorName}</span>
                    </div>
                  )}
                  {conversation.createdAt && (
                    <div className="flex justify-between">
                      <span>تاريخ البدء:</span>
                      <span className="font-medium text-foreground">{formatDate(conversation.createdAt)}</span>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
