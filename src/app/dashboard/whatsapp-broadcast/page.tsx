'use client';

import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { PageHeader, StatCard, StatusBadge, EmptyState, fmtNumber, fmtMoney, fmtDate } from '@/components/ds';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useUser } from '@/firebase';
import {
  Megaphone,
  Send,
  Users,
  Eye,
  MessageCircle,
  DollarSign,
  Loader2,
  Plus,
  ArrowRight,
  ArrowLeft,
  Pause,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  RefreshCw,
  Flame,
} from 'lucide-react';
import type { WhatsAppTemplate } from '@/lib/whatsapp-api';
import { apiFetch } from "@/lib/api-client";

const VIEWER_ROLES = ['admin', 'team_leader', 'designer_manager', 'moderator_manager'];

type AudienceSource = 'clients' | 'conversations';

type ConversationSegment =
  | 'still_thinking'
  | 'price_ghost'
  | 'ai_never_messaged'
  | 'hot_ready_to_buy'
  | 'went_cold'
  | 'never_engaged_one_msg';

type AudienceType =
  | 'all_clients'
  | 'recent_24hours'
  | 'recent_week'
  | 'recent_month'
  | 'recent_3months'
  | 'vip_only'
  | 'ats_only'
  | 'linkedin_only'
  | 'standard_cv_only'
  | 'europass_only'
  | 'gulf_cv_only'
  | 'portfolio_only'
  | 'job_applications_only'
  | 'cv_edit_only'
  | 'custom'
  | ConversationSegment;

// Non-buyer segments (audience source = conversations). See WHATSAPP_CAMPAIGNS_REVAMP_PLAN.md §4.
const CONVERSATION_SEGMENTS: { key: ConversationSegment; label: string; desc: string }[] = [
  { key: 'still_thinking',        label: 'لسه بيفكر (واقف على السعر)', desc: 'وصله السعر/التفاصيل وما اشتراش — أقوى شريحة استرجاع' },
  { key: 'price_ghost',           label: 'سأل عن السعر واختفى',        desc: 'سأل عن السعر أو اعترض، ما وصلوش عرض، واختفى' },
  { key: 'ai_never_messaged',     label: 'الذكاء الاصطناعي مكلّمهوش',  desc: 'المتابعة التلقائية ملحقتش تبعتلهم أي رسالة' },
  { key: 'hot_ready_to_buy',      label: 'جاهز للشراء 🔥',             desc: 'مهتم جداً دلوقتي (hot / on fire) — يُفضّل تحويله لموظف' },
  { key: 'went_cold',             label: 'بَرَد / اختفى',              desc: 'اتكلم قبل كده وسكت من 7 لـ 90 يوم — استرجاع كلاسيكي' },
  { key: 'never_engaged_one_msg', label: 'رسالة واحدة وسكت',          desc: 'بعت رسالة أو اتنين وسكت — أقل اهتمام بس أكبر عدد' },
];

interface BroadcastItem {
  id: string;
  name: string;
  templateName: string;
  status: string;
  createdAt: { _seconds: number };
  stats: {
    totalRecipients: number;
    sent: number;
    delivered: number;
    read: number;
    replied: number;
    failed: number;
    optedOut: number;
    blocked: number;
  };
  actualCost: number;
  estimatedCost?: number;
  targetAudience: { type: string };
}

interface RecipientItem {
  id: string;
  clientName: string;
  clientPhone: string;
  status: string;
  sentAt?: { _seconds: number };
  errorMessage?: string;
}

interface PreviewData {
  totalClients: number;
  eligibleCount: number;
  excludedOptout: number;
  excludedRecent: number;
  estimatedCost: number;
  excludedInWindowAi?: number; // non-buyer segments: in-window leads handled by the AI engine
  audienceSource?: AudienceSource;
}

const AUDIENCE_LABELS: Record<string, string> = {
  all_clients: 'كل العملاء السابقين',
  recent_24hours: 'عملاء آخر 24 ساعة',
  recent_week: 'عملاء آخر أسبوع',
  recent_month: 'عملاء آخر شهر',
  recent_3months: 'عملاء آخر 3 شهور',
  vip_only: 'عملاء VIP فقط',
  ats_only: 'عملاء ATS فقط',
  custom: 'فلتر مخصص',
  // Non-buyer segments
  still_thinking: 'لسه بيفكر',
  price_ghost: 'سأل عن السعر واختفى',
  ai_never_messaged: 'الـAI مكلّمهوش',
  hot_ready_to_buy: 'جاهز للشراء 🔥',
  went_cold: 'بَرَد / اختفى',
  never_engaged_one_msg: 'رسالة واحدة وسكت',
};

const STATUS_CONFIG: Record<string, { label: string; variant: 'default' | 'secondary' | 'destructive' | 'outline'; className?: string }> = {
  draft: { label: 'مسودة', variant: 'secondary' },
  sending: { label: 'جاري الإرسال', variant: 'default', className: 'bg-blue-500 hover:bg-blue-600' },
  paused: { label: 'متوقفة', variant: 'outline', className: 'border-yellow-500 text-yellow-600' },
  completed: { label: 'مكتملة', variant: 'default', className: 'bg-green-600 hover:bg-green-700' },
  failed: { label: 'فشلت', variant: 'destructive' },
};

const statusVariantMap: Record<string, 'default' | 'info' | 'warning' | 'success' | 'danger'> = {
  draft: 'default', sending: 'info', paused: 'warning', completed: 'success', failed: 'danger',
};

export default function WhatsAppBroadcastPage() {
  const { user, loading: userLoading } = useUser();
  const router = useRouter();

  const userRole = (user as { role?: string })?.role;

  const [broadcasts, setBroadcasts] = useState<BroadcastItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [showWizard, setShowWizard] = useState(false);
  const [selectedBroadcast, setSelectedBroadcast] = useState<string | null>(null);
  const [detailData, setDetailData] = useState<{ broadcast: BroadcastItem; recipients: RecipientItem[] } | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const isAdmin = userRole === 'admin';
  const canView = VIEWER_ROLES.includes(userRole || '');

  // Fetch broadcasts
  const fetchBroadcasts = useCallback(async () => {
    try {
      const res = await apiFetch('/api/whatsapp/broadcast');
      const data = await res.json();
      setBroadcasts(data.broadcasts || []);
    } catch (err) {
      console.error('Failed to fetch broadcasts:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!user || !canView) return;
    fetchBroadcasts();
  }, [user, canView, fetchBroadcasts]);

  // Fetch broadcast details
  const openDetails = async (broadcastId: string) => {
    setSelectedBroadcast(broadcastId);
    setDetailLoading(true);
    try {
      const res = await apiFetch(`/api/whatsapp/broadcast?id=${broadcastId}`);
      const data = await res.json();
      setDetailData(data);
    } catch (err) {
      console.error('Failed to fetch details:', err);
    } finally {
      setDetailLoading(false);
    }
  };

  // Auth guard
  useEffect(() => {
    if (!userLoading && (!user || !canView)) {
      router.push('/dashboard');
    }
  }, [user, userLoading, canView, router]);

  if (userLoading || !user) return null;
  if (!canView) return null;

  // Summary stats
  const totalCampaigns = broadcasts.length;
  const totalSent = broadcasts.reduce((s, b) => s + (b.stats?.sent || 0), 0);
  const totalDelivered = broadcasts.reduce((s, b) => s + (b.stats?.delivered || 0), 0);
  const totalRead = broadcasts.reduce((s, b) => s + (b.stats?.read || 0), 0);
  const avgReadRate = totalDelivered > 0 ? Math.round((totalRead / totalDelivered) * 100) : 0;
  const totalCost = broadcasts.reduce((s, b) => s + (b.actualCost || 0), 0) || 0;

  return (
    <div className="space-y-6 p-4 md:p-6 text-start text-text min-w-0 [&_button]:min-h-11" dir="rtl">
      {/* Header */}
      <div className="relative [&_h1]:ps-8 [&>header]:flex-col sm:[&>header]:flex-row [&>header]:items-stretch sm:[&>header]:items-center">
        <Megaphone className="absolute start-0 top-1 h-6 w-6" />
        <PageHeader
          title="حملات واتساب"
          description="حملات للعملاء السابقين والمحادثات اللي لسه مشترتش — استهداف بفلاتر سلوكية حقيقية"
          actions={
            <div className="w-full sm:w-auto">
              {isAdmin && (
                <Button className="w-full sm:w-auto" onClick={() => setShowWizard(true)} size="lg">
                  <Plus className="h-4 w-4 ms-2" />
                  إنشاء حملة جديدة
                </Button>
              )}
            </div>
          }
        />
      </div>

      {/* Stats Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 md:gap-4 [&>div]:p-3 [&>div]:min-w-0 [&_bdi]:break-words">
        <StatCard label="إجمالي الحملات" value={fmtNumber(totalCampaigns)} icon={<Megaphone className="h-5 w-5 text-primary" />} />
        <StatCard label="إجمالي المرسلة" value={fmtNumber(totalSent)} icon={<Send className="h-5 w-5 text-primary" />} />
        <StatCard label="متوسط نسبة القراءة" value={`${avgReadRate}%`} icon={<Eye className="h-5 w-5 text-primary" />} />
        <StatCard label="إجمالي التكلفة" value={fmtMoney(totalCost)} icon={<DollarSign className="h-5 w-5 text-primary" />} />
      </div>

      {/* Broadcasts Table */}
      <Card className="rounded-2xl border border-border bg-surface shadow-sm overflow-hidden">
        <CardHeader>
          <div className="flex items-center justify-between">
            <CardTitle>الحملات السابقة</CardTitle>
            <Button variant="ghost" size="sm" onClick={fetchBroadcasts}>
              <RefreshCw className="h-4 w-4" />
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="space-y-3">
              {[1, 2, 3].map(i => <Skeleton key={i} className="h-14 w-full" />)}
            </div>
          ) : broadcasts.length === 0 ? (
            <EmptyState icon={Megaphone} title="لا توجد حملات بعد" description={isAdmin ? 'أنشئ حملتك الأولى!' : ''} />
          ) : (
            <div className="overflow-x-auto rounded-xl border border-border bg-surface">
              <table className="w-full text-start text-xs [&_th]:whitespace-nowrap [&_td]:whitespace-nowrap">
                <thead className="bg-surface border-b border-border text-xs font-bold text-text-muted">
                  <tr className="border-b border-border text-text-muted">
                    <th className="text-start py-3 px-4 font-bold text-text-muted border-b border-border">الحملة</th>
                    <th className="text-start py-3 px-4 font-bold text-text-muted border-b border-border hidden sm:table-cell">الجمهور</th>
                    <th className="text-start py-3 px-4 font-bold text-text-muted border-b border-border">المستلمين</th>
                    <th className="text-start py-3 px-4 font-bold text-text-muted border-b border-border hidden md:table-cell">وصلت</th>
                    <th className="text-start py-3 px-4 font-bold text-text-muted border-b border-border hidden md:table-cell">اتقرأت</th>
                    <th className="text-start py-3 px-4 font-bold text-text-muted border-b border-border hidden lg:table-cell">التكلفة</th>
                    <th className="text-start py-3 px-4 font-bold text-text-muted border-b border-border">الحالة</th>
                    <th className="text-start py-3 px-4 font-bold text-text-muted border-b border-border"></th>
                  </tr>
                </thead>
                <tbody>
                  {broadcasts.map(b => {
                    const cfg = STATUS_CONFIG[b.status] || STATUS_CONFIG.draft;
                    return (
                      <tr key={b.id} className="border-b border-border hover:bg-primary/5 transition-colors">
                        <td className="py-3 px-4">
                          <div className="font-medium">{b.name}</div>
                          <div className="text-xs text-text-muted">
                            {b.createdAt?._seconds
                              ? fmtDate(new Date(b.createdAt._seconds * 1000).toISOString())
                              : '—'}
                          </div>
                        </td>
                        <td className="py-3 px-4 hidden sm:table-cell text-text-muted">
                          {AUDIENCE_LABELS[b.targetAudience?.type] || b.targetAudience?.type}
                        </td>
                        <td className="py-3 px-4">{fmtNumber(b.stats?.totalRecipients || 0)}</td>
                        <td className="py-3 px-4 hidden md:table-cell">{fmtNumber(b.stats?.delivered || 0)}</td>
                        <td className="py-3 px-4 hidden md:table-cell">{fmtNumber(b.stats?.read || 0)}</td>
                        <td className="py-3 px-4 hidden lg:table-cell">{fmtMoney(b.actualCost || 0)}</td>
                        <td className="py-3 px-4">
                          <StatusBadge label={cfg.label} variant={statusVariantMap[b.status] || 'default'} />
                        </td>
                        <td className="py-3 px-4">
                          <Button variant="ghost" size="sm" onClick={() => openDetails(b.id)}>
                            التفاصيل
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Campaign Wizard Dialog */}
      {showWizard && (
        <CampaignWizard
          open={showWizard}
          onClose={() => {
            setShowWizard(false);
            fetchBroadcasts();
          }}
          userId={user.uid}
        />
      )}

      {/* Campaign Detail Dialog */}
      {selectedBroadcast && (
        <CampaignDetail
          open={!!selectedBroadcast}
          onClose={() => {
            setSelectedBroadcast(null);
            setDetailData(null);
            fetchBroadcasts();
          }}
          data={detailData}
          loading={detailLoading}
          isAdmin={isAdmin}
          broadcastId={selectedBroadcast}
        />
      )}
    </div>
  );
}

// ============================================
// Campaign Wizard
// ============================================

async function compressHeaderImage(file: File): Promise<File> {
  const MAX_DIM = 1600;
  const TARGET_SIZE = 4 * 1024 * 1024; // 4MB

  const img = new Image();
  img.src = URL.createObjectURL(file);
  await img.decode();
  URL.revokeObjectURL(img.src);

  let { width, height } = img;
  if (width > MAX_DIM || height > MAX_DIM) {
    const ratio = Math.min(MAX_DIM / width, MAX_DIM / height);
    width = Math.round(width * ratio);
    height = Math.round(height * ratio);
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0, width, height);

  function toBlob(quality: number): Promise<Blob> {
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('toBlob failed'))),
        'image/jpeg',
        quality
      );
    });
  }

  // Try progressively lower quality until under 4MB
  let quality = 0.85;
  let blob = await toBlob(quality);
  while (blob.size > TARGET_SIZE && quality > 0.5) {
    quality -= 0.1;
    blob = await toBlob(quality);
  }

  // If still too large, shrink dimension
  if (blob.size > TARGET_SIZE) {
    width = Math.round(width * 0.7);
    height = Math.round(height * 0.7);
    canvas.width = width;
    canvas.height = height;
    ctx.drawImage(img, 0, 0, width, height);
    blob = await toBlob(0.7);
  }

  return new File([blob], file.name.replace(/\.(png|jpg|jpeg)$/i, '.jpg'), { type: 'image/jpeg' });
}

async function safeFetchJson(res: Response): Promise<{ ok: boolean; data?: any; error?: string }> {
  if (res.ok) {
    try {
      return { ok: true, data: await res.json() };
    } catch {
      return { ok: false, error: 'استجابة غير صالحة من الخادم' };
    }
  }
  const text = await res.text().catch(() => '');
  if (res.status === 413) {
    return { ok: false, error: 'الصورة كبيرة جدًا، برجاء اختيار صورة أصغر (يتم ضغطها تلقائيًا)' };
  }
  // Try to parse as JSON first (our API returns JSON errors)
  try {
    const data = JSON.parse(text);
    return { ok: false, error: data.error || text || `خطأ (${res.status})` };
  } catch {
    return { ok: false, error: text || `خطأ (${res.status})` };
  }
}

function CampaignWizard({ open, onClose, userId }: {
  open: boolean;
  onClose: () => void;
  userId: string;
}) {
  const [step, setStep] = useState(1);
  const [name, setName] = useState('');
  const [audienceSource, setAudienceSource] = useState<AudienceSource>('clients');
  const [audienceType, setAudienceType] = useState<AudienceType>('all_clients');
  const [preview, setPreview] = useState<PreviewData | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [recipientLimit, setRecipientLimit] = useState<number | null>(null);

  // Switch audience source → reset to that source's default audience
  const handleSourceChange = (src: AudienceSource) => {
    setAudienceSource(src);
    setAudienceType(src === 'conversations' ? 'still_thinking' : 'all_clients');
    setPreview(null);
  };

  // Hot/ready-to-buy = hand off to a human (Queue page), never bulk-sent.
  const isHandoff = audienceSource === 'conversations' && audienceType === 'hot_ready_to_buy';

  const [templates, setTemplates] = useState<WhatsAppTemplate[]>([]);
  const [templatesLoading, setTemplatesLoading] = useState(false);
  const [selectedTemplate, setSelectedTemplate] = useState<WhatsAppTemplate | null>(null);

  const [headerImageFile, setHeaderImageFile] = useState<File | null>(null);
  const [headerImageUrl, setHeaderImageUrl] = useState<string | null>(null);
  const [headerImageError, setHeaderImageError] = useState<string | null>(null);

  const hasMediaHeader = selectedTemplate?.components?.some(
    (c: { type?: string; format?: string }) =>
      (c.type || '').toUpperCase() === 'HEADER' &&
      ['IMAGE', 'VIDEO', 'DOCUMENT'].includes((c.format || '').toUpperCase())
  ) ?? false;

  const [sending, setSending] = useState(false);
  const [sendResult, setSendResult] = useState<{ status: string; sent?: number; failed?: number } | null>(null);

  // Fetch audience preview
  const fetchPreview = useCallback(async () => {
    setPreviewLoading(true);
    try {
      const params = new URLSearchParams({ action: 'preview', audienceType });
      if (audienceSource === 'conversations') params.set('source', 'conversations');
      const res = await apiFetch(`/api/whatsapp/broadcast?${params.toString()}`);
      const data = await res.json();
      if (res.ok && data.eligibleCount !== undefined) {
        setPreview(data);
      } else {
        setPreview(null);
        console.error('Preview API error:', data.error || 'Unknown error');
      }
    } catch (err) {
      console.error('Preview error:', err);
    } finally {
      setPreviewLoading(false);
    }
  }, [audienceType, audienceSource]);

  useEffect(() => {
    if (step === 1) fetchPreview();
  }, [step, fetchPreview]);

  // Reset the recipient cap to "all" whenever the preview count changes (new audience/filter).
  useEffect(() => {
    if (preview?.eligibleCount !== undefined) {
      setRecipientLimit(preview.eligibleCount);
    }
  }, [preview?.eligibleCount]);

  const [templatesWarning, setTemplatesWarning] = useState<string | null>(null);

  // Fetch templates
  const fetchTemplates = useCallback(async () => {
    setTemplatesLoading(true);
    setTemplatesWarning(null);
    try {
      const res = await apiFetch('/api/whatsapp/templates?category=MARKETING');
      const data = await res.json();
      setTemplates(data.templates || []);
      if (data.warning) {
        setTemplatesWarning(data.warning);
      }
    } catch (err) {
      console.error('Templates error:', err);
      setTemplatesWarning('فشل في الاتصال بسيرفر الـ Templates');
    } finally {
      setTemplatesLoading(false);
    }
  }, []);

  useEffect(() => {
    if (step === 2) fetchTemplates();
  }, [step, fetchTemplates]);

  // Create and send broadcast
  const handleSend = async () => {
    if (!selectedTemplate || !name.trim()) return;
    if (hasMediaHeader && !headerImageFile) return;
    setSending(true);

    try {
      let headerMediaUrl: string | undefined;

      if (hasMediaHeader && headerImageFile) {
        const fd = new FormData();
        fd.append('file', headerImageFile);
        const uploadRes = await apiFetch('/api/whatsapp/broadcast/upload-header', {
          method: 'POST',
          body: fd,
        });
        const uploadResult = await safeFetchJson(uploadRes);
        if (!uploadResult.ok || !uploadResult.data?.url) {
          alert(uploadResult.error || 'فشل في رفع صورة الهيدر');
          setSending(false);
          return;
        }
        headerMediaUrl = uploadResult.data.url;
      }

      // 1. Create the broadcast
      const createRes = await apiFetch('/api/whatsapp/broadcast', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create',
          name: name.trim(),
          templateName: selectedTemplate.name,
          templateLanguage: selectedTemplate.language,
          templateComponents: selectedTemplate.components,
          targetAudience: { type: audienceType, source: audienceSource },
          createdBy: userId,
          ...(headerMediaUrl && { headerMediaUrl }),
          ...(recipientLimit != null ? { limit: recipientLimit } : {}),
        }),
      });

      const createResult = await safeFetchJson(createRes);
      if (!createResult.ok || !createResult.data?.broadcast) {
        alert(createResult.error || 'خطأ في إنشاء الحملة');
        setSending(false);
        return;
      }

      const broadcastId = createResult.data.broadcast.id;

      // 2. Send
      const sendRes = await apiFetch('/api/whatsapp/broadcast', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'send', broadcastId }),
      });

      const sendResp = await safeFetchJson(sendRes);
      if (!sendResp.ok) {
        setSendResult({ status: 'error', sent: 0, failed: 0, error: sendResp.error || 'خطأ في الإرسال' } as typeof sendResult & { error?: string });
      } else {
        setSendResult(sendResp.data);
      }
    } catch (err) {
      console.error('Send error:', err);
      alert('خطأ في إرسال الحملة');
    } finally {
      setSending(false);
    }
  };

  const getTemplateBody = (template: WhatsAppTemplate) => {
    const body = template.components?.find((c: { type: string }) => c.type === 'BODY');
    return body?.text || '';
  };

  const getQualityBadge = (template: WhatsAppTemplate) => {
    const score = template.quality_score?.score;
    if (!score) return <Badge variant="secondary">غير محدد</Badge>;
    if (score === 'GREEN') return <Badge className="bg-success text-primary-foreground">جودة عالية</Badge>;
    if (score === 'YELLOW') return <Badge className="bg-warning text-text">متوسطة</Badge>;
    if (score === 'RED') return <Badge variant="destructive">منخفضة</Badge>;
    return <Badge variant="secondary">{score}</Badge>;
  };

  return (
    <Dialog open={open} onOpenChange={() => !sending && onClose()}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto bg-surface border-border text-text min-w-0 [&_button]:min-h-11" dir="rtl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Megaphone className="h-5 w-5" />
            إنشاء حملة جديدة — الخطوة {fmtNumber(step)} من 4
          </DialogTitle>
        </DialogHeader>

        {/* Step indicators */}
        <div className="flex items-center gap-1 mb-4">
          {[1, 2, 3, 4].map(s => (
            <div
              key={s}
              className={`h-1.5 flex-1 rounded-full transition-colors ${
                s <= step ? 'bg-primary' : 'bg-border'
              }`}
            />
          ))}
        </div>

        {/* Step 1: Name + Audience */}
        {step === 1 && (
          <div className="space-y-4">
            <div>
              <Label>اسم الحملة</Label>
              <Input
                value={name}
                onChange={e => setName(e.target.value)}
                placeholder="مثال: حملة عودة العملاء — مارس 2026"
                className="mt-1"
              />
            </div>

            {/* Audience source: existing buyers vs non-buyer conversations */}
            <div>
              <Label>نوع الجمهور</Label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-1">
                <button
                  type="button"
                  onClick={() => handleSourceChange('clients')}
                  className={`rounded-xl border border-border p-3 text-start hover:border-primary/50 transition-colors ${
                    audienceSource === 'clients'
                      ? 'border-primary bg-primary/5 ring-1 ring-primary/30'
                      : 'hover:bg-surface'
                  }`}
                >
                  <p className="font-medium text-sm flex items-center gap-1.5"><Users className="h-4 w-4" /> عملاء سابقين</p>
                  <p className="text-xs text-text-muted mt-1">ناس اشترت قبل كده (استرجاع / بيع إضافي)</p>
                </button>
                <button
                  type="button"
                  onClick={() => handleSourceChange('conversations')}
                  className={`rounded-xl border border-border p-3 text-start hover:border-primary/50 transition-colors ${
                    audienceSource === 'conversations'
                      ? 'border-primary bg-primary/5 ring-1 ring-primary/30'
                      : 'hover:bg-surface'
                  }`}
                >
                  <p className="font-medium text-sm flex items-center gap-1.5"><MessageCircle className="h-4 w-4" /> محادثات لسه مشترتش</p>
                  <p className="text-xs text-text-muted mt-1">ناس كلّمتنا وما اشترتش — استهداف سلوكي حقيقي</p>
                </button>
              </div>
            </div>

            <div>
              <Label>{audienceSource === 'conversations' ? 'اختر الشريحة' : 'اختر الجمهور'}</Label>
              <Select value={audienceType} onValueChange={(v) => setAudienceType(v as AudienceType)}>
                <SelectTrigger className="mt-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {audienceSource === 'conversations' ? (
                    CONVERSATION_SEGMENTS.map((s) => (
                      <SelectItem key={s.key} value={s.key}>{s.label}</SelectItem>
                    ))
                  ) : (
                    <>
                      <SelectItem value="all_clients">كل العملاء</SelectItem>

                      <div className="px-2 py-1.5 text-xs font-medium text-text-muted">حسب الفترة</div>
                      <SelectItem value="recent_24hours">عملاء آخر 24 ساعة</SelectItem>
                      <SelectItem value="recent_week">عملاء آخر أسبوع</SelectItem>
                      <SelectItem value="recent_month">عملاء آخر شهر</SelectItem>
                      <SelectItem value="recent_3months">عملاء آخر 3 شهور</SelectItem>

                      <div className="px-2 py-1.5 text-xs font-medium text-text-muted">حسب المستوى</div>
                      <SelectItem value="vip_only">عملاء VIP فقط</SelectItem>

                      <div className="px-2 py-1.5 text-xs font-medium text-text-muted">حسب الخدمة</div>
                      <SelectItem value="ats_only">سيرة ذاتية ATS</SelectItem>
                      <SelectItem value="standard_cv_only">سيرة ذاتية Standard</SelectItem>
                      <SelectItem value="linkedin_only">تحسين بروفايل لينكدإن</SelectItem>
                      <SelectItem value="europass_only">سيرة ذاتية Europass</SelectItem>
                      <SelectItem value="gulf_cv_only">سيرة ذاتية بنمط الخليج</SelectItem>
                      <SelectItem value="portfolio_only">بورتفوليو أعمال</SelectItem>
                      <SelectItem value="job_applications_only">تنسيق وتجهيز 10 مواقع توظيف</SelectItem>
                      <SelectItem value="cv_edit_only">تعديل/تحسين السيرة</SelectItem>
                    </>
                  )}
                </SelectContent>
              </Select>
              {audienceSource === 'conversations' && (
                <p className="text-xs text-text-muted mt-1.5">
                  {CONVERSATION_SEGMENTS.find((s) => s.key === audienceType)?.desc}
                </p>
              )}
            </div>

            {previewLoading ? (
              <Skeleton className="h-20 w-full" />
            ) : preview && isHandoff ? (
              /* Hot / ready-to-buy → hand off to a human via the Queue page (no bulk send) */
              <Card className="bg-warning/10 border-warning/30">
                <CardContent className="p-4 space-y-2 text-sm">
                  <p className="font-medium text-warning flex items-center gap-1.5">
                    <Flame className="h-4 w-4" /> {fmtNumber(preview.totalClients)} عميل جاهز للشراء دلوقتي
                  </p>
                  <p className="text-text-muted">
                    دي شريحة <strong>تحويل لموظف</strong> — مش بث جماعي. أقوى فرصة بيع بتتقفل بموظف بشري،
                    والـAI بيتابعهم برضه جوّه النافذة. حوّلهم من صفحة الطابور.
                  </p>
                </CardContent>
              </Card>
            ) : preview && (
              <Card className="bg-surface">
                <CardContent className="p-4 space-y-1 text-sm">
                  <p>👥 هيتبعتلهم القالب: <strong>{fmtNumber(preview.eligibleCount)}</strong> {audienceSource === 'conversations' ? 'محادثة' : 'عميل'}</p>
                  <p>💰 التكلفة المتوقعة: <strong>~{fmtNumber(preview.estimatedCost || 0)}</strong> جنيه</p>
                  {audienceSource === 'conversations' && (preview.excludedInWindowAi ?? 0) > 0 && (
                    <p className="text-info">🤖 {fmtNumber(preview.excludedInWindowAi ?? 0)} لسه جوّه نافذة الـ24 ساعة — المتابعة التلقائية بتكلّمهم (مستبعدين)</p>
                  )}
                  {preview.excludedRecent > 0 && (
                    <p className="text-warning">⏳ {fmtNumber(preview.excludedRecent)} اتبعتلهم حملة قريّب (آخر 14 يوم / 30 يوم لنفس الفلتر) — مستبعدين</p>
                  )}
                  {preview.excludedOptout > 0 && (
                    <p className="text-warning">🚫 {fmtNumber(preview.excludedOptout)} ألغوا الاشتراك — مستبعدين</p>
                  )}
                  {audienceSource === 'conversations' && preview.eligibleCount === 0 && (
                    <p className="text-text-muted pt-1">مفيش محادثات مؤهلة للإرسال في الشريحة دي حالياً.</p>
                  )}

                  {/* Recipient cap (Problem 3): send to the FIRST N ordered OLDEST-FIRST. */}
                  {preview.eligibleCount > 0 && (
                    <div className="pt-2 space-y-1">
                      <Label htmlFor="recipient-limit">عدد المستلمين</Label>
                      <Input
                        id="recipient-limit"
                        type="number"
                        min={0}
                        max={preview.eligibleCount}
                        value={recipientLimit ?? 0}
                        onChange={(e) => {
                          const v = parseInt(e.target.value, 10);
                          if (Number.isNaN(v)) { setRecipientLimit(0); return; }
                          setRecipientLimit(Math.max(0, Math.min(v, preview.eligibleCount)));
                        }}
                        className="mt-1 w-32"
                      />
                      <p className="text-xs text-text-muted">هيتبعت لأول {fmtNumber(recipientLimit ?? 0)} (الأقدم أولاً)</p>
                    </div>
                  )}
                </CardContent>
              </Card>
            )}

            <div className="flex justify-end">
              {!isHandoff && (<Button
                  onClick={() => setStep(2)}
                  disabled={!name.trim() || !preview || preview.eligibleCount === 0 || (recipientLimit ?? 0) <= 0}
                >
                  التالي
                  <ArrowLeft className="h-4 w-4 me-2" />
                </Button>)}
            </div>
          </div>
        )}

        {/* Step 2: Choose Template */}
        {step === 2 && (
          <div className="space-y-4">
            {templatesLoading ? (
              <div className="space-y-3">
                {[1, 2, 3].map(i => <Skeleton key={i} className="h-24 w-full" />)}
              </div>
            ) : templates.length === 0 ? (
              <Card className="bg-warning/10 border-warning/30">
                <CardContent className="p-4 text-sm">
                  <p className="font-medium text-warning flex items-center gap-2">
                    <AlertTriangle className="h-4 w-4" />
                    لا توجد Templates معتمدة من Meta
                  </p>
                  {templatesWarning && (
                    <p className="mt-2 text-danger text-xs bg-danger/10 p-2 rounded">
                      خطأ من API: {templatesWarning}
                    </p>
                  )}
                  <ol className="mt-2 space-y-1 text-text-muted list-decimal list-inside">
                    <li>افتح business.facebook.com</li>
                    <li>WhatsApp Manager ← Message Templates ← Create Template</li>
                    <li>اختر Category: Marketing</li>
                    <li>اكتب الرسالة بالعربي مع المتغيرات</li>
                    <li>انتظر الموافقة (دقائق لـ 24 ساعة)</li>
                  </ol>
                  <Button
                    variant="outline"
                    size="sm"
                    className="mt-3"
                    onClick={() => fetchTemplates()}
                  >
                    <RefreshCw className="h-3 w-3 ms-1" />
                    إعادة المحاولة
                  </Button>
                </CardContent>
              </Card>
            ) : (
              <div className="space-y-3 max-h-[400px] overflow-y-auto">
                {templates.map(t => (
                  <Card
                    key={t.id}
                    className={`cursor-pointer transition-all hover:border-primary ${
                      selectedTemplate?.id === t.id ? 'border-primary ring-2 ring-primary/20' : ''
                    }`}
                    onClick={() => {
                      setSelectedTemplate(t);
                      setHeaderImageFile(null);
                      setHeaderImageUrl(null);
                      setHeaderImageError(null);
                    }}
                  >
                    <CardContent className="p-4">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex-1 min-w-0">
                          <p className="font-medium">{t.name}</p>
                          <p className="text-xs text-text-muted mt-1">
                            اللغة: {t.language} | الفئة: {t.category}
                          </p>
                          <p className="text-sm mt-2 text-text-muted line-clamp-3 whitespace-pre-wrap">
                            {getTemplateBody(t) || '(بدون نص)'}
                          </p>
                        </div>
                        {getQualityBadge(t)}
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}

            {hasMediaHeader && (
              <div className="space-y-2 p-3 rounded-lg border border-warning/30 bg-warning/10">
                <Label className="text-warning">
                  صورة الهيدر (مطلوب للقالب ده)
                </Label>
                <Input
                  type="file"
                  accept="image/jpeg,image/png"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    if (!['image/jpeg', 'image/png', 'image/jpg'].includes(file.type)) {
                      setHeaderImageError('نوع الملف غير مدعوم. الأنواع المسموحة: JPG, PNG');
                      return;
                    }
                    setHeaderImageError(null);
                    setHeaderImageUrl(URL.createObjectURL(file));
                    try {
                      const compressed = await compressHeaderImage(file);
                      setHeaderImageFile(compressed);
                      setHeaderImageUrl(URL.createObjectURL(compressed));
                    } catch {
                      setHeaderImageError('فشل في ضغط الصورة — برجاء المحاولة بصورة أصغر');
                      setHeaderImageFile(null);
                    }
                  }}
                  className="mt-1"
                />
                {headerImageError && (
                  <p className="text-xs text-danger">{headerImageError}</p>
                )}
                {headerImageUrl && (
                  <img
                    src={headerImageUrl}
                    alt="معاينة الهيدر"
                    className="max-h-32 rounded-lg border border-border mt-1"
                  />
                )}
                <p className="text-xs text-text-muted">
                  JPG أو PNG، يتم ضغط الصورة تلقائيًا (حد أقصى 4 ميجابايت)
                </p>
              </div>
            )}

            <div className="flex justify-between">
              <Button variant="outline" onClick={() => setStep(1)}>
                <ArrowRight className="h-4 w-4 ms-2" />
                السابق
              </Button>
              <Button onClick={() => setStep(3)} disabled={!selectedTemplate || (hasMediaHeader && !headerImageFile)}>
                التالي
                <ArrowLeft className="h-4 w-4 me-2" />
              </Button>
            </div>
          </div>
        )}

        {/* Step 3: Preview & Confirm */}
        {step === 3 && selectedTemplate && (
          <div className="space-y-4">
            {/* Message Preview */}
            <Card className="bg-success/10 border-success/30">
              <CardContent className="p-4">
                <p className="text-xs text-text-muted mb-2">📱 معاينة الرسالة</p>
                {headerImageUrl && (
                  <img
                    src={headerImageUrl}
                    alt="صورة الهيدر"
                    className="max-h-40 rounded-lg border border-border mb-2"
                  />
                )}
                <div className="bg-surface rounded-lg p-3 border border-border text-sm whitespace-pre-wrap">
                  {getTemplateBody(selectedTemplate)}
                </div>
              </CardContent>
            </Card>

            {/* Summary */}
            <Card className="rounded-2xl border border-border bg-surface shadow-sm">
              <CardContent className="p-4 space-y-2 text-sm">
                <h3 className="font-semibold mb-2">📊 ملخص الحملة</h3>
                <div className="grid grid-cols-2 gap-2">
                  <p className="text-text-muted">الاسم:</p>
                  <p className="font-medium">{name}</p>
                  <p className="text-text-muted">الجمهور:</p>
                  <p className="font-medium">{AUDIENCE_LABELS[audienceType]}</p>
                  <p className="text-text-muted">العدد:</p>
                  <p className="font-medium">{fmtNumber(recipientLimit ?? preview?.eligibleCount ?? 0)} عميل</p>
                  <p className="text-text-muted">الـ Template:</p>
                  <p className="font-medium">{selectedTemplate.name}</p>
                  <p className="text-text-muted">التكلفة المتوقعة:</p>
                  <p className="font-medium">~{fmtNumber(Math.round((preview?.estimatedCost || 0) * (recipientLimit ?? preview?.eligibleCount ?? 0) / Math.max(1, preview?.eligibleCount || 1)))} جنيه</p>
                </div>
                <hr className="my-2" />
                <div className="text-xs text-text-muted space-y-1">
                  <p>⚙️ حجم الدفعة: 20 رسالة | الانتظار: 5 ثواني</p>
                  <p>🛑 إيقاف تلقائي لو Block {'>'} 5%</p>
                </div>
              </CardContent>
            </Card>

            <div className="flex justify-between">
              <Button variant="outline" onClick={() => setStep(2)}>
                <ArrowRight className="h-4 w-4 ms-2" />
                السابق
              </Button>
              <Button onClick={() => setStep(4)} className="bg-success text-primary-foreground hover:bg-success/90" disabled={hasMediaHeader && !headerImageFile}>
                <CheckCircle2 className="h-4 w-4 ms-2" />
                تأكيد وإرسال
              </Button>
            </div>
          </div>
        )}

        {/* Step 4: Sending */}
        {step === 4 && (
          <div className="space-y-4">
            {!sendResult && !sending && (
              <div className="text-center py-6">
                <p className="text-lg mb-4">هل أنت متأكد من إرسال الحملة؟</p>
                <p className="text-text-muted text-sm mb-6">
                  سيتم إرسال <strong>{fmtNumber(recipientLimit ?? preview?.eligibleCount ?? 0)}</strong> رسالة
                  بتكلفة تقريبية <strong>~{fmtNumber(Math.round((preview?.estimatedCost || 0) * (recipientLimit ?? preview?.eligibleCount ?? 0) / Math.max(1, preview?.eligibleCount || 1)))}</strong> جنيه
                </p>
                <div className="flex justify-center gap-3">
                  <Button variant="outline" onClick={() => setStep(3)}>
                    رجوع
                  </Button>
                  <Button onClick={handleSend} className="bg-success hover:bg-success/90">
                    <Send className="h-4 w-4 ms-2" />
                    إرسال الآن
                  </Button>
                </div>
              </div>
            )}

            {sending && (
              <div className="text-center py-12">
                <Loader2 className="h-12 w-12 animate-spin mx-auto mb-4 text-primary" />
                <p className="text-lg font-medium">جاري الإرسال...</p>
                <p className="text-sm text-text-muted mt-2">
                  يرجى عدم إغلاق هذه الصفحة
                </p>
              </div>
            )}

            {sendResult && (
              <div className="text-center py-6">
                {sendResult.status === 'completed' ? (
                  <CheckCircle2 className="h-16 w-16 text-success mx-auto mb-4" />
                ) : sendResult.status === 'paused' ? (
                  <Pause className="h-16 w-16 text-warning mx-auto mb-4" />
                ) : (
                  <XCircle className="h-16 w-16 text-danger mx-auto mb-4" />
                )}
                <p className="text-lg font-medium mb-2">
                  {sendResult.status === 'completed' ? 'تم الإرسال بنجاح!' :
                   sendResult.status === 'paused' ? 'الحملة متوقفة' : 'حدث خطأ'}
                </p>
                {sendResult.sent !== undefined && (
                  <p className="text-sm text-text-muted">
                    ✅ اتبعت: {fmtNumber(sendResult.sent)}
                    {sendResult.failed ? ` | ❌ فشلت: ${fmtNumber(sendResult.failed)}` : ''}
                  </p>
                )}
                <Button onClick={onClose} className="mt-6">
                  إغلاق
                </Button>
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ============================================
// Campaign Detail Dialog
// ============================================

function CampaignDetail({
  open, onClose, data, loading, isAdmin, broadcastId,
}: {
  open: boolean;
  onClose: () => void;
  data: { broadcast: BroadcastItem; recipients: RecipientItem[] } | null;
  loading: boolean;
  isAdmin: boolean;
  broadcastId: string;
}) {
  const [pausing, setPausing] = useState(false);

  const handlePause = async () => {
    setPausing(true);
    try {
      await apiFetch('/api/whatsapp/broadcast', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'pause', broadcastId }),
      });
      onClose();
    } catch (err) {
      console.error('Pause error:', err);
    } finally {
      setPausing(false);
    }
  };

  const RECIPIENT_STATUS_LABEL: Record<string, { label: string; color: string }> = {
    pending: { label: 'معلق', color: 'text-text-muted' },
    sent: { label: 'اتبعت', color: 'text-info' },
    delivered: { label: 'وصلت', color: 'text-success' },
    read: { label: 'اتقرأت', color: 'text-success' },
    replied: { label: 'رد', color: 'text-primary' },
    failed: { label: 'فشلت', color: 'text-danger' },
  };

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto bg-surface border-border text-text min-w-0 [&_button]:min-h-11" dir="rtl">
        <DialogHeader>
          <DialogTitle>تفاصيل الحملة</DialogTitle>
        </DialogHeader>

        {loading || !data ? (
          <div className="space-y-3">
            {[1, 2, 3, 4].map(i => <Skeleton key={i} className="h-14 w-full" />)}
          </div>
        ) : (
          <div className="space-y-4">
            {/* Stats */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <MiniStat label="اتبعت" value={data.broadcast.stats?.sent || 0} icon={Send} />
              <MiniStat
                label="وصلت"
                value={`${fmtNumber(data.broadcast.stats?.delivered || 0)} (${
                  data.broadcast.stats?.sent
                    ? Math.round(((data.broadcast.stats?.delivered || 0) / data.broadcast.stats.sent) * 100)
                    : 0
                }%)`}
                icon={CheckCircle2}
              />
              <MiniStat
                label="اتقرأت"
                value={`${fmtNumber(data.broadcast.stats?.read || 0)} (${
                  data.broadcast.stats?.delivered
                    ? Math.round(((data.broadcast.stats?.read || 0) / data.broadcast.stats.delivered) * 100)
                    : 0
                }%)`}
                icon={Eye}
              />
              <MiniStat label="ردوا" value={data.broadcast.stats?.replied || 0} icon={MessageCircle} />
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <MiniStat label="فشلت" value={data.broadcast.stats?.failed || 0} icon={XCircle} />
              <MiniStat label="إلغاء" value={data.broadcast.stats?.optedOut || 0} icon={AlertTriangle} />
              <MiniStat label="Block" value={data.broadcast.stats?.blocked || 0} icon={XCircle} />
              <MiniStat label="التكلفة" value={`${fmtNumber(data.broadcast.actualCost || data.broadcast.estimatedCost || 0)} ج`} icon={DollarSign} />
            </div>

            {/* Pause button for sending campaigns */}
            {isAdmin && data.broadcast.status === 'sending' && (
              <Button
                variant="outline"
                className="border-warning text-warning"
                onClick={handlePause}
                disabled={pausing}
              >
                {pausing ? <Loader2 className="h-4 w-4 animate-spin ms-2" /> : <Pause className="h-4 w-4 ms-2" />}
                إيقاف الحملة
              </Button>
            )}

            {/* Recipients table */}
            <Card className="rounded-2xl border border-border bg-surface shadow-sm">
              <CardHeader>
                <CardTitle className="text-base">المستلمين ({fmtNumber(data.recipients.length)})</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="overflow-x-auto rounded-xl border border-border bg-surface max-h-[300px] overflow-y-auto">
                  <table className="w-full text-start text-xs [&_th]:whitespace-nowrap [&_td]:whitespace-nowrap">
                    <thead className="sticky top-0 z-10 bg-surface border-b border-border text-xs font-bold text-text-muted">
                      <tr className="border-b border-border text-text-muted">
                        <th className="text-start py-2 px-2 font-bold text-text-muted">الاسم</th>
                        <th className="text-start py-2 px-2 font-bold text-text-muted">الرقم</th>
                        <th className="text-start py-2 px-2 font-bold text-text-muted">الحالة</th>
                        <th className="text-start py-2 px-2 font-bold text-text-muted hidden sm:table-cell">التاريخ</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.recipients.map(r => {
                        const st = RECIPIENT_STATUS_LABEL[r.status] || RECIPIENT_STATUS_LABEL.pending;
                        return (
                          <tr key={r.id} className="border-b border-border hover:bg-primary/5 transition-colors">
                            <td className="py-2 px-2">{r.clientName}</td>
                            <td className="py-2 px-2 font-mono text-xs" dir="ltr">{r.clientPhone}</td>
                            <td className={`py-2 px-2 font-medium ${st.color}`}>
                              {st.label}
                              {r.errorMessage && (
                                <span className="block text-xs text-danger mt-0.5">{r.errorMessage}</span>
                              )}
                            </td>
                            <td className="py-2 px-2 hidden sm:table-cell text-xs text-text-muted">
                              {r.sentAt?._seconds
                                ? new Date(r.sentAt._seconds * 1000).toLocaleTimeString('ar-EG-u-nu-latn')
                                : '—'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </CardContent>
            </Card>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function MiniStat({ label, value, icon: Icon }: { label: string; value: string | number; icon: React.ElementType }) {
  return (
    <div className="rounded-xl border border-border bg-surface p-3 text-center">
      <Icon className="h-4 w-4 mx-auto text-text-muted mb-1" />
      <p className="text-lg font-bold text-text tabular-nums">{typeof value === 'number' ? fmtNumber(value) : value}</p>
      <p className="text-xs text-text-muted">{label}</p>
    </div>
  );
}
