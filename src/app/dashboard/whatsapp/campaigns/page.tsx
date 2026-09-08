'use client';
import { apiFetch } from '@/lib/api-client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { useUser } from '@/firebase';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  Loader2, Plus, ArrowLeft, Play, Pause, X, Users, Send, AlertTriangle,
  Eye, Hammer, Trash2, MessageSquare,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';

interface GwSession { name: string; status?: string; label?: string | null }
interface Variant { id: string; text: string; buttons: string[] }
interface Campaign {
  id: string; name: string; status: string; mode: string;
  sessions: string[]; variants: Variant[]; salutations: string[];
  audience: { numberLabels: string[]; maxRecipients: number };
  pacing: { minGapSec: number; maxGapSec: number; perNumberDailyCap: number; allowedHours: { start: number; end: number } };
  stats: { total: number; pending: number; sent: number; failed: number; skipped: number; replied: number };
  haltedReason?: string | null;
  lastTickReason?: string | null;
}
interface PreviewSample { tier: string; usedName: boolean; length: number; text: string; salutation: string | null }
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
  return reason;
}

interface Recipient {
  id: string; name: string | null; rawName: string | null; phone: string | null;
  conversationId: string | null; tier: string; status: string;
  skipReason?: string | null; error?: string | null; variantIndex: number;
  sentAt?: { seconds: number } | null; repliedAt?: { seconds: number } | null;
}

const REC_STATUS: Record<string, { label: string; cls: string }> = {
  pending: { label: 'في الطابور', cls: 'text-slate-500' },
  sending: { label: 'بيتبعت…', cls: 'text-blue-600' },
  sent: { label: 'اتبعت', cls: 'text-emerald-600' },
  failed: { label: 'فشل', cls: 'text-red-600' },
  skipped: { label: 'اتخطى', cls: 'text-amber-600' },
};

const SKIP_LABEL: Record<string, string> = {
  own_company_number: 'رقم بتاعنا',
  staff_number: 'موظف',
  opted_out: 'قال «قف»',
  active_conversation: 'محادثة شغالة دلوقتي',
  recent_campaign: 'اتبعتله حملة قريب',
  open_task: 'عنده مهمة شغالة',
  guards_unavailable: 'تعذّر التحقق — هيتعاد',
  empty_render: 'القالب طلع فاضي',
};

function fmtTime(ts?: { seconds: number } | null): string {
  if (!ts?.seconds) return '—';
  return new Date(ts.seconds * 1000).toLocaleString('ar-EG', {
    timeZone: 'Africa/Cairo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
  });
}

const EMPTY_VARIANT = (i: number): Variant => ({ id: `v${i}`, text: '', buttons: [] });

export default function GatewayCampaignsPage() {
  const { user, loading: userLoading } = useUser();
  const router = useRouter();
  const userRole = (user as { role?: string })?.role;

  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [sessions, setSessions] = useState<GwSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  // نموذج الإنشاء
  const [name, setName] = useState('');
  const [labels, setLabels] = useState<string[]>([]);
  const [variants, setVariants] = useState<Variant[]>([EMPTY_VARIANT(1)]);
  const [salutations, setSalutations] = useState<string[]>(['حضرتك', 'يا فندم']);
  const [salInput, setSalInput] = useState('');
  const [maxRecipients, setMaxRecipients] = useState(30);
  const [minGap, setMinGap] = useState(600);
  const [maxGap, setMaxGap] = useState(1200);
  const [dailyCap, setDailyCap] = useState(30);
  const [perNumberGap, setPerNumberGap] = useState(1800); // ثواني — المتحكم الحقيقي في السرعة
  const [source, setSource] = useState<'gateway' | 'official_first_contact'>('gateway');
  const [hourStart, setHourStart] = useState(10);
  const [hourEnd, setHourEnd] = useState(21);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [previewing, setPreviewing] = useState(false);

  // شاشة المستلمين — بتتفتح على حملة واحدة بالضغط، فمفيش تحميل زيادة قبل الطلب
  const [openId, setOpenId] = useState<string | null>(null);
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [recLoading, setRecLoading] = useState(false);

  const toggleRecipients = async (id: string) => {
    if (openId === id) { setOpenId(null); setRecipients([]); return; }
    setOpenId(id); setRecipients([]); setRecLoading(true);
    try {
      const res = await apiFetch(`/api/waha/campaigns/${id}`);
      const data = await res.json();
      if (!res.ok) { setErr(data.error || 'تعذّر تحميل المستلمين'); return; }
      setRecipients(data.recipients || []);
    } catch {
      setErr('تعذّر الاتصال بالخادم');
    } finally {
      setRecLoading(false);
    }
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
      if (cRes.ok) setCampaigns((await cRes.json()).campaigns || []);
      else setErr('تعذّر تحميل الحملات');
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
    for (const x of sessions) if (x.status === 'WORKING' && x.label) s.add(x.label);
    return [...s].sort();
  }, [sessions]);

  const estimatedDays = useMemo(() => {
    if (!preview?.total) return null;
    const hoursPerDay = Math.max(1, hourEnd - hourStart);
    const numbers = Math.max(1, labels.length);
    // ⚠️ **الفجوتين مع بعض** بيحكموا المعدّل، مش فجوة الفليت لوحدها:
    // فيه فجوة على مستوى الفليت (10-20د) وفجوة على نفس الرقم (30د افتراضي).
    // برقم واحد، فجوة الرقم هي المسيطرة — والتقدير القديم كان بيحسب بفجوة
    // الفليت بس فبيقول «يوم» والحقيقة يومين. والسقف اليومي بيقصّ الاتنين.
    const fleetGapMin = (minGap + maxGap) / 2 / 60;
    const perNumberGapMin = perNumberGap / 60;
    const effectiveGapMin = Math.max(fleetGapMin, perNumberGapMin / numbers);
    const byPace = Math.floor((hoursPerDay * 60) / effectiveGapMin);
    const byCap = dailyCap * numbers;
    const perDay = Math.max(1, Math.min(byPace, byCap));
    return Math.ceil(preview.total / perDay);
  }, [preview?.total, hourStart, hourEnd, minGap, maxGap, labels.length, dailyCap, perNumberGap]);

  const runPreview = async () => {
    if (labels.length === 0) { setErr('اختار رقم واحد على الأقل'); return; }
    setPreviewing(true); setErr(null); setPreview(null);
    try {
      const res = await apiFetch('/api/waha/campaigns/preview', {
        method: 'POST',
        body: JSON.stringify({
          numberLabels: labels, lastActivityDays: null, maxRecipients,
          includeUnimported: true, variants, salutations, sampleSize: 5,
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

  const createCampaign = async () => {
    setBusy('create'); setErr(null);
    try {
      const res = await apiFetch('/api/waha/campaigns', {
        method: 'POST',
        body: JSON.stringify({
          name, brandId: 'cveeez', mode: labels.length > 1 ? 'rotate' : 'single',
          variants, salutations,
          pacing: { minGapSec: minGap, maxGapSec: maxGap, perNumberDailyCap: dailyCap, perNumberMinGapSec: perNumberGap, allowedHours: { start: hourStart, end: hourEnd } },
          audience: { source, numberLabels: labels, lastActivityDays: source === 'official_first_contact' ? 180 : null, maxRecipients, includeUnimported: true, firstContactDailyCap: 5 },
        }),
      });
      const data = await res.json();
      if (!res.ok) { setErr(data.error || 'فشل الإنشاء'); return; }
      setMsg('الحملة اتعملت كمسودة — اضغط «ابنِ المستلمين» بعد كده');
      setCreating(false); setName(''); setVariants([EMPTY_VARIANT(1)]); setPreview(null);
      await load();
    } finally {
      setBusy(null);
    }
  };

  const act = async (id: string, action: 'build' | 'running' | 'paused' | 'cancelled') => {
    setBusy(id); setErr(null); setMsg(null);
    try {
      const res = action === 'build'
        ? await apiFetch(`/api/waha/campaigns/${id}/build`, { method: 'POST' })
        : await apiFetch(`/api/waha/campaigns/${id}`, { method: 'PATCH', body: JSON.stringify({ status: action }) });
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

  const pauseAll = async () => {
    const running = campaigns.filter((c) => c.status === 'running');
    if (running.length === 0) { setMsg('مفيش حملات شغالة'); return; }
    setBusy('all');
    for (const c of running) {
      await apiFetch(`/api/waha/campaigns/${c.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'paused' }) }).catch(() => {});
    }
    setBusy(null); setMsg(`اتوقفت ${running.length} حملة`);
    await load();
  };

  if (userLoading || (userRole && userRole !== 'admin')) {
    return <div className="flex h-64 items-center justify-center"><Loader2 className="h-6 w-6 animate-spin" /></div>;
  }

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
          <Button size="sm" onClick={() => setCreating((v) => !v)}>
            <Plus className="h-4 w-4" /><span className="mr-1">حملة جديدة</span>
          </Button>
        </div>
      </div>

      <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-[12px] leading-relaxed text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
        <AlertTriangle className="ml-1 inline h-4 w-4" />
        الحملات دي بتتبعت من <b>أرقام واتساب حقيقية</b> على بوابة غير رسمية. الإيقاع البطيء
        والاستثناءات الإجبارية هما اللي بيقللوا خطر الحظر — متقللش الفجوة ومتزوّدش السقف اليومي
        من غير سبب. ابدأ دايمًا بعدد صغير وراقب 48 ساعة.
      </div>

      {msg && <div className="rounded-lg bg-emerald-50 p-2 text-[12px] text-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200">{msg}</div>}
      {err && <div className="rounded-lg bg-red-50 p-2 text-[12px] text-red-800 dark:bg-red-950/30 dark:text-red-200">{err}</div>}

      {creating && (
        <div className="space-y-4 rounded-lg border p-4">
          <h2 className="text-sm font-semibold">حملة جديدة</h2>

          <div>
            <label className="text-[12px] font-medium">اسم الحملة (داخلي)</label>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="مثلاً: عرض سبتمبر — رقم 38" />
          </div>

          <div>
            <label className="text-[12px] font-medium">مصدر الجمهور</label>
            <div className="mt-1 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setSource('gateway')}
                className={`rounded-full border px-3 py-1 text-[12px] ${source === 'gateway' ? 'border-emerald-500 bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200' : 'border-slate-300 dark:border-slate-700'}`}
              >ناس كلّمت رقم البوابة</button>
              <button
                type="button"
                onClick={() => setSource('official_first_contact')}
                className={`rounded-full border px-3 py-1 text-[12px] ${source === 'official_first_contact' ? 'border-amber-500 bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200' : 'border-slate-300 dark:border-slate-700'}`}
              >⚠️ رسايل أولى — جمهور الرقم الرسمي</button>
            </div>
            {source === 'official_first_contact' && (
              <div className="mt-2 rounded-lg border border-amber-300 bg-amber-50 p-2 text-[11px] leading-relaxed text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
                دول <b>عمرهم ما كلّموا رقم البوابة</b> — هيشوفوا رقم مجهول. ده أعلى سلوك
                خطورة على الرقم. عشان كده:
                <br />• سطر تعريف <b>إجباري</b> بيتحط قبل نصك (بيقول إحنا مين وإنهم كلمونا على الرسمي)
                <br />• سقف يومي <b>منفصل</b> عن السقف العادي، بحد أقصى {10} لكل رقم
                <br />• <b>تسخين إجباري</b>: رقم جديد بياخد 3/يوم ويوصل للسقف على أسبوعين
                <br />• ابدأ بـ<b>50 كحد أقصى</b> وراقب نسبة «مـوصلتش» قبل ما توسّع
              </div>
            )}
          </div>

          <div>
            <label className="text-[12px] font-medium">الأرقام اللي هتبعت</label>
            <div className="mt-1 flex flex-wrap gap-2">
              {liveLabels.length === 0 && <span className="text-[12px] text-muted-foreground">مفيش أرقام شغالة</span>}
              {liveLabels.map((l) => (
                <button
                  key={l}
                  type="button"
                  onClick={() => setLabels((prev) => prev.includes(l) ? prev.filter((x) => x !== l) : [...prev, l])}
                  className={`rounded-full border px-3 py-1 text-[12px] ${labels.includes(l) ? 'border-emerald-500 bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200' : 'border-slate-300 dark:border-slate-700'}`}
                >{l}</button>
              ))}
            </div>
            {labels.length > 1 && (
              <p className="mt-1 text-[11px] text-muted-foreground">أكتر من رقم = عجلة دوارة: كل رسالة من رقم مختلف بالدور.</p>
            )}
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <label className="text-[12px] font-medium">العروض ({variants.length})</label>
              {variants.length < 6 && (
                <Button size="sm" variant="outline" onClick={() => setVariants((v) => [...v, EMPTY_VARIANT(v.length + 1)])}>
                  <Plus className="h-3 w-3" /><span className="mr-1">عرض</span>
                </Button>
              )}
            </div>
            {variants.map((v, i) => (
              <div key={v.id} className="space-y-2 rounded border p-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-muted-foreground">عرض {i + 1}</span>
                  {variants.length > 1 && (
                    <Button size="sm" variant="ghost" onClick={() => setVariants((prev) => prev.filter((_, j) => j !== i))}>
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  )}
                </div>
                <Textarea
                  rows={4}
                  value={v.text}
                  onChange={(e) => setVariants((prev) => prev.map((x, j) => j === i ? { ...x, text: e.target.value } : x))}
                  placeholder={'[أهلاً|إزيك] ((يا {{الاسم}}))، معاك cveeez.\nنزلنا [عرض|باقة] جديدة...'}
                />
                <Input
                  value={v.buttons.join(' | ')}
                  onChange={(e) => setVariants((prev) => prev.map((x, j) => j === i ? { ...x, buttons: e.target.value.split('|').map((b) => b.trim()).filter(Boolean) } : x))}
                  placeholder="الأزرار مفصولة بـ | مثال: عايز التفاصيل | كام السعر | مش مهتم"
                />
                {preview?.issues?.[v.id]?.map((iss, k) => (
                  <div key={k} className={`text-[11px] ${iss.level === 'error' ? 'text-red-600' : 'text-amber-600'}`}>
                    {iss.level === 'error' ? '⛔' : '⚠️'} {iss.message}
                  </div>
                ))}
              </div>
            ))}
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
              {salutations.map((s) => (
                <span key={s} className="flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[12px] dark:bg-slate-800">
                  {s}
                  <button type="button" onClick={() => setSalutations((prev) => prev.filter((x) => x !== s))}><X className="h-3 w-3" /></button>
                </span>
              ))}
              <Input
                className="h-7 w-32 text-[12px]"
                value={salInput}
                onChange={(e) => setSalInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && salInput.trim()) {
                    setSalutations((prev) => [...new Set([...prev, salInput.trim()])]);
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
              <Input type="number" value={maxRecipients} onChange={(e) => setMaxRecipients(Number(e.target.value))} />
            </div>
            <div>
              <label className="text-[11px] font-medium">الفجوة من (ثانية)</label>
              <Input type="number" value={minGap} onChange={(e) => setMinGap(Number(e.target.value))} />
            </div>
            <div>
              <label className="text-[11px] font-medium">الفجوة إلى (ثانية)</label>
              <Input type="number" value={maxGap} onChange={(e) => setMaxGap(Number(e.target.value))} />
            </div>
            <div>
              <label className="text-[11px] font-medium">سقف يومي لكل رقم</label>
              <Input type="number" value={dailyCap} onChange={(e) => setDailyCap(Number(e.target.value))} />
            </div>
            <div>
              <label className="text-[11px] font-medium">فجوة نفس الرقم (دقيقة)</label>
              <Input
                type="number"
                value={Math.round(perNumberGap / 60)}
                onChange={(e) => setPerNumberGap(Math.max(300, Number(e.target.value) * 60))}
              />
              <p className="mt-0.5 text-[10px] text-muted-foreground">دي المتحكم الحقيقي في السرعة</p>
            </div>
            <div>
              <label className="text-[11px] font-medium">من ساعة</label>
              <Input type="number" value={hourStart} onChange={(e) => setHourStart(Number(e.target.value))} />
            </div>
            <div>
              <label className="text-[11px] font-medium">لحد ساعة</label>
              <Input type="number" value={hourEnd} onChange={(e) => setHourEnd(Number(e.target.value))} />
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={runPreview} disabled={previewing}>
              {previewing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Eye className="h-4 w-4" />}
              <span className="mr-1">احسب العدد وشوف المعاينة</span>
            </Button>
            <Button onClick={createCampaign} disabled={busy === 'create' || !name.trim() || labels.length === 0}>
              {busy === 'create' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              <span className="mr-1">احفظ كمسودة</span>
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
                {preview.samples.map((s, i) => (
                  <div key={i} className="rounded-lg bg-emerald-50 p-2 text-[12px] leading-relaxed dark:bg-emerald-950/20">
                    <div className="mb-1 text-[10px] text-muted-foreground">
                      {TIER_LABEL[s.tier] || s.tier} · {s.usedName ? 'باسم العميل' : 'من غير اسم'} · {s.length} حرف
                    </div>
                    <div className="whitespace-pre-wrap">{s.text}</div>
                  </div>
                ))}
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
            const pct = c.stats.total ? Math.round((done / c.stats.total) * 100) : 0;
            return (
              <div key={c.id} className="rounded-lg border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-[13px] font-semibold">{c.name}</span>
                    <Badge className={`text-[10px] ${STATUS_COLOR[c.status] || ''}`}>{STATUS_LABEL[c.status] || c.status}</Badge>
                    <span className="text-[11px] text-muted-foreground">
                      {c.audience.numberLabels.join('، ')} {c.mode === 'rotate' && '· عجلة دوارة'}
                    </span>
                  </div>
                  <div className="flex gap-1">
                    {(c.status === 'draft' || c.status === 'ready') && (
                      <Button size="sm" variant="outline" onClick={() => act(c.id, 'build')} disabled={busy === c.id}>
                        {busy === c.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Hammer className="h-3 w-3" />}
                        <span className="mr-1">ابنِ المستلمين</span>
                      </Button>
                    )}
                    {c.status === 'ready' && (
                      <Button size="sm" onClick={() => act(c.id, 'running')} disabled={busy === c.id}>
                        <Play className="h-3 w-3" /><span className="mr-1">شغّل</span>
                      </Button>
                    )}
                    {c.status === 'running' && (
                      <Button size="sm" variant="outline" onClick={() => act(c.id, 'paused')} disabled={busy === c.id}>
                        <Pause className="h-3 w-3" /><span className="mr-1">وقّف</span>
                      </Button>
                    )}
                    {(c.status === 'paused' || c.status === 'halted') && (
                      <Button size="sm" onClick={() => act(c.id, 'running')} disabled={busy === c.id}>
                        <Play className="h-3 w-3" /><span className="mr-1">استأنف</span>
                      </Button>
                    )}
                    {c.status !== 'completed' && c.status !== 'cancelled' && (
                      <Button size="sm" variant="ghost" onClick={() => act(c.id, 'cancelled')} disabled={busy === c.id}>
                        <X className="h-3 w-3" />
                      </Button>
                    )}
                  </div>
                </div>

                {c.haltedReason && (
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

                {c.stats.total > 0 && (
                  <>
                    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                      <div className="h-full bg-emerald-500" style={{ width: `${pct}%` }} />
                    </div>
                    <div className="mt-1 flex flex-wrap gap-3 text-[11px] text-muted-foreground">
                      <span className="flex items-center gap-1"><Send className="h-3 w-3" /> اتبعت {c.stats.sent}</span>
                      <span>مستني {c.stats.pending}</span>
                      <span>اتخطى {c.stats.skipped}</span>
                      {c.stats.failed > 0 && <span className="text-red-600">فشل {c.stats.failed}</span>}
                      {c.stats.replied > 0 && <span className="text-emerald-600">رد {c.stats.replied}</span>}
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
                              <th className="p-2 font-medium">الحالة</th>
                              <th className="p-2 font-medium">العرض</th>
                              <th className="p-2 font-medium">الوقت</th>
                              <th className="p-2 font-medium"></th>
                            </tr>
                          </thead>
                          <tbody>
                            {recipients.map((r) => (
                              <tr key={r.id} className="border-t border-slate-200 dark:border-slate-800">
                                <td className="p-2">
                                  {r.name || <span className="text-muted-foreground">بلا اسم</span>}
                                  {r.repliedAt && <span className="mr-1 text-emerald-600">💬</span>}
                                </td>
                                {/* مفيش رقم = عميل واتساب مش كاشف رقمه (عنوان lid) —
                                    الإرسال بيشتغل عادي، بس الرقم نفسه مش متاح لينا. */}
                                <td className="p-2 font-mono text-[10px] text-muted-foreground" dir="ltr">
                                  {r.phone || '—'}
                                </td>
                                <td className={`p-2 ${REC_STATUS[r.status]?.cls || ''}`}>
                                  {REC_STATUS[r.status]?.label || r.status}
                                  {r.skipReason && (
                                    <span className="block text-[10px] text-muted-foreground">
                                      {SKIP_LABEL[r.skipReason] || r.skipReason}
                                    </span>
                                  )}
                                  {r.error && <span className="block text-[10px] text-red-500">{r.error.slice(0, 60)}</span>}
                                </td>
                                <td className="p-2">{r.variantIndex + 1}</td>
                                <td className="p-2 text-muted-foreground">{fmtTime(r.sentAt)}</td>
                                <td className="p-2">
                                  {r.conversationId && (
                                    <Link
                                      href={`/dashboard/whatsapp?conversation=${encodeURIComponent(r.conversationId)}`}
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
