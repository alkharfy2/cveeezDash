'use client';
import { useBrandRegistry } from '@/lib/brands/use-brand-registry';
import { activeBrands } from '@/lib/brands/registry';
import { apiFetch } from '@/lib/api-client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { useUser } from '@/firebase';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  Loader2, Plus, ArrowLeft, Play, Pause, X, Users, Send, AlertTriangle,
  Eye, Hammer, Trash2, MessageSquare, Pencil, ImagePlus, ShieldAlert, ChevronDown, ChevronUp,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { settingsRiskFlags, worstLevel, type RiskFlag, type RiskLevel } from '@/lib/gateway/campaign-risk-rules';
import { CAPTION_MAX_LENGTH, estimateMaxLength } from '@/lib/gateway/campaign-template';

interface GwSession { brandId?: string; name: string; status?: string; label?: string | null }
interface Variant { id: string; text: string; buttons: string[]; imageUrl?: string | null }
type Source = 'gateway' | 'official_first_contact';
interface Campaign {
  id: string; brandId?: string; name: string; status: string; mode: string;
  sessions: string[]; variants: Variant[]; salutations: string[];
  imageUrl?: string | null;
  audience: { numberLabels: string[]; maxRecipients: number; source?: Source; firstContactDailyCap?: number };
  pacing: {
    minGapSec: number; maxGapSec: number; perNumberDailyCap: number; perNumberMinGapSec: number;
    allowedHours: { start: number; end: number };
  };
  stats: { total: number; pending: number; sent: number; failed: number; skipped: number; replied: number; optedOut?: number };
  haltedReason?: string | null;
  lastTickReason?: string | null;
  startedAt?: { seconds: number } | null;
  removedNumberLabels?: string[];
  editedAt?: { seconds: number } | null;
  editedByName?: string | null;
  editCount?: number;
}
interface NumberRisk {
  key: string; label: string; level: RiskLevel; flags: RiskFlag[];
  stats: { sent: number; replied: number; delivered: number; undelivered: number; stops: number };
  status: string | null; todayAutomatedSends: number; removed: boolean; pendingWhileDown: number | null;
}
interface CampaignRisk { level: RiskLevel; numbers: NumberRisk[]; settings: RiskFlag[] }
interface PreviewSample { tier: string; usedName: boolean; length: number; text: string; salutation: string | null; variantId: string }
interface PreviewResult {
  total: number; scanned: number; withName: number; withNamePercent: number; knownCount: number;
  excluded: Record<string, number>; warnings: string[]; tiers: Record<string, number>;
  issues: Record<string, { level: string; message: string }[]>;
  samples: PreviewSample[];
}

const STATUS_LABEL: Record<string, string> = {
  draft: 'مسودة', ready: 'جاهزة', running: 'شغالة', paused: 'متوقفة',
  halted: 'وقفت أوتوماتيك', completed: 'خلصت', cancelled: 'ملغية',
};
const STATUS_COLOR: Record<string, string> = {
  draft: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  ready: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300',
  running: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300',
  paused: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300',
  halted: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300',
  completed: 'bg-cyan-100 text-cyan-700 dark:bg-cyan-900/30 dark:text-cyan-300',
  cancelled: 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400',
};
const EXCLUSION_LABEL: Record<string, string> = {
  group_or_broadcast: 'جروبات وقوايم بث',
  own_company_number: 'أرقامنا إحنا',
  opted_out: 'قالوا «قف»',
  active_recently: 'محادثة نشطة آخر 72 ساعة',
  campaign_recently: 'اتبعتلهم حملة قريب',
  staff_number: 'أرقام موظفين',
  open_task: 'عندهم مهمة شغالة',
  tier_filtered: 'برّه الشريحة المختارة',
  stale_activity: 'نشاطهم قديم أوي',
  duplicate: 'مكرر / مش ممكن نميّزه',
  no_address: 'مفيش عنوان صالح',
  over_cap: 'زيادة عن سقف الحملة',
};
const TIER_LABEL: Record<string, string> = {
  inbound_last: '🟢 العميل آخر واحد بعت',
  outbound_last: '🟡 إحنا آخر واحد بعتنا',
  no_history: '🟠 مفيش تاريخ رسايل',
};

/** ترجمة أسباب النبضة لكلام مفهوم — التشخيص لازم يبان في الواجهة مش في اللوجات. */
const TICK_REASON_LABEL: Record<string, string> = {
  sent: '✅ اتبعتت',
  no_recipients_ready: 'مفيش مستلم جاهز دلوقتي',
  all_skipped: 'كل اللي جه دوره اتخطى (نشط / قال قف / عنده مهمة)',
  skip_budget_exhausted: 'تخطينا كتير في نبضة واحدة — بيكمّل في اللي بعدها',
  send_failed: '⚠️ آخر إرسال فشل',
  session_threw: '⚠️ خطأ غير متوقع على الرقم',
  auto_halted_risk: '⛔ وقفت أوتوماتيك على مؤشر خطر حظر',
  auto_halted_number_down: '⛔ وقفت: رقم خرج من واتساب وسط الحملة',
  all_numbers_down: '⛔ كل أرقام الحملة خارج واتساب دلوقتي',
  waiting_on_down_numbers: 'الأرقام الشغالة خلّصت دورها — الباقي مستني على أرقام خارج واتساب',
};

function describeTickReason(reason: string): string {
  // «برّه الوقت» هي أكتر حالة بتخلي الأدمن يسأل «ليه مبعتتش؟» — لازم تقول
  // الساعة الحالية والنافذة المسموحة، مش بس «برّه الوقت».
  const hours = reason.match(/^outside_hours_(\d+)_of_(\d+)-(\d+)$/);
  if (hours) {
    return `⏳ برّه ساعات الإرسال — الساعة دلوقتي ${hours[1]} والمسموح من ${hours[2]} لـ ${hours[3]} (بتوقيت القاهرة). هتبدأ لوحدها.`;
  }
  if (reason === 'outside_allowed_days') return '⏳ النهاردة مش من الأيام المسموحة';
  if (reason === 'no_live_sessions') return '⛔ مفيش رقم شغّال للحملة دي';
  if (reason.startsWith('slot_denied_daily_cap')) return 'الرقم وصل سقفه اليومي — هيكمّل بكرة';
  if (reason.startsWith('slot_denied_number_min_gap')) return 'مستني فجوة الرقم تعدّي';
  if (reason.startsWith('slot_denied_number_halted')) return '⚠️ الرقم موقوف بعد فشل متكرر';
  if (reason.startsWith('slot_denied')) return `الرقم مش فاضي (${reason.replace('slot_denied_', '')})`;
  if (reason.startsWith('fc_first_contact_cap')) return 'سقف «الرسايل الأولى» النهارده خلص — هيكمّل بكرة';
  return reason;
}

interface Recipient {
  id: string; name: string | null; rawName: string | null; phone: string | null;
  conversationId: string | null; tier: string; status: string; numberLabel?: string | null;
  deliveryState?: string | null;
  skipReason?: string | null; error?: string | null; variantIndex: number;
  sentAt?: { seconds: number } | null; repliedAt?: { seconds: number } | null; stoppedAt?: { seconds: number } | null;
}

const REC_STATUS: Record<string, { label: string; cls: string }> = {
  pending: { label: 'في الطابور', cls: 'text-slate-500' },
  sending: { label: 'بيتبعت…', cls: 'text-blue-600' },
  sent: { label: 'اتبعت', cls: 'text-emerald-600' },
  failed: { label: 'فشل', cls: 'text-red-600' },
  skipped: { label: 'اتخطى', cls: 'text-amber-600' },
};
const REC_FILTERS: Array<{ key: string; label: string }> = [
  { key: '', label: 'الكل' },
  { key: 'sent', label: 'اتبعت' },
  { key: 'pending', label: 'مستني' },
  { key: 'skipped', label: 'اتخطى' },
  { key: 'failed', label: 'فشل' },
];

const SKIP_LABEL: Record<string, string> = {
  own_company_number: 'رقم بتاعنا',
  staff_number: 'موظف',
  opted_out: 'قال «قف»',
  active_conversation: 'محادثة شغالة دلوقتي',
  recent_campaign: 'اتبعتله حملة قريب',
  open_task: 'عنده مهمة شغالة',
  guards_unavailable: 'تعذّر التحقق — هيتعاد',
  empty_render: 'القالب طلع فاضي',
  number_removed: 'الرقم اتشال من الحملة',
};

const LEVEL_UI: Record<RiskLevel, { dot: string; text: string; box: string }> = {
  ok: {
    dot: '🟢', text: 'مفيش علامات خطر',
    box: 'border-emerald-200 bg-emerald-50/60 dark:border-emerald-900/40 dark:bg-emerald-950/20',
  },
  watch: {
    dot: '🟠', text: 'فيه علامات تستاهل انتباه',
    box: 'border-amber-300 bg-amber-50 dark:border-amber-900/50 dark:bg-amber-950/30',
  },
  danger: {
    dot: '🔴', text: 'فيه خطر حظر — اقرا قبل ما تكمّل',
    box: 'border-red-300 bg-red-50 dark:border-red-900/50 dark:bg-red-950/30',
  },
};

function fmtTime(ts?: { seconds: number } | null): string {
  if (!ts?.seconds) return '—';
  return new Date(ts.seconds * 1000).toLocaleString('ar-EG', {
    timeZone: 'Africa/Cairo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
  });
}

const pct = (n: number, d: number) => (d > 0 ? `${Math.round((n / d) * 1000) / 10}%` : '—');

/** معرّف عرض جديد مايتكررش — الحذف ثم الإضافة كان بيطلّع نفس `v3` مرتين (نفس المفتاح في React). */
function nextVariantId(variants: Variant[]): string {
  const max = variants.reduce((m, v) => Math.max(m, Number(v.id.replace(/\D/g, '')) || 0), 0);
  return `v${max + 1}`;
}

interface FormState {
  brandId: string;
  name: string;
  source: Source;
  labels: string[];
  variants: Variant[];
  salutations: string[];
  maxRecipients: number;
  minGap: number;
  maxGap: number;
  dailyCap: number;
  perNumberGap: number; // ثواني — المتحكم الحقيقي في السرعة
  hourStart: number;
  hourEnd: number;
  /** تعديل حملة بدأت: أرقام هتتشال (مستنيينها بيتخطوا). */
  removeLabels: string[];
}

const DEFAULT_FORM: FormState = {
  brandId: '', name: '', source: 'gateway', labels: [],
  variants: [{ id: 'v1', text: '', buttons: [], imageUrl: null }],
  salutations: ['حضرتك', 'يا فندم'],
  maxRecipients: 30, minGap: 600, maxGap: 1200, dailyCap: 30, perNumberGap: 1800,
  hourStart: 10, hourEnd: 21, removeLabels: [],
};

function formFromCampaign(c: Campaign): FormState {
  return {
    brandId: c.brandId || 'cveeez', name: c.name,
    source: c.audience.source === 'official_first_contact' ? 'official_first_contact' : 'gateway',
    labels: [...c.audience.numberLabels],
    // صورة الحملة العامة (لو فيه) بتتنقل على العروض اللي مالهاش صورة — الواجهة بتعدّل صورة لكل عرض
    variants: c.variants.map((v) => ({ ...v, buttons: [...(v.buttons || [])], imageUrl: v.imageUrl || c.imageUrl || null })),
    salutations: [...c.salutations],
    maxRecipients: c.audience.maxRecipients,
    minGap: c.pacing.minGapSec,
    maxGap: c.pacing.maxGapSec,
    dailyCap: c.pacing.perNumberDailyCap,
    perNumberGap: c.pacing.perNumberMinGapSec,
    hourStart: c.pacing.allowedHours.start,
    hourEnd: c.pacing.allowedHours.end,
    removeLabels: [],
  };
}

export default function GatewayCampaignsPage() {
  const registry = useBrandRegistry();
  const { user, loading: userLoading } = useUser();
  const router = useRouter();
  const userRole = (user as { role?: string })?.role;

  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [risk, setRisk] = useState<Record<string, CampaignRisk>>({});
  const [sessions, setSessions] = useState<GwSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // النموذج: إنشاء (editing = null) أو تعديل حملة موجودة
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Campaign | null>(null);
  const [form, setForm] = useState<FormState>(DEFAULT_FORM);
  const setF = (patch: Partial<FormState>) => setForm((f) => ({ ...f, ...patch }));
  const [salInput, setSalInput] = useState('');
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [uploadingIdx, setUploadingIdx] = useState<number | null>(null);

  const editingStarted = !!editing && (!!editing.startedAt || editing.stats.sent > 0);

  // شاشة المستلمين — بتتفتح على حملة واحدة بالضغط، فمفيش تحميل زيادة قبل الطلب
  const [openId, setOpenId] = useState<string | null>(null);
  const [recFilter, setRecFilter] = useState('');
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [recLoading, setRecLoading] = useState(false);
  const [riskOpen, setRiskOpen] = useState<Record<string, boolean>>({});

  const loadRecipients = async (id: string, status: string) => {
    setRecipients([]); setRecLoading(true);
    try {
      const res = await apiFetch(`/api/waha/campaigns/${id}${status ? `?status=${status}` : ''}`);
      const data = await res.json();
      if (!res.ok) { setErr(data.error || 'تعذّر تحميل المستلمين'); return; }
      setRecipients(data.recipients || []);
    } catch {
      setErr('تعذّر الاتصال بالخادم');
    } finally {
      setRecLoading(false);
    }
  };

  const toggleRecipients = async (id: string) => {
    if (openId === id) { setOpenId(null); setRecipients([]); return; }
    setOpenId(id); setRecFilter('');
    await loadRecipients(id, '');
  };

  useEffect(() => {
    if (!userLoading && (!user || userRole !== 'admin')) router.push('/dashboard');
  }, [user, userLoading, userRole, router]);

  const load = useCallback(async () => {
    setLoading(true); setErr(null);
    try {
      const [cRes, sRes] = await Promise.all([
        apiFetch('/api/waha/campaigns'),
        apiFetch('/api/waha/sessions'),
      ]);
      if (cRes.ok) {
        const data = await cRes.json();
        setCampaigns(data.campaigns || []);
        setRisk(data.risk || {});
      } else {
        setErr('تعذّر تحميل الحملات');
      }
      if (sRes.ok) setSessions((await sRes.json()).sessions || []);
    } catch {
      setErr('تعذّر الاتصال بالخادم');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { if (userRole === 'admin') load(); }, [userRole, load]);

  // الأرقام الشغالة بس — رقم واقع مش هينفع يبعت
  const liveLabels = useMemo(() => {
    const s = new Set<string>();
    for (const x of sessions) if (x.status === 'WORKING' && x.label && x.brandId === form.brandId && registry.find(b => b.id === x.brandId)?.status !== 'stopped') s.add(x.label);
    return [...s].sort();
  }, [sessions, registry, form.brandId]);

  const estimatedDays = useMemo(() => {
    if (!preview?.total) return null;
    const hoursPerDay = Math.max(1, form.hourEnd - form.hourStart);
    const numbers = Math.max(1, form.labels.length);
    // ⚠️ **الفجوتين مع بعض** بيحكموا المعدّل، مش فجوة الفليت لوحدها:
    // فيه فجوة على مستوى الفليت (10-20د) وفجوة على نفس الرقم (30د افتراضي).
    // برقم واحد، فجوة الرقم هي المسيطرة — والتقدير القديم كان بيحسب بفجوة
    // الفليت بس فبيقول «يوم» والحقيقة يومين. والسقف اليومي بيقصّ الاتنين.
    const fleetGapMin = (form.minGap + form.maxGap) / 2 / 60;
    const perNumberGapMin = form.perNumberGap / 60;
    const effectiveGapMin = Math.max(fleetGapMin, perNumberGapMin / numbers);
    const byPace = Math.floor((hoursPerDay * 60) / effectiveGapMin);
    const byCap = form.dailyCap * numbers;
    const perDay = Math.max(1, Math.min(byPace, byCap));
    return Math.ceil(preview.total / perDay);
  }, [preview?.total, form.hourStart, form.hourEnd, form.minGap, form.maxGap, form.labels.length, form.dailyCap, form.perNumberGap]);

  // تحذيرات الإعدادات **وقت الكتابة** — نفس القواعد اللي السيرفر بيحكم بيها
  const settingsFlags = useMemo(() => settingsRiskFlags({
    pacing: {
      perNumberDailyCap: form.dailyCap,
      perNumberMinGapSec: form.perNumberGap,
      allowedHours: { start: form.hourStart, end: form.hourEnd },
    },
    variants: form.variants,
    source: form.source,
  }), [form.dailyCap, form.perNumberGap, form.hourStart, form.hourEnd, form.variants, form.source]);

  const updateVariant = (i: number, patch: Partial<Variant>) =>
    setForm((f) => ({ ...f, variants: f.variants.map((x, j) => (j === i ? { ...x, ...patch } : x)) }));

  const openCreate = () => {
    setEditing(null); setForm({ ...DEFAULT_FORM, brandId: activeBrands(registry)[0]?.id || '' }); setPreview(null); setErr(null); setMsg(null);
    setFormOpen(true);
  };

  const openEdit = (c: Campaign) => {
    setEditing(c); setForm(formFromCampaign(c)); setPreview(null); setErr(null); setMsg(null);
    setFormOpen(true);
    if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const closeForm = () => { setFormOpen(false); setEditing(null); setPreview(null); };

  const uploadImage = async (i: number, file: File) => {
    if (!['image/jpeg', 'image/png'].includes(file.type)) { setErr('الصورة لازم تبقى JPG أو PNG (webp بيوصل ستيكر)'); return; }
    if (file.size > 5 * 1024 * 1024) { setErr('الصورة أكبر من 5 ميجا'); return; }
    setUploadingIdx(i); setErr(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await apiFetch('/api/waha/campaigns/upload-image', { method: 'POST', body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.url) { setErr(data.error || 'فشل رفع الصورة'); return; }
      updateVariant(i, { imageUrl: data.url });
    } catch {
      setErr('تعذّر الاتصال بالخادم');
    } finally {
      setUploadingIdx(null);
    }
  };

  const runPreview = async () => {
    if (form.labels.length === 0) { setErr('اختار رقم واحد على الأقل'); return; }
    setPreviewing(true); setErr(null); setPreview(null);
    try {
      const res = await apiFetch('/api/waha/campaigns/preview', {
        method: 'POST',
        body: JSON.stringify({
          brandId: form.brandId, source: form.source,
          numberLabels: form.labels, lastActivityDays: form.source === 'official_first_contact' ? 180 : null,
          maxRecipients: form.maxRecipients,
          includeUnimported: true, variants: form.variants, salutations: form.salutations, sampleSize: 5,
        }),
      });
      const data = await res.json();
      if (!res.ok) { setErr(data.error || 'فشل الحساب'); return; }
      setPreview(data);
    } catch {
      setErr('تعذّر الاتصال بالخادم');
    } finally {
      setPreviewing(false);
    }
  };

  const pacingBody = () => ({
    minGapSec: form.minGap, maxGapSec: form.maxGap, perNumberDailyCap: form.dailyCap,
    perNumberMinGapSec: form.perNumberGap, allowedHours: { start: form.hourStart, end: form.hourEnd },
  });

  const saveForm = async () => {
    setBusy('save'); setErr(null); setMsg(null);
    try {
      if (!editing) {
        const res = await apiFetch('/api/waha/campaigns', {
          method: 'POST',
          body: JSON.stringify({
            name: form.name, brandId: form.brandId, mode: form.labels.length > 1 ? 'rotate' : 'single',
            variants: form.variants, salutations: form.salutations,
            pacing: pacingBody(),
            audience: {
              source: form.source, numberLabels: form.labels,
              lastActivityDays: form.source === 'official_first_contact' ? 180 : null,
              maxRecipients: form.maxRecipients, includeUnimported: true, firstContactDailyCap: 5,
            },
          }),
        });
        const data = await res.json();
        if (!res.ok) { setErr(data.error || 'فشل الإنشاء'); return; }
        setMsg('الحملة اتعملت كمسودة — اضغط «ابنِ المستلمين» بعد كده');
        closeForm();
        await load();
        return;
      }

      if (form.removeLabels.length > 0) {
        const ok = window.confirm(
          `هتشيل الرقم ${form.removeLabels.join('، ')} من الحملة.\n` +
          'كل المستلمين المستنيين عليه هيتخطوا ومش هيتبعتلهم — ومالهاش رجعة.\nمتأكد؟',
        );
        if (!ok) return;
      }
      const body: Record<string, unknown> = {
        name: form.name, variants: form.variants, salutations: form.salutations,
        // الصورة بقت على كل عرض — صورة الحملة العامة القديمة (لو فيه) اتنقلت عليهم فوق
        imageUrl: null,
        pacing: pacingBody(),
      };
      if (!editingStarted) {
        body.audience = { numberLabels: form.labels, maxRecipients: form.maxRecipients, source: form.source };
      } else if (form.removeLabels.length) {
        body.removeNumberLabels = form.removeLabels;
      }
      const res = await apiFetch(`/api/waha/campaigns/${editing.id}`, { method: 'PUT', body: JSON.stringify(body) });
      const data = await res.json();
      if (!res.ok) { setErr(data.error || 'فشل حفظ التعديل'); return; }
      if (data.needsRebuild) {
        setMsg('اتحفظ — الجمهور اتغيّر فالحملة رجعت مسودة: اضغط «ابنِ المستلمين» تاني.');
      } else {
        const parts = (data.changed || []) as string[];
        setMsg(
          `اتحفظ${parts.length ? ` (${parts.join('، ')})` : ''}` +
          `${data.removedPending ? ` — اتخطى ${data.removedPending} مستلم على الأرقام اللي اتشالت` : ''}. ` +
          (editing.status === 'paused' || editing.status === 'halted'
            ? 'اضغط «استأنف» والحملة تكمّل من مكانها بالنسخة الجديدة.'
            : ''),
        );
      }
      closeForm();
      await load();
    } catch {
      setErr('تعذّر الاتصال بالخادم');
    } finally {
      setBusy(null);
    }
  };

  const act = async (c: Campaign, action: 'build' | 'running' | 'paused' | 'cancelled') => {
    if (action === 'cancelled') {
      const ok = window.confirm(
        `إلغاء «${c.name}» نهائي: كل المستلمين المستنيين (${c.stats.pending}) هيتمسحوا ومفيش استئناف بعده.\n` +
        'لو عايز توقف مؤقتًا استخدم «وقّف». متأكد من الإلغاء؟',
      );
      if (!ok) return;
    }
    // التشغيل الأول كمان: إعدادات خطرة (ساعات ليل، رسايل أولى) لازم تتقال قبل أول رسالة
    if (action === 'running') {
      const r = risk[c.id];
      const dangers = [
        ...(r?.numbers || []).filter((n) => !n.removed).flatMap((n) =>
          n.flags.filter((f) => f.level === 'danger').map((f) => `• رقم ${n.label}: ${f.message}`)),
        ...(r?.settings || []).filter((f) => f.level === 'danger').map((f) => `• ${f.message}`),
      ];
      const down = (r?.numbers || []).filter((n) => !n.removed && n.status && n.status !== 'WORKING');
      if (dangers.length || down.length) {
        const ok = window.confirm(
          '⚠️ فيه علامات خطر حظر على الحملة دي:\n\n' + dangers.slice(0, 8).join('\n') +
          (down.length
            ? `\n\nالأرقام الخارج واتساب (${down.map((n) => n.label).join('، ')}) هتتخطى ومستلميها هيستنوا.`
            : '') +
          '\n\nالأأمن: عدّل الحملة الأول (شيل الرقم الوحش، قصّر الرسالة، ضيّق الساعات). تكمّل برضه؟',
        );
        if (!ok) return;
      }
    }
    setBusy(c.id); setErr(null); setMsg(null);
    try {
      const res = action === 'build'
        ? await apiFetch(`/api/waha/campaigns/${c.id}/build`, { method: 'POST' })
        : await apiFetch(`/api/waha/campaigns/${c.id}`, { method: 'PATCH', body: JSON.stringify({ status: action }) });
      const data = await res.json();
      if (!res.ok) { setErr(data.error || 'الأمر فشل'); return; }
      if (action === 'build') {
        const skipped = Object.entries((data.excluded || {}) as Record<string, number>)
          .filter(([, v]) => v > 0)
          .map(([k, v]) => `${EXCLUSION_LABEL[k] || k}: ${v}`).join(' · ');
        setMsg(`اتبنى ${data.total} مستلم${skipped ? ` — اتستثنى: ${skipped}` : ''}`);
      } else {
        setMsg('تم');
      }
      await load();
    } catch {
      setErr('تعذّر الاتصال بالخادم');
    } finally {
      setBusy(null);
    }
  };

  /** «وقّف وعدّل» على حملة شغالة: الإيقاف الأول، وبعدين النموذج بالبيانات الحالية. */
  const pauseAndEdit = async (c: Campaign) => {
    setBusy(c.id); setErr(null); setMsg(null);
    try {
      const res = await apiFetch(`/api/waha/campaigns/${c.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'paused' }) });
      const data = await res.json();
      if (!res.ok) { setErr(data.error || 'تعذّر إيقاف الحملة'); return; }
      await load();
      openEdit({ ...c, status: 'paused' });
    } catch {
      setErr('تعذّر الاتصال بالخادم');
    } finally {
      setBusy(null);
    }
  };

  const pauseAll = async () => {
    const running = campaigns.filter((c) => c.status === 'running');
    if (running.length === 0) { setMsg('مفيش حملات شغالة'); return; }
    setBusy('all');
    let failed = 0;
    for (const c of running) {
      const res = await apiFetch(`/api/waha/campaigns/${c.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'paused' }) })
        .catch(() => null);
      if (!res?.ok) failed++;
    }
    setBusy(null);
    if (failed) setErr(`⚠️ ${failed} حملة ماتوقفتش — جرّب تاني`);
    setMsg(`اتوقفت ${running.length - failed} حملة`);
    await load();
  };

  if (userLoading || (userRole && userRole !== 'admin')) {
    return <div className="flex h-64 items-center justify-center"><Loader2 className="h-6 w-6 animate-spin" /></div>;
  }

  const formLevel = worstLevel(settingsFlags);

  return (
    <div className="space-y-4 p-4" dir="rtl">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Link href="/dashboard/whatsapp"><Button variant="ghost" size="sm"><ArrowLeft className="h-4 w-4" /></Button></Link>
          <h1 className="text-lg font-bold">حملات البوابة</h1>
          <Badge variant="outline" className="text-[11px]">أدمن فقط</Badge>
        </div>
        <div className="flex gap-2">
          <Button variant="destructive" size="sm" onClick={pauseAll} disabled={busy === 'all'}>
            {busy === 'all' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Pause className="h-4 w-4" />}
            <span className="mr-1">إيقاف كل الحملات</span>
          </Button>
          <Button size="sm" onClick={() => (formOpen && !editing ? closeForm() : openCreate())}>
            <Plus className="h-4 w-4" /><span className="mr-1">حملة جديدة</span>
          </Button>
        </div>
      </div>

      <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-[12px] leading-relaxed text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
        <AlertTriangle className="ml-1 inline h-4 w-4" />
        الحملات دي بتتبعت من <b>أرقام واتساب حقيقية</b> على بوابة غير رسمية. اللي بيحظر الرقم هو
        <b> البلاغات والبلوك والرسايل اللي محدش بيرد عليها</b> — مش السرعة بس. رسالة قصيرة بسؤال،
        بالنهار بس (10–21)، ≤ 30 رسالة/يوم للرقم، وراقب مؤشر الخطر تحت كل حملة. ابدأ دايمًا بعدد صغير وراقب 48 ساعة.
      </div>

      {msg && <div className="rounded-lg bg-emerald-50 p-2 text-[12px] text-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200">{msg}</div>}
      {err && <div className="rounded-lg bg-red-50 p-2 text-[12px] text-red-800 dark:bg-red-950/30 dark:text-red-200">{err}</div>}

      {formOpen && (
        <div className="space-y-4 rounded-lg border p-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">{editing ? `تعديل: ${editing.name}` : 'حملة جديدة'}</h2>
            <Button size="sm" variant="ghost" onClick={closeForm}><X className="h-4 w-4" /></Button>
          </div>

          {editing && (
            <div className="rounded-lg border border-cyan-300 bg-cyan-50 p-2 text-[11px] leading-relaxed text-cyan-900 dark:border-cyan-900/50 dark:bg-cyan-950/30 dark:text-cyan-200">
              {editingStarted ? (
                <>
                  الحملة دي بدأت: <b>{editing.stats.sent}</b> اتبعتلهم و<b>{editing.stats.pending}</b> مستنيين.
                  التعديل (النص، الأزرار، الصور، الألقاب، الإيقاع) بيطبّق على <b>المستنيين بس</b> — اللي اتبعتلهم مابيتلمسوش.
                  الجمهور مش بيتبني تاني (كان هيبعت تاني للي اتبعتلهم)، بس تقدر تشيل رقم.
                </>
              ) : (
                <>الحملة لسه ما بدأتش — تقدر تعدّل كل حاجة. لو غيّرت الأرقام أو العدد هترجع مسودة وتتبني تاني.</>
              )}
            </div>
          )}

          {!editing && <label>البراند<select value={form.brandId} onChange={e => setF({ brandId: e.target.value, labels: [] })}>{activeBrands(registry).map(b => <option key={b.id} value={b.id}>{b.label}</option>)}</select></label>}
          <div>
            <label className="text-[12px] font-medium">اسم الحملة (داخلي)</label>
            <Input value={form.name} onChange={(e) => setF({ name: e.target.value })} placeholder="مثلاً: عرض سبتمبر — رقم 38" />
          </div>

          {!editingStarted && (
            <div>
              <label className="text-[12px] font-medium">مصدر الجمهور</label>
              <div className="mt-1 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setF({ source: 'gateway' })}
                  className={`rounded-full border px-3 py-1 text-[12px] ${form.source === 'gateway' ? 'border-emerald-500 bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200' : 'border-slate-300 dark:border-slate-700'}`}
                >ناس كلّمت رقم البوابة</button>
                <button
                  type="button"
                  onClick={() => setF({ source: 'official_first_contact' })}
                  className={`rounded-full border px-3 py-1 text-[12px] ${form.source === 'official_first_contact' ? 'border-amber-500 bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200' : 'border-slate-300 dark:border-slate-700'}`}
                >⚠️ رسايل أولى — جمهور الرقم الرسمي</button>
              </div>
              {form.source === 'official_first_contact' && (
                <div className="mt-2 rounded-lg border border-amber-300 bg-amber-50 p-2 text-[11px] leading-relaxed text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
                  دول <b>عمرهم ما كلّموا رقم البوابة</b> — هيشوفوا رقم مجهول. ده أعلى سلوك
                  خطورة على الرقم. عشان كده:
                  <br />• سطر تعريف <b>إجباري</b> بيتحط قبل نصك (بيقول إحنا مين وإنهم كلمونا على الرسمي)
                  <br />• سقف يومي <b>منفصل</b> عن السقف العادي، بحد أقصى 10 لكل رقم
                  <br />• <b>تسخين إجباري</b>: رقم جديد بياخد 3/يوم ويوصل للسقف على أسبوعين
                  <br />• ابدأ بـ<b>50 كحد أقصى</b> وراقب نسبة «مـوصلتش» قبل ما توسّع
                </div>
              )}
            </div>
          )}

          <div>
            <label className="text-[12px] font-medium">الأرقام اللي هتبعت</label>
            {editingStarted ? (
              <div className="mt-1 space-y-1">
                <div className="flex flex-wrap gap-2">
                  {editing!.audience.numberLabels.map((l) => {
                    const removing = form.removeLabels.includes(l);
                    return (
                      <button
                        key={l}
                        type="button"
                        onClick={() => setF({ removeLabels: removing ? form.removeLabels.filter((x) => x !== l) : [...form.removeLabels, l] })}
                        className={`rounded-full border px-3 py-1 text-[12px] ${removing ? 'border-red-400 bg-red-50 text-red-700 line-through dark:bg-red-950/40 dark:text-red-300' : 'border-emerald-500 bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200'}`}
                        title={removing ? 'هيتشال — اضغط تاني للتراجع' : 'اضغط عشان توقف الإرسال من الرقم ده'}
                      >{l}{removing ? ' — هيتشال' : ''}</button>
                    );
                  })}
                </div>
                <p className="text-[11px] text-muted-foreground">
                  اضغط على رقم عشان توقف الإرسال منه (مستنيينه بيتخطوا). المستنيين مابيتنقلوش لرقم تاني عن قصد:
                  رسالة من رقم العميل عمره ما كلّمه = «رسالة أولى» وأخطر بكتير.
                </p>
              </div>
            ) : (
              <>
                <div className="mt-1 flex flex-wrap gap-2">
                  {liveLabels.length === 0 && <span className="text-[12px] text-muted-foreground">مفيش أرقام شغالة</span>}
                  {liveLabels.map((l) => (
                    <button
                      key={l}
                      type="button"
                      onClick={() => setF({ labels: form.labels.includes(l) ? form.labels.filter((x) => x !== l) : [...form.labels, l] })}
                      className={`rounded-full border px-3 py-1 text-[12px] ${form.labels.includes(l) ? 'border-emerald-500 bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200' : 'border-slate-300 dark:border-slate-700'}`}
                    >{l}</button>
                  ))}
                </div>
                {form.labels.length > 1 && (
                  <p className="mt-1 text-[11px] text-muted-foreground">أكتر من رقم = عجلة دوارة: كل رسالة من رقم مختلف بالدور.</p>
                )}
              </>
            )}
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <label className="text-[12px] font-medium">العروض ({form.variants.length})</label>
              {form.variants.length < 6 && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setF({ variants: [...form.variants, { id: nextVariantId(form.variants), text: '', buttons: [], imageUrl: null }] })}
                >
                  <Plus className="h-3 w-3" /><span className="mr-1">عرض</span>
                </Button>
              )}
            </div>
            {form.variants.map((v, i) => {
              const worst = estimateMaxLength({ id: v.id, text: v.text, buttons: v.buttons });
              const captionTooLong = !!v.imageUrl && worst > CAPTION_MAX_LENGTH;
              return (
                <div key={v.id} className="space-y-2 rounded border p-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium text-muted-foreground">
                      عرض {i + 1} · حتى ~{worst} حرف
                    </span>
                    {form.variants.length > 1 && (
                      <Button size="sm" variant="ghost" onClick={() => setF({ variants: form.variants.filter((_, j) => j !== i) })}>
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    )}
                  </div>
                  <Textarea
                    rows={4}
                    value={v.text}
                    onChange={(e) => updateVariant(i, { text: e.target.value })}
                    placeholder={'[أهلاً|إزيك] ((يا {{الاسم}}))، معاك cveeez.\nنزلنا [عرض|باقة] جديدة...'}
                  />
                  <Input
                    value={v.buttons.join(' | ')}
                    onChange={(e) => updateVariant(i, { buttons: e.target.value.split('|').map((b) => b.trim()).filter(Boolean) })}
                    placeholder="الأزرار مفصولة بـ | مثال: عايز التفاصيل | كام السعر | مش مهتم"
                  />

                  {/* صورة العرض — بتتبعت هي والنص في **رسالة واحدة** (النص كابشن) */}
                  <div className="flex flex-wrap items-center gap-2">
                    {v.imageUrl ? (
                      <>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={v.imageUrl} alt="" className="h-16 w-16 rounded border object-cover" />
                        <Button size="sm" variant="ghost" onClick={() => updateVariant(i, { imageUrl: null })}>
                          <X className="h-3 w-3" /><span className="mr-1 text-[11px]">شيل الصورة</span>
                        </Button>
                        {form.variants.length > 1 && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setF({ variants: form.variants.map((x) => ({ ...x, imageUrl: v.imageUrl })) })}
                          >
                            <span className="text-[11px]">نفس الصورة لكل العروض</span>
                          </Button>
                        )}
                      </>
                    ) : (
                      <label className="inline-flex cursor-pointer items-center gap-1 rounded border border-dashed px-2 py-1 text-[11px] text-muted-foreground hover:bg-slate-50 dark:hover:bg-slate-800/50">
                        {uploadingIdx === i ? <Loader2 className="h-3 w-3 animate-spin" /> : <ImagePlus className="h-3 w-3" />}
                        {uploadingIdx === i ? 'بيترفع…' : 'أضف صورة للعرض (JPG/PNG)'}
                        <input
                          type="file"
                          accept="image/jpeg,image/png"
                          className="hidden"
                          disabled={uploadingIdx !== null}
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            e.target.value = '';
                            if (file) uploadImage(i, file);
                          }}
                        />
                      </label>
                    )}
                  </div>
                  {captionTooLong && (
                    <div className="text-[11px] text-red-600">
                      ⛔ مع الصورة النص بيبقى كابشن وحده الأقصى {CAPTION_MAX_LENGTH} حرف — العرض ده ممكن يوصل {worst}. قصّره.
                    </div>
                  )}

                  {preview?.issues?.[v.id]?.map((iss, k) => (
                    <div key={k} className={`text-[11px] ${iss.level === 'error' ? 'text-red-600' : 'text-amber-600'}`}>
                      {iss.level === 'error' ? '⛔' : '⚠️'} {iss.message}
                    </div>
                  ))}
                </div>
              );
            })}
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              <b>المتغيّرات:</b> <code>{'{{الاسم}}'}</code> و<code>{'{{اللقب}}'}</code> ·
              <b> بدائل:</b> <code>[أهلاً|إزيك]</code> بيختار واحد عشوائي لكل رسالة ·
              <b> بلوك اختياري:</b> <code>((يا {'{{الاسم}}'}))</code> بيتشال كله لو العميل مالوش اسم.
              حط مسافة قبل <code>((</code>.
            </p>
          </div>

          <div>
            <label className="text-[12px] font-medium">الألقاب</label>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              {form.salutations.map((s) => (
                <span key={s} className="flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[12px] dark:bg-slate-800">
                  {s}
                  <button type="button" onClick={() => setF({ salutations: form.salutations.filter((x) => x !== s) })}><X className="h-3 w-3" /></button>
                </span>
              ))}
              <Input
                className="h-7 w-32 text-[12px]"
                value={salInput}
                onChange={(e) => setSalInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && salInput.trim()) {
                    setF({ salutations: [...new Set([...form.salutations, salInput.trim()])] });
                    setSalInput('');
                  }
                }}
                placeholder="أضف + Enter"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <div>
              <label className="text-[11px] font-medium">أقصى عدد مستلمين</label>
              <Input
                type="number"
                value={form.maxRecipients}
                disabled={editingStarted}
                onChange={(e) => setF({ maxRecipients: Number(e.target.value) })}
              />
            </div>
            <div>
              <label className="text-[11px] font-medium">الفجوة من (ثانية)</label>
              <Input type="number" value={form.minGap} onChange={(e) => setF({ minGap: Number(e.target.value) })} />
            </div>
            <div>
              <label className="text-[11px] font-medium">الفجوة إلى (ثانية)</label>
              <Input type="number" value={form.maxGap} onChange={(e) => setF({ maxGap: Number(e.target.value) })} />
            </div>
            <div>
              <label className="text-[11px] font-medium">سقف يومي لكل رقم</label>
              <Input type="number" value={form.dailyCap} onChange={(e) => setF({ dailyCap: Number(e.target.value) })} />
            </div>
            <div>
              <label className="text-[11px] font-medium">فجوة نفس الرقم (دقيقة)</label>
              <Input
                type="number"
                value={Math.round(form.perNumberGap / 60)}
                onChange={(e) => setF({ perNumberGap: Math.max(300, Number(e.target.value) * 60) })}
              />
              <p className="mt-0.5 text-[10px] text-muted-foreground">دي المتحكم الحقيقي في السرعة</p>
            </div>
            <div>
              <label className="text-[11px] font-medium">من ساعة</label>
              <Input type="number" min={0} max={23} value={form.hourStart} onChange={(e) => setF({ hourStart: Number(e.target.value) })} />
            </div>
            <div>
              <label className="text-[11px] font-medium">لحد ساعة</label>
              <Input type="number" min={1} max={24} value={form.hourEnd} onChange={(e) => setF({ hourEnd: Number(e.target.value) })} />
            </div>
          </div>

          {/* فحص الإعدادات قبل الحفظ — نفس القواعد اللي مؤشر الخطر بيحكم بيها */}
          {settingsFlags.length > 0 && (
            <div className={`space-y-1 rounded-lg border p-2 text-[11px] leading-relaxed ${LEVEL_UI[formLevel].box}`}>
              <div className="font-medium">{LEVEL_UI[formLevel].dot} فحص خطر الحظر على الإعدادات دي:</div>
              {settingsFlags.map((f) => (
                <div key={f.code}>{f.level === 'danger' ? '🔴' : '🟠'} {f.message}</div>
              ))}
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            {!editingStarted && (
              <Button variant="outline" onClick={runPreview} disabled={previewing}>
                {previewing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Eye className="h-4 w-4" />}
                <span className="mr-1">احسب العدد وشوف المعاينة</span>
              </Button>
            )}
            <Button
              onClick={saveForm}
              disabled={busy === 'save' || !form.name.trim() || (!editingStarted && form.labels.length === 0) || uploadingIdx !== null}
            >
              {busy === 'save' ? <Loader2 className="h-4 w-4 animate-spin" /> : editing ? <Pencil className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
              <span className="mr-1">{editing ? 'احفظ التعديل' : 'احفظ كمسودة'}</span>
            </Button>
          </div>

          {preview && (
            <div className="space-y-3 rounded-lg border bg-slate-50 p-3 dark:bg-slate-900/40">
              <div className="flex flex-wrap items-center gap-3 text-[13px]">
                <span className="flex items-center gap-1"><Users className="h-4 w-4" /> <b>{preview.total}</b> مستلم</span>
                <span className="text-muted-foreground">من {preview.scanned} اتفحصوا</span>
                <span className="text-muted-foreground">·  اسم صالح للنداء: <b>{preview.withNamePercent}%</b></span>
                {estimatedDays && <span className="text-muted-foreground">·  هتخلص في ~<b>{estimatedDays}</b> يوم</span>}
              </div>

              <div className="flex flex-wrap gap-2 text-[11px]">
                {Object.entries(preview.tiers).map(([k, v]) => (
                  <span key={k} className="rounded bg-white px-2 py-0.5 dark:bg-slate-800">{TIER_LABEL[k] || k}: {v}</span>
                ))}
              </div>

              {Object.entries(preview.excluded).some(([, v]) => v > 0) && (
                <div className="text-[11px] text-muted-foreground">
                  <b>اتستثنى:</b>{' '}
                  {Object.entries(preview.excluded).filter(([, v]) => v > 0)
                    .map(([k, v]) => `${EXCLUSION_LABEL[k] || k} (${v})`).join(' · ')}
                </div>
              )}

              {preview.warnings.map((w, i) => (
                <div key={i} className="text-[11px] text-amber-600">⚠️ {w}</div>
              ))}

              <div className="space-y-2">
                <div className="text-[12px] font-medium">عيّنات حقيقية — دي بالظبط اللي هتوصل:</div>
                {preview.samples.map((s, i) => {
                  const img = form.variants.find((v) => v.id === s.variantId)?.imageUrl;
                  return (
                    <div key={i} className="rounded-lg bg-emerald-50 p-2 text-[12px] leading-relaxed dark:bg-emerald-950/20">
                      <div className="mb-1 text-[10px] text-muted-foreground">
                        {TIER_LABEL[s.tier] || s.tier} · {s.usedName ? 'باسم العميل' : 'من غير اسم'} · {s.length} حرف{img ? ' · بصورة' : ''}
                      </div>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      {img && <img src={img} alt="" className="mb-1 max-h-40 rounded border object-contain" />}
                      <div className="whitespace-pre-wrap">{s.text}</div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {loading ? (
        <div className="flex h-40 items-center justify-center"><Loader2 className="h-6 w-6 animate-spin" /></div>
      ) : campaigns.length === 0 ? (
        <div className="rounded-lg border p-8 text-center text-[13px] text-muted-foreground">
          <MessageSquare className="mx-auto mb-2 h-8 w-8 opacity-40" />
          مفيش حملات لسه
        </div>
      ) : (
        <div className="space-y-2">
          {campaigns.map((c) => {
            const done = c.stats.sent + c.stats.failed + c.stats.skipped;
            const pctDone = c.stats.total ? Math.round((done / c.stats.total) * 100) : 0;
            const r = risk[c.id];
            const showRisk = !!r && (riskOpen[c.id] ?? r.level === 'danger');
            const hasImage = !!c.imageUrl || c.variants.some((v) => v.imageUrl);
            const editable = ['draft', 'ready', 'paused', 'halted'].includes(c.status);
            return (
              <div key={c.id} className="rounded-lg border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13px] font-semibold">{c.name}</span>
                    <Badge className={`text-[10px] ${STATUS_COLOR[c.status] || ''}`}>{STATUS_LABEL[c.status] || c.status}</Badge>
                    {r && (
                      <button
                        type="button"
                        onClick={() => setRiskOpen((m) => ({ ...m, [c.id]: !showRisk }))}
                        className="flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px]"
                        title="مؤشر خطر الحظر"
                      >
                        <ShieldAlert className="h-3 w-3" />
                        {LEVEL_UI[r.level].dot} {r.level === 'ok' ? 'آمن' : r.level === 'watch' ? 'انتبه' : 'خطر'}
                        {showRisk ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                      </button>
                    )}
                    <span className="text-[11px] text-muted-foreground">
                      {c.audience.numberLabels.join('، ')} {c.mode === 'rotate' && '· عجلة دوارة'}
                      {hasImage && ' · 🖼️ بصورة'}
                      {c.audience.source === 'official_first_contact' && ' · رسايل أولى'}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {(c.status === 'draft' || c.status === 'ready') && (
                      <Button size="sm" variant="outline" onClick={() => act(c, 'build')} disabled={busy === c.id}>
                        {busy === c.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Hammer className="h-3 w-3" />}
                        <span className="mr-1">ابنِ المستلمين</span>
                      </Button>
                    )}
                    {c.status === 'ready' && (
                      <Button size="sm" onClick={() => act(c, 'running')} disabled={busy === c.id}>
                        <Play className="h-3 w-3" /><span className="mr-1">شغّل</span>
                      </Button>
                    )}
                    {c.status === 'running' && (
                      <>
                        <Button size="sm" variant="outline" onClick={() => act(c, 'paused')} disabled={busy === c.id}>
                          <Pause className="h-3 w-3" /><span className="mr-1">وقّف</span>
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => pauseAndEdit(c)} disabled={busy === c.id}>
                          <Pencil className="h-3 w-3" /><span className="mr-1">وقّف وعدّل</span>
                        </Button>
                      </>
                    )}
                    {(c.status === 'paused' || c.status === 'halted') && (
                      <Button size="sm" onClick={() => act(c, 'running')} disabled={busy === c.id}>
                        <Play className="h-3 w-3" /><span className="mr-1">استأنف</span>
                      </Button>
                    )}
                    {editable && (
                      <Button size="sm" variant="outline" onClick={() => openEdit(c)} disabled={busy === c.id}>
                        <Pencil className="h-3 w-3" /><span className="mr-1">عدّل</span>
                      </Button>
                    )}
                    {c.status !== 'completed' && c.status !== 'cancelled' && (
                      <Button size="sm" variant="ghost" onClick={() => act(c, 'cancelled')} disabled={busy === c.id} title="إلغاء نهائي">
                        <X className="h-3 w-3" />
                      </Button>
                    )}
                  </div>
                </div>

                {c.haltedReason && c.status === 'halted' && (
                  <div className="mt-2 rounded bg-red-50 p-2 text-[11px] text-red-700 dark:bg-red-950/30 dark:text-red-300">
                    ⛔ {c.haltedReason}
                  </div>
                )}

                {/* ليه الحملة واقفة؟ من غير السطر ده، حملة مضبوطة غلط بتفضل
                    «شغالة» بصفر إرسال لساعات والواجهة مش بتقول أي حاجة. */}
                {c.status === 'running' && c.lastTickReason && (
                  <div className="mt-2 text-[11px] text-muted-foreground">
                    آخر محاولة: {TICK_REASON_LABEL[c.lastTickReason] || describeTickReason(c.lastTickReason)}
                  </div>
                )}

                {!!c.editCount && (
                  <div className="mt-1 text-[10px] text-muted-foreground">
                    اتعدّلت {c.editCount} مرة — آخر مرة {fmtTime(c.editedAt)}{c.editedByName ? ` بواسطة ${c.editedByName}` : ''}
                  </div>
                )}

                {showRisk && r && <RiskPanel risk={r} />}

                {c.stats.total > 0 && (
                  <>
                    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                      <div className="h-full bg-emerald-500" style={{ width: `${pctDone}%` }} />
                    </div>
                    <div className="mt-1 flex flex-wrap gap-3 text-[11px] text-muted-foreground">
                      <span className="flex items-center gap-1"><Send className="h-3 w-3" /> اتبعت {c.stats.sent}</span>
                      <span>مستني {c.stats.pending}</span>
                      <span>اتخطى {c.stats.skipped}</span>
                      {c.stats.failed > 0 && <span className="text-red-600">فشل {c.stats.failed}</span>}
                      {c.stats.sent > 0 && (
                        <span className={c.stats.replied / c.stats.sent < 0.03 ? 'text-amber-600' : 'text-emerald-600'}>
                          رد {c.stats.replied} ({pct(c.stats.replied, c.stats.sent)})
                        </span>
                      )}
                      <span>من {c.stats.total}</span>
                      <button
                        type="button"
                        onClick={() => toggleRecipients(c.id)}
                        className="text-cyan-600 underline-offset-2 hover:underline dark:text-cyan-400"
                      >
                        {openId === c.id ? 'إخفاء المستلمين' : 'مين اتبعتله؟'}
                      </button>
                    </div>
                  </>
                )}

                {openId === c.id && (
                  <div className="mt-3 rounded-lg border bg-slate-50 dark:bg-slate-900/40">
                    <div className="flex flex-wrap gap-1 border-b p-2">
                      {REC_FILTERS.map((f) => (
                        <button
                          key={f.key || 'all'}
                          type="button"
                          onClick={() => { setRecFilter(f.key); loadRecipients(c.id, f.key); }}
                          className={`rounded-full px-2 py-0.5 text-[11px] ${recFilter === f.key ? 'bg-cyan-600 text-white' : 'bg-white dark:bg-slate-800'}`}
                        >{f.label}</button>
                      ))}
                    </div>
                    {recLoading ? (
                      <div className="flex h-20 items-center justify-center"><Loader2 className="h-5 w-5 animate-spin" /></div>
                    ) : recipients.length === 0 ? (
                      <div className="p-3 text-center text-[12px] text-muted-foreground">مفيش مستلمين</div>
                    ) : (
                      <div className="max-h-[420px] overflow-y-auto">
                        <table className="w-full text-[11px]">
                          <thead className="sticky top-0 bg-slate-100 dark:bg-slate-800">
                            <tr className="text-right">
                              <th className="p-2 font-medium">الاسم</th>
                              <th className="p-2 font-medium">الرقم</th>
                              <th className="p-2 font-medium">من</th>
                              <th className="p-2 font-medium">الحالة</th>
                              <th className="p-2 font-medium">العرض</th>
                              <th className="p-2 font-medium">الوقت</th>
                              <th className="p-2 font-medium"></th>
                            </tr>
                          </thead>
                          <tbody>
                            {recipients.map((rc) => (
                              <tr key={rc.id} className="border-t border-slate-200 dark:border-slate-800">
                                <td className="p-2">
                                  {rc.name || <span className="text-muted-foreground">بلا اسم</span>}
                                  {rc.repliedAt && <span className="mr-1 text-emerald-600" title="رد">💬</span>}
                                  {rc.stoppedAt && <span className="mr-1 text-red-600" title="قال قف">✋</span>}
                                </td>
                                {/* مفيش رقم = عميل واتساب مش كاشف رقمه (عنوان lid) —
                                    الإرسال بيشتغل عادي، بس الرقم نفسه مش متاح لينا. */}
                                <td className="p-2 font-mono text-[10px] text-muted-foreground" dir="ltr">
                                  {rc.phone || '—'}
                                </td>
                                <td className="p-2 text-muted-foreground">{rc.numberLabel || '—'}</td>
                                <td className={`p-2 ${REC_STATUS[rc.status]?.cls || ''}`}>
                                  {REC_STATUS[rc.status]?.label || rc.status}
                                  {rc.status === 'sent' && rc.deliveryState === 'delivered' && <span className="mr-1 text-emerald-600" title="وصلت للجهاز">✓✓</span>}
                                  {rc.status === 'sent' && rc.deliveryState === 'undelivered' && (
                                    <span className="block text-[10px] text-red-500">علامة واحدة بعد 12 ساعة — غالبًا بلوك</span>
                                  )}
                                  {rc.skipReason && (
                                    <span className="block text-[10px] text-muted-foreground">
                                      {SKIP_LABEL[rc.skipReason] || rc.skipReason}
                                    </span>
                                  )}
                                  {rc.error && <span className="block text-[10px] text-red-500">{rc.error.slice(0, 60)}</span>}
                                </td>
                                <td className="p-2">{rc.variantIndex + 1}</td>
                                <td className="p-2 text-muted-foreground">{fmtTime(rc.sentAt)}</td>
                                <td className="p-2">
                                  {rc.conversationId && (
                                    <Link
                                      href={`/dashboard/whatsapp?conversation=${encodeURIComponent(rc.conversationId)}`}
                                      className="text-cyan-600 hover:underline dark:text-cyan-400"
                                    >
                                      افتح المحادثة
                                    </Link>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        {recipients.length >= 100 && (
                          <div className="p-2 text-center text-[10px] text-muted-foreground">
                            بيعرض أول 100 صف
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * مؤشر خطر الحظر لكل رقم — «فيه شك إن رقم هيتحظر؟».
 *
 * الأعمدة هي الإشارات اللي واتساب نفسه بيحكم بيها على الرقم: الناس بتحظره
 * (علامة واحدة بعد 12 ساعة)، محدش بيرد (بيتحسب ضد الرقم من أكتوبر 2025)، الناس
 * بتقول «قف»، وحالة الجلسة (خروج من واتساب = الحكم نفسه).
 */
function RiskPanel({ risk }: { risk: CampaignRisk }) {
  return (
    <div className={`mt-2 space-y-2 rounded-lg border p-2 text-[11px] ${LEVEL_UI[risk.level].box}`}>
      <div className="font-medium">{LEVEL_UI[risk.level].dot} مؤشر خطر الحظر: {LEVEL_UI[risk.level].text}</div>
      {risk.numbers.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px]">
            <thead>
              <tr className="text-right text-muted-foreground">
                <th className="p-1 font-medium">الرقم</th>
                <th className="p-1 font-medium">الحالة</th>
                <th className="p-1 font-medium">اتبعت</th>
                <th className="p-1 font-medium">ردّوا</th>
                <th className="p-1 font-medium">مـوصلتش (بلوك؟)</th>
                <th className="p-1 font-medium">قالوا «قف»</th>
                <th className="p-1 font-medium">آلي النهارده</th>
              </tr>
            </thead>
            <tbody>
              {risk.numbers.map((n) => {
                const checked = n.stats.delivered + n.stats.undelivered;
                return (
                  <tr key={n.key} className={`border-t border-black/5 dark:border-white/10 ${n.removed ? 'opacity-50' : ''}`}>
                    <td className="p-1 font-medium">{LEVEL_UI[n.level].dot} {n.label}{n.removed ? ' (اتشال)' : ''}</td>
                    <td className={`p-1 ${n.status && n.status !== 'WORKING' ? 'font-medium text-red-600' : ''}`}>
                      {n.status === 'WORKING' ? 'شغال' : n.status || '—'}
                    </td>
                    <td className="p-1">{n.stats.sent}</td>
                    <td className="p-1">{n.stats.replied} ({pct(n.stats.replied, n.stats.sent)})</td>
                    <td className="p-1">{checked ? `${n.stats.undelivered}/${checked} (${pct(n.stats.undelivered, checked)})` : '—'}</td>
                    <td className="p-1">{n.stats.stops}</td>
                    <td className="p-1">{n.todayAutomatedSends}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {risk.numbers.filter((n) => n.flags.length || n.pendingWhileDown).map((n) => (
        <div key={n.key} className="space-y-0.5">
          {n.flags.map((f) => (
            <div key={f.code}>{f.level === 'danger' ? '🔴' : '🟠'} <b>رقم {n.label}:</b> {f.message}</div>
          ))}
          {!!n.pendingWhileDown && (
            <div>⏸️ <b>رقم {n.label}:</b> {n.pendingWhileDown} مستلم مستنيين عليه ومش هيتبعتلهم لحد ما يرجع — أو شيله من الحملة بـ«عدّل».</div>
          )}
        </div>
      ))}
      {risk.settings.map((f) => (
        <div key={f.code}>{f.level === 'danger' ? '🔴' : '🟠'} <b>الإعدادات:</b> {f.message}</div>
      ))}
      <div className="text-[10px] text-muted-foreground">
        الحملة بتقف لوحدها لو: رقم خرج من واتساب وسطها · رقم وصل 10% «مـوصلتش» (على 40 مفحوصين) · 120 رسالة من غير ولا رد · 2% قالوا «قف» — كله محسوب من آخر استئناف.
      </div>
    </div>
  );
}
