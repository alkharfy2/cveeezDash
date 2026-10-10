'use client';

/**
 * /dashboard/settings/funnel — edit the WhatsApp sales funnel without a deploy.
 *
 * Three panes: the step list, a WhatsApp-shaped preview of the selected step,
 * and an AI assistant that rewrites the whole flow from a plain-Arabic
 * instruction. The assistant's output is ALWAYS shown as a proposal the admin
 * has to publish — it never writes to Firestore itself.
 *
 * The kill switch at the top is the important control: while it is off the
 * engine does nothing, no matter what is configured below it.
 */

import { useState, useEffect, useCallback } from 'react';
import { useUser } from '@/firebase';
import { useRouter } from 'next/navigation';
import {
  Loader2, Save, Sparkles, Send, RotateCcw, AlertTriangle, CheckCircle2,
  ChevronRight, Power, ListTree, MessageSquare, FileUp, UserCog, Zap, Type, ShieldAlert, Stethoscope,
} from 'lucide-react';
import { PageHeader, Section, fmtNumber } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { apiFetch } from '@/lib/api-client';
import type { FunnelFlow, FunnelStep, FunnelStepType, FlowValidationIssue } from '@/lib/funnel/schema';
import { WA_LIMITS } from '@/lib/funnel/schema';

interface VersionSummary {
  version: number;
  updatedByName?: string;
  updatedAt?: number;
  note?: string;
  stepCount: number;
}

const STEP_ICONS: Record<FunnelStepType, typeof ListTree> = {
  list: ListTree,
  buttons: MessageSquare,
  free_text: Type,
  file_upload: FileUp,
  handoff: UserCog,
  action: Zap,
  message: MessageSquare,
};

const STEP_LABELS: Record<FunnelStepType, string> = {
  list: 'قائمة',
  buttons: 'أزرار',
  free_text: 'سؤال مفتوح',
  file_upload: 'رفع ملف',
  handoff: 'تحويل لموظف',
  action: 'إجراء',
  message: 'رسالة',
};

export default function FunnelSettingsPage() {
  const { user, loading: userLoading } = useUser();
  const router = useRouter();
  const { toast } = useToast();

  const role = (user as { role?: string })?.role;
  const [flow, setFlow] = useState<FunnelFlow | null>(null);
  const [versions, setVersions] = useState<VersionSummary[]>([]);
  const [exists, setExists] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);
  const [issues, setIssues] = useState<FlowValidationIssue[]>([]);

  // AI assistant
  const [instruction, setInstruction] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [proposal, setProposal] = useState<{ flow: FunnelFlow; summary: string; warnings: string[] } | null>(null);

  // Test send
  const [testPhone, setTestPhone] = useState('');
  const [testing, setTesting] = useState(false);

  // Master kill switch — independent of the flow document on purpose
  const [kill, setKill] = useState<{
    killed: boolean; killedBy?: string; killedAt?: number;
    envKillSwitch?: boolean; testPhones?: string[];
  } | null>(null);
  const [killing, setKilling] = useState(false);
  const [testPhonesInput, setTestPhonesInput] = useState('');
  const [savingTesters, setSavingTesters] = useState(false);

  // Diagnostics
  interface Diag {
    verdict: { willRun: boolean; reason: string | null; reasonLabel: string | null; isTestNumber: boolean };
    switches: {
      runtimeKilled: boolean; globalAiEnabled: boolean; flowEnabled: boolean;
      flowSteps: number; bridgeConfigured: boolean;
    };
    conversation: { exists: boolean; hoursSinceHumanReply?: number | null; escalated?: boolean; funnelState?: { stepId?: string | null } | null };
  }
  const [diag, setDiag] = useState<Diag | null>(null);
  const [diagnosing, setDiagnosing] = useState(false);
  const [resetting, setResetting] = useState(false);

  async function resetTest() {
    setResetting(true);
    try {
      const res = await apiFetch('/api/funnel/reset-test', {
        method: 'POST',
        body: JSON.stringify({ phone: testPhone }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'فشل');
      toast({
        title: 'اتصفّرت ✅',
        description: data.resolvedEscalations
          ? `المحادثة رجعت من الأول، واتقفل ${data.resolvedEscalations} تصعيد تجريبي`
          : 'المحادثة رجعت من الأول — ابعت أي رسالة على واتساب',
      });
      setDiag(null);
    } catch (e) {
      toast({ variant: 'destructive', title: 'فشل', description: e instanceof Error ? e.message : '' });
    } finally {
      setResetting(false);
    }
  }

  async function diagnose() {
    setDiagnosing(true);
    setDiag(null);
    try {
      const res = await apiFetch(`/api/funnel/diagnose?phone=${encodeURIComponent(testPhone)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'فشل');
      setDiag(data);
    } catch (e) {
      toast({ variant: 'destructive', title: 'فشل الفحص', description: e instanceof Error ? e.message : '' });
    } finally {
      setDiagnosing(false);
    }
  }

  const loadKill = useCallback(async () => {
    try {
      const res = await apiFetch('/api/funnel/kill-switch');
      if (res.ok) {
        const data = await res.json();
        setKill(data);
        setTestPhonesInput((data.testPhones || []).join('، '));
      }
    } catch { /* non-fatal — the flow editor still works */ }
  }, []);

  async function saveTestPhones() {
    setSavingTesters(true);
    try {
      const phones = testPhonesInput.split(/[,،\s]+/).map((s) => s.trim()).filter(Boolean);
      const res = await apiFetch('/api/funnel/kill-switch', {
        method: 'POST',
        body: JSON.stringify({ testPhones: phones }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      toast({
        title: 'اتحفظ ✅',
        description: data.testPhones.length
          ? `${data.testPhones.length} رقم هيمشي الفلو كامل وهو مقفول`
          : 'اتشالت كل أرقام التجربة',
      });
      await loadKill();
    } catch (e) {
      toast({ variant: 'destructive', title: 'فشل', description: e instanceof Error ? e.message : '' });
    } finally {
      setSavingTesters(false);
    }
  }

  async function toggleKill(killed: boolean) {
    setKilling(true);
    try {
      const res = await apiFetch('/api/funnel/kill-switch', { method: 'POST', body: JSON.stringify({ killed }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      toast({
        title: killed ? '🛑 الميزة اتوقفت' : '✅ الميزة رجعت تشتغل',
        description: killed
          ? 'كل العملاء رجعوا للنظام القديم خلال 10 ثواني'
          : 'العملاء اللي كانوا في النص هيكمّلوا من مكانهم',
      });
      await loadKill();
    } catch (e) {
      toast({ variant: 'destructive', title: 'فشل', description: e instanceof Error ? e.message : '' });
    } finally {
      setKilling(false);
    }
  }

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch('/api/funnel/flows');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'فشل التحميل');
      setFlow(data.flow);
      setVersions(data.versions || []);
      setExists(!!data.exists);
      if (data.flow?.steps?.length) setSelectedStepId(data.flow.steps[0].id);
    } catch (e) {
      toast({ variant: 'destructive', title: 'فشل تحميل الفلو', description: e instanceof Error ? e.message : '' });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    if (userLoading) return;
    if (role !== 'admin') {
      router.replace('/dashboard');
      return;
    }
    void load();
    void loadKill();
  }, [userLoading, role, router, load, loadKill]);

  async function publish(next: FunnelFlow, note?: string) {
    setSaving(true);
    setIssues([]);
    try {
      const res = await apiFetch('/api/funnel/flows', {
        method: 'POST',
        body: JSON.stringify({ flow: next, baseVersion: flow?.version, note }),
      });
      const data = await res.json();
      if (res.status === 409) {
        toast({ variant: 'destructive', title: 'تعارض', description: data.error });
        await load();
        return false;
      }
      if (!res.ok) {
        setIssues(data.issues || [{ message: data.error || 'فشل الحفظ' }]);
        toast({ variant: 'destructive', title: 'الفلو مش صالح', description: 'شوف الأخطاء تحت' });
        return false;
      }
      toast({ title: 'اتحفظ ✅', description: `النسخة ${data.version}` });
      await load();
      return true;
    } catch (e) {
      toast({ variant: 'destructive', title: 'فشل الحفظ', description: e instanceof Error ? e.message : '' });
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function seed() {
    setSaving(true);
    try {
      const res = await apiFetch('/api/funnel/flows', { method: 'POST', body: JSON.stringify({ seed: true }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      toast({ title: 'الفلو الافتراضي اتعمل ✅', description: 'مقفول — شغّله لما تراجعه' });
      await load();
    } catch (e) {
      toast({ variant: 'destructive', title: 'فشل', description: e instanceof Error ? e.message : '' });
    } finally {
      setSaving(false);
    }
  }

  async function toggleEnabled(enabled: boolean) {
    setSaving(true);
    try {
      const res = await apiFetch('/api/funnel/flows', { method: 'PATCH', body: JSON.stringify({ enabled }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      toast({
        title: enabled ? 'الفلو شغّال دلوقتي 🟢' : 'الفلو اتقفل 🔴',
        description: enabled ? 'العملاء الجداد هيدخلوا عليه' : 'الردود رجعت للنظام القديم',
      });
      await load();
    } catch (e) {
      toast({ variant: 'destructive', title: 'فشل', description: e instanceof Error ? e.message : '' });
    } finally {
      setSaving(false);
    }
  }

  async function askAi() {
    if (!instruction.trim()) return;
    setAiBusy(true);
    setProposal(null);
    try {
      const res = await apiFetch('/api/funnel/ai-edit', { method: 'POST', body: JSON.stringify({ instruction }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'فشل');
      setProposal({ flow: data.flow, summary: data.summary, warnings: data.warnings || [] });
    } catch (e) {
      toast({ variant: 'destructive', title: 'المساعد مقدرش', description: e instanceof Error ? e.message : '' });
    } finally {
      setAiBusy(false);
    }
  }

  async function testSend() {
    if (!testPhone.trim()) return;
    setTesting(true);
    try {
      const res = await apiFetch('/api/funnel/test-send', { method: 'POST', body: JSON.stringify({ phone: testPhone }) });
      const data = await res.json();
      // `hint` tells the admin where to fix a rejected number; `details` carries
      // Meta's own rejection text, which names the exact field that broke.
      if (!res.ok) throw new Error(data.hint || data.details || data.error || 'فشل');
      toast({ title: 'اتبعت ✅', description: `${data.sentCount} رسالة — شوف واتساب` });
    } catch (e) {
      toast({ variant: 'destructive', title: 'فشل الإرسال', description: e instanceof Error ? e.message : '' });
    } finally {
      setTesting(false);
    }
  }

  async function rollback(version: number) {
    setSaving(true);
    try {
      const res = await apiFetch('/api/funnel/flows', { method: 'PUT', body: JSON.stringify({ rollbackTo: version }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      toast({ title: `رجعنا للنسخة ${version} ✅` });
      await load();
    } catch (e) {
      toast({ variant: 'destructive', title: 'فشل', description: e instanceof Error ? e.message : '' });
    } finally {
      setSaving(false);
    }
  }

  function updateStep(stepId: string, patch: Partial<FunnelStep>) {
    if (!flow) return;
    setFlow({ ...flow, steps: flow.steps.map((s) => (s.id === stepId ? { ...s, ...patch } : s)) });
  }

  if (userLoading || loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="h-8 w-8 animate-spin text-text-muted" />
      </div>
    );
  }

  if (!exists || !flow) {
    return (
      <div className="p-6 max-w-2xl mx-auto" dir="rtl">
        <Section title="الورك فلو الذكي" className="relative min-w-0 rounded-2xl p-5">
          <div className="space-y-3">
            <p className="text-text-muted">
              مفيش فلو متظبط لسه. اعمل الفلو الافتراضي وابدأ عدّل فيه — هيتعمل <b>مقفول</b>،
              مش هيوصل لأي عميل غير لما تشغّله بنفسك.
            </p>
            <Button className="bg-primary text-primary-foreground hover:bg-primary/90" onClick={seed} disabled={saving}>
              {saving ? <Loader2 className="ms-2 h-4 w-4 animate-spin" /> : <Sparkles className="ms-2 h-4 w-4" />}
              اعمل الفلو الافتراضي
            </Button>

          </div>
        </Section>
      </div>
    );
  }

  const selected = flow.steps.find((s) => s.id === selectedStepId) || null;

  return (
    <div className="p-4 md:p-6 space-y-5 text-text" dir="rtl">
      <PageHeader title="الورك فلو الذكي" />
      {/* ── MASTER KILL SWITCH ──
          Deliberately the first thing on the page and visually loud. It writes
          one tiny document and does NOT touch the flow — if the flow is what
          broke, the stop button must not depend on reading it. */}
      <Card className={kill?.killed ? 'rounded-2xl border border-danger/40 bg-danger/10' : 'rounded-2xl border border-border bg-surface'}>
        <CardContent className="flex flex-wrap items-center justify-between gap-4 p-5">
          <div className="flex items-center gap-3">
            <ShieldAlert className={kill?.killed ? 'h-6 w-6 text-danger' : 'h-6 w-6 text-text-muted'} />
            <div>
              <div className="font-bold">
                {kill?.killed ? '🛑 الميزة متوقفة بالكامل' : 'مفتاح الإيقاف الطارئ'}
              </div>
              <div className="text-sm text-text-muted">
                {kill?.killed
                  ? `اتوقفت بواسطة ${kill.killedBy || '—'} — كل العملاء على النظام القديم`
                  : 'لو حسّيت بمشكلة، دوس هنا — بيوقف الفلو لكل العملاء خلال 10 ثواني'}
              </div>
              {kill?.envKillSwitch && (
                <div className="text-xs text-warning mt-1">
                  ⚠️ FUNNEL_KILL_SWITCH متفعّل في متغيّرات البيئة — الزر ده مش هيفرق حاجة لحد ما يتشال
                </div>
              )}
            </div>
          </div>
          <Button
            className={kill?.killed ? 'border-border bg-surface text-text' : 'bg-danger text-primary-foreground hover:bg-danger/90'}
            variant={kill?.killed ? 'outline' : 'destructive'}
            size="lg"
            onClick={() => toggleKill(!kill?.killed)}
            disabled={killing}
          >
            {killing ? <Loader2 className="ms-2 h-4 w-4 animate-spin" /> : <ShieldAlert className="ms-2 h-4 w-4" />}
            {kill?.killed ? 'رجّع تشغيل الميزة' : 'أوقف الميزة فورًا'}
          </Button>
        </CardContent>
      </Card>

      {/* Per-flow switch */}
      <Card className={flow.enabled ? 'rounded-xl border border-success/30 bg-surface' : 'rounded-xl border border-warning/30 bg-surface'}>
        <CardContent className="flex flex-wrap items-center justify-between gap-4 p-5">
          <div className="flex items-center gap-3">
            <Power className={flow.enabled ? 'h-5 w-5 text-success' : 'h-5 w-5 text-warning'} />
            <div>
              <div className="font-semibold">{flow.enabled ? 'الفلو شغّال' : 'الفلو مقفول'}</div>
              <div className="text-sm text-text-muted">
                {flow.enabled
                  ? 'العملاء الجداد بيدخلوا على الفلو ده'
                  : 'مفيش أي عميل بيشوف الفلو — النظام القديم شغّال'}
              </div>
              {/* Two switches that disagree read as one healthy green switch
                  unless we say otherwise — the exact shape of "I turned it on
                  and nothing happened". */}
              {flow.enabled && kill?.killed && (
                <div className="text-xs text-danger mt-1 font-medium">
                  🛑 بس مفتاح الإيقاف الطارئ فوق مقفول — الفلو مش شغّال فعليًا. شيله الأول.
                </div>
              )}
            </div>
          </div>
          <div className="flex items-center gap-3">
            <Badge variant="outline">نسخة {fmtNumber(flow.version)}</Badge>
            <Switch className="shrink-0 data-[state=unchecked]:bg-border" checked={flow.enabled} onCheckedChange={toggleEnabled} disabled={saving} />
          </div>
        </CardContent>
      </Card>

      {issues.length > 0 && (
        <Section title="أخطاء لازم تتصلّح" className="relative min-w-0 rounded-2xl border-danger/40 bg-danger/10 p-5 [&>h2]:ps-6 [&>h2]:text-danger">
          <AlertTriangle className="absolute start-5 top-5 !mt-0 h-4 w-4" />
          <div className="space-y-3">
            <ul className="text-sm space-y-1">
              {issues.map((i, n) => (
                <li key={n}>• {i.stepId ? <b>{i.stepId}: </b> : null}{i.message}</li>
              ))}
            </ul>

          </div>
        </Section>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        {/* Steps */}
        <Card className="rounded-2xl border-border bg-surface text-text min-w-0 lg:col-span-1">
          <CardHeader className="pb-2"><CardTitle className="text-base">الخطوات ({fmtNumber(flow.steps.length)})</CardTitle></CardHeader>
          <CardContent className="p-2">
            {/* Plain overflow div — a Radix ScrollArea with max-h never scrolls. */}
            <div className="max-h-[60vh] overflow-y-auto space-y-1">
              {flow.steps.map((s) => {
                const Icon = STEP_ICONS[s.type];
                const isEntry = s.id === flow.entryStepId;
                return (
                  <button
                    key={s.id}
                    onClick={() => setSelectedStepId(s.id)}
                    className={`w-full text-start p-3 rounded-xl flex items-center gap-3 transition-colors text-text ${
                      selectedStepId === s.id ? 'bg-primary/10 ring-1 ring-primary/40' : 'bg-surface hover:bg-surface/80 border border-border/50'
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0 text-text-muted" />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium truncate">{s.id}</div>
                      <div className="text-xs text-text-muted truncate">{s.prompt}</div>
                    </div>
                    {isEntry && <Badge variant="secondary" className="text-[10px] shrink-0">البداية</Badge>}
                    <ChevronRight className="h-3 w-3 shrink-0 text-text-muted rotate-180" />
                  </button>
                );
              })}
            </div>
          </CardContent>
        </Card>

        {/* Editor + preview */}
        <Card className="rounded-2xl border-border bg-surface text-text min-w-0 lg:col-span-2">
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2">
              {selected ? <>تعديل: <code className="text-xs">{selected.id}</code>
                <Badge variant="outline" className="text-[10px]">{STEP_LABELS[selected.type]}</Badge></> : 'اختار خطوة'}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {selected && (
              <>
                {selected.header !== undefined && (
                  <div>
                    <label className="text-xs text-text-muted">العنوان (≤ {fmtNumber(WA_LIMITS.headerMax)})</label>
                    <Input className="min-w-0 border-border bg-surface text-text"
                      value={selected.header || ''}
                      maxLength={WA_LIMITS.headerMax}
                      onChange={(e) => updateStep(selected.id, { header: e.target.value })}
                    />
                  </div>
                )}
                <div>
                  <label className="text-xs text-text-muted">
                    نص الرسالة (≤ {fmtNumber(selected.type === 'buttons' ? WA_LIMITS.bodyMaxButtons : WA_LIMITS.bodyMaxList)})
                  </label>
                  <Textarea className="min-w-0 border-border bg-surface text-text"
                    rows={4}
                    value={selected.prompt}
                    maxLength={selected.type === 'buttons' ? WA_LIMITS.bodyMaxButtons : WA_LIMITS.bodyMaxList}
                    onChange={(e) => updateStep(selected.id, { prompt: e.target.value })}
                  />
                </div>

                {(selected.options || []).length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs text-text-muted">
                      الاختيارات ({fmtNumber(selected.options!.length)}
                      {selected.type === 'buttons' ? ` / ${fmtNumber(WA_LIMITS.buttonsMax)}` : ` / ${fmtNumber(WA_LIMITS.listRowsMaxTotal)}`})
                    </div>
                    {selected.options!.map((o, idx) => (
                      <div key={o.id} className="flex flex-wrap gap-2 items-start">
                        <Input
                          className="min-w-0 flex-1 bg-surface border-border text-text"
                          value={o.title}
                          maxLength={WA_LIMITS.listRowTitleMax}
                          onChange={(e) => {
                            const options = [...selected.options!];
                            options[idx] = { ...o, title: e.target.value };
                            updateStep(selected.id, { options });
                          }}
                        />
                        {selected.type === 'list' && (
                          <Input
                            className="min-w-0 flex-1 bg-surface border-border text-text"
                            placeholder="الوصف"
                            value={o.description || ''}
                            maxLength={WA_LIMITS.listRowDescriptionMax}
                            onChange={(e) => {
                              const options = [...selected.options!];
                              options[idx] = { ...o, description: e.target.value };
                              updateStep(selected.id, { options });
                            }}
                          />
                        )}
                        <Badge variant="outline" className="text-[10px] mt-2 shrink-0">→ {o.next || selected.next || '—'}</Badge>
                      </div>
                    ))}
                  </div>
                )}

                {/* WhatsApp-shaped preview */}
                <div className="rounded-lg bg-[#0b141a] p-3">
                  <div className="text-[10px] text-white/40 mb-2">معاينة زي ما العميل هيشوفها</div>
                  <div className="bg-[#202c33] text-white rounded-lg p-3 max-w-sm text-sm space-y-1">
                    {selected.header && <div className="font-bold">{selected.header}</div>}
                    <div className="whitespace-pre-wrap">{selected.prompt}</div>
                    {selected.footer && <div className="text-[11px] text-white/50">{selected.footer}</div>}
                    {selected.type === 'list' && (
                      <div className="mt-2 border-t border-white/10 pt-2 text-center text-[#00a884] font-medium">
                        ☰ {selected.listButtonText || 'اختار'}
                      </div>
                    )}
                    {selected.type === 'buttons' && (
                      <div className="mt-2 space-y-1">
                        {(selected.options || []).slice(0, WA_LIMITS.buttonsMax).map((o) => (
                          <div key={o.id} className="border-t border-white/10 pt-1 text-center text-[#00a884]">{o.title}</div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                <Button className="bg-primary text-primary-foreground hover:bg-primary/90" onClick={() => publish(flow, `تعديل ${selected.id}`)} disabled={saving}>
                  {saving ? <Loader2 className="ms-2 h-4 w-4 animate-spin" /> : <Save className="ms-2 h-4 w-4" />}
                  انشر التعديل
                </Button>
              </>
            )}
          </CardContent>
        </Card>
      </div>

      {/* AI assistant */}
      <Section title="المساعد الذكي" className="relative min-w-0 rounded-2xl p-5 [&>h2]:ps-6">
        <Sparkles className="absolute start-5 top-5 !mt-0 h-4 w-4 text-primary" />
        <div className="space-y-3">
          <Textarea className="min-w-0 border-border bg-surface text-text"
            rows={2}
            placeholder='مثال: "خلي أول سؤال يسأل عن المجال قبل نوع الخدمة" أو "زوّد اختيار Cover Letter لوحده"'
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
          />
          <Button className="bg-surface text-text border border-border" onClick={askAi} disabled={aiBusy || !instruction.trim()} variant="secondary">
            {aiBusy ? <Loader2 className="ms-2 h-4 w-4 animate-spin" /> : <Sparkles className="ms-2 h-4 w-4" />}
            اقترح تعديل
          </Button>

          {proposal && (
            <div className="rounded-xl border border-primary/20 bg-primary/5 p-4 space-y-3">
              <div className="flex items-center gap-2 text-sm font-medium">
                <CheckCircle2 className="h-4 w-4 text-success" /> اقتراح — لسه متحفظش
              </div>
              <p className="text-sm text-text-muted">{proposal.summary}</p>
              {proposal.warnings.length > 0 && (
                <ul className="text-xs text-warning space-y-1">
                  {proposal.warnings.map((w, i) => <li key={i}>⚠️ {w}</li>)}
                </ul>
              )}
              <div className="text-xs text-text-muted">
                الخطوات: {fmtNumber(flow.steps.length)} → <b>{fmtNumber(proposal.flow.steps.length)}</b>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button className="bg-primary text-primary-foreground hover:bg-primary/90"
                  size="sm"
                  onClick={async () => {
                    const ok = await publish(proposal.flow, `تعديل بالمساعد: ${instruction.slice(0, 80)}`);
                    if (ok) { setProposal(null); setInstruction(''); }
                  }}
                  disabled={saving}
                >
                  <Save className="ms-2 h-4 w-4" /> انشر الاقتراح
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setProposal(null)}>إلغاء</Button>
              </div>
            </div>
          )}

        </div>
      </Section>

      <div className="grid gap-4 md:grid-cols-2">
        {/* Test send + staging numbers */}
        <Section title="اختبر على رقمك" className="relative min-w-0 rounded-2xl p-5 [&>h2]:ps-6">
          <Send className="absolute start-5 top-5 !mt-0 h-4 w-4" />
          <div className="space-y-3">
            <p className="text-xs text-text-muted">
              بيبعت خطوة البداية فعليًا على واتساب. لأرقام الفريق المسجّلة فقط.
            </p>
            <div className="flex flex-wrap sm:flex-nowrap gap-2">
              <Input className="min-w-0 border-border bg-surface text-text" placeholder="01xxxxxxxxx" value={testPhone} onChange={(e) => setTestPhone(e.target.value)} />
              <Button className="bg-primary text-primary-foreground hover:bg-primary/90" onClick={testSend} disabled={testing || !testPhone.trim()}>
                {testing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              </Button>
            </div>

            <div className="border-t border-border pt-3 space-y-2">
              <div className="text-xs font-medium">أرقام التجربة</div>
              <p className="text-xs text-text-muted">
                الأرقام دي بتمشي الفلو <b>كامل</b> حتى وهو مقفول — عشان تجرّب الرحلة من
                الأول للآخر قبل ما أي عميل يشوفها. العملاء العاديين مش هيتأثروا.
              </p>
              <div className="flex flex-wrap sm:flex-nowrap gap-2">
                <Input className="min-w-0 border-border bg-surface text-text"
                  placeholder="01xxxxxxxxx، افصل بينهم بفاصلة"
                  value={testPhonesInput}
                  onChange={(e) => setTestPhonesInput(e.target.value)}
                />
                <Button className="bg-surface text-text border border-border" variant="secondary" onClick={saveTestPhones} disabled={savingTesters}>
                  {savingTesters ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                </Button>
              </div>
              {!!kill?.testPhones?.length && (
                <div className="flex flex-wrap gap-1">
                  {kill.testPhones.map((p) => (
                    <Badge key={p} variant="outline" className="text-[10px]">{p}</Badge>
                  ))}
                </div>
              )}
            </div>

            {/* Diagnostics — the answer to "I messaged it and nothing happened" */}
            <div className="border-t border-border pt-3 space-y-2">
              <div className="text-xs font-medium flex items-center gap-1">
                <Stethoscope className="h-3 w-3" /> ليه الفلو مردّش؟
              </div>
              <div className="flex flex-wrap gap-2">
                <Button className="border-border bg-surface text-text" variant="outline" size="sm" onClick={diagnose} disabled={diagnosing || !testPhone.trim()}>
                  {diagnosing ? <Loader2 className="ms-2 h-4 w-4 animate-spin" /> : <Stethoscope className="ms-2 h-4 w-4" />}
                  افحص الرقم اللي فوق
                </Button>
                <Button className="border-border bg-surface text-text" variant="outline" size="sm" onClick={resetTest} disabled={resetting || !testPhone.trim()}>
                  {resetting ? <Loader2 className="ms-2 h-4 w-4 animate-spin" /> : <RotateCcw className="ms-2 h-4 w-4" />}
                  ابدأ التجربة من الأول
                </Button>
              </div>

              {diag && (
                <div className="rounded-xl border border-border bg-surface p-4 space-y-2 text-xs">
                  <div className={diag.verdict.willRun ? 'text-success font-semibold' : 'text-danger font-semibold'}>
                    {diag.verdict.willRun
                      ? '✅ الفلو هيشتغل على الرقم ده'
                      : `🛑 مش هيشتغل — ${diag.verdict.reasonLabel || diag.verdict.reason}`}
                  </div>
                  <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-text-muted">
                    <span>رقم تجربة</span><b>{diag.verdict.isTestNumber ? 'أيوه' : 'لأ'}</b>
                    <span>مفتاح الإيقاف</span><b>{diag.switches.runtimeKilled ? 'مقفول 🛑' : 'شغّال'}</b>
                    <span>الـ AI العام</span><b>{diag.switches.globalAiEnabled ? 'شغّال' : 'مقفول'}</b>
                    <span>الفلو مفعّل</span><b>{diag.switches.flowEnabled ? 'أيوه' : 'لأ'}</b>
                    <span>خطوات الفلو</span><b>{fmtNumber(diag.switches.flowSteps)}</b>
                    <span>الجسر (cveeez.net)</span><b>{diag.switches.bridgeConfigured ? 'متظبط' : 'مش متظبط'}</b>
                    <span>المحادثة موجودة</span><b>{diag.conversation.exists ? 'أيوه' : 'لأ'}</b>
                    {diag.conversation.exists && (
                      <>
                        <span>آخر رد بشري</span>
                        <b>{diag.conversation.hoursSinceHumanReply != null ? `من ${fmtNumber(diag.conversation.hoursSinceHumanReply, 2)} ساعة` : 'مفيش'}</b>
                        <span>متصعّدة</span><b>{diag.conversation.escalated ? 'أيوه' : 'لأ'}</b>
                        <span>خطوة الفلو الحالية</span><b>{diag.conversation.funnelState?.stepId || 'مفيش'}</b>
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>

          </div>
        </Section>

        {/* Versions */}
        <Section title="النسخ السابقة" className="relative min-w-0 rounded-2xl p-5 [&>h2]:ps-6">
          <RotateCcw className="absolute start-5 top-5 !mt-0 h-4 w-4" />
          <div className="space-y-3">
            <div className="max-h-64 overflow-y-auto space-y-1">
              {versions.length === 0 && <p className="text-xs text-text-muted p-2">مفيش نسخ سابقة لسه.</p>}
              {versions.map((v) => (
                <div key={v.version} className="flex flex-wrap items-center justify-between gap-2 p-2 rounded hover:bg-surface/80 text-sm">
                  <div className="min-w-0">
                    <div className="font-medium">نسخة {fmtNumber(v.version)}</div>
                    <div className="text-xs text-text-muted truncate">
                      {v.updatedByName || '—'} · {fmtNumber(v.stepCount)} خطوة{v.note ? ` · ${v.note}` : ''}
                    </div>
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => rollback(v.version)} disabled={saving}>رجوع</Button>
                </div>
              ))}
            </div>

          </div>
        </Section>
      </div>
    </div>
  );
}
