'use client';

import { useState, useEffect, useCallback } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from '@/components/ui/dialog';
import { ScrollArea } from '@/components/ui/scroll-area';
import { List, Plus, Trash2, Loader2, Pencil, Save, FileText, Sparkles } from 'lucide-react';
import { getAuth } from 'firebase/auth';
import { useUser } from '@/firebase/auth/use-user';

interface Row { id: string; title: string; description: string; }
interface Section { title: string; rows: Row[]; }

type Trigger = 'services_inquiry' | 'pricing_inquiry' | 'delivery_inquiry' | 'manual_only';

const TRIGGER_LABELS: Record<Trigger, string> = {
  services_inquiry: '🛍️ يرسل تلقائياً عند سؤال عن الخدمات',
  pricing_inquiry: '💰 يرسل تلقائياً عند سؤال عن السعر',
  delivery_inquiry: '⏱️ يرسل تلقائياً عند سؤال عن التسليم',
  manual_only: '👤 يدوي فقط (لا يرسله الـ AI)',
};

interface Template {
  id: string;
  name: string;
  trigger: Trigger;
  header: string;
  body: string;
  footer: string;
  buttonText: string;
  sections: Section[];
  enabled: boolean;
  createdByName: string;
  updatedAt: number;
}

const EMPTY_FORM = {
  id: '' as string,
  name: '',
  trigger: 'manual_only' as Trigger,
  header: '',
  body: '',
  footer: '',
  buttonText: '',
  sections: [{ title: '', rows: [{ id: '', title: '', description: '' }] }] as Section[],
  enabled: true,
};

interface ListMessageBuilderProps {
  onSend: (data: { header: string; body: string; footer: string; buttonText: string; sections: Section[] }) => Promise<void>;
  disabled?: boolean;
}

export function ListMessageBuilder({ onSend, disabled }: ListMessageBuilderProps) {
  const { user } = useUser();
  const isAdmin = (user as { role?: string } | null)?.role === 'admin';
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<'browse' | 'edit'>('browse');
  const [templates, setTemplates] = useState<Template[]>([]);
  const [loading, setLoading] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [sending, setSending] = useState(false);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);

  const handleSeed = async () => {
    setSeeding(true);
    try {
      const token = await getToken();
      if (!token) return;
      const res = await fetch('/api/list-templates/seed', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) {
        alert(`فشل: ${data.error || res.status}`);
      } else if (data.added === 0) {
        alert(`كل النماذج الجاهزة موجودة بالفعل (${data.total})`);
      } else {
        alert(`✅ تم إضافة ${data.added} نموذج جديد (${data.skipped} موجود مسبقاً)`);
        await refresh();
      }
    } catch (err) {
      alert(`خطأ: ${err instanceof Error ? err.message : err}`);
    }
    setSeeding(false);
  };

  const totalRows = form.sections.reduce((sum, s) => sum + s.rows.length, 0);

  const isFormValid =
    form.name.trim() &&
    form.header.trim() && form.header.length <= 60 &&
    form.body.trim() && form.body.length <= 1024 &&
    form.footer.length <= 60 &&
    form.buttonText.trim() && form.buttonText.length <= 20 &&
    form.sections.length > 0 && form.sections.length <= 10 &&
    totalRows > 0 && totalRows <= 10 &&
    form.sections.every((s) =>
      s.title.trim() && s.title.length <= 24 &&
      s.rows.every((r) => r.id.trim() && r.title.trim() && r.title.length <= 24 && (r.description || '').length <= 72)
    );

  const getToken = async () => {
    const auth = getAuth();
    return auth.currentUser ? auth.currentUser.getIdToken() : null;
  };

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const token = await getToken();
      if (!token) return;
      const res = await fetch('/api/list-templates', { headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json();
      if (Array.isArray(data.items)) setTemplates(data.items);
    } catch (err) {
      console.error('list-templates fetch failed', err);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    if (open) refresh();
  }, [open, refresh]);

  const startNew = () => {
    setForm({ ...EMPTY_FORM, sections: EMPTY_FORM.sections.map((s) => ({ ...s, rows: [...s.rows] })) });
    setView('edit');
  };

  const startEdit = (t: Template) => {
    setForm({
      id: t.id,
      name: t.name,
      trigger: t.trigger,
      header: t.header,
      body: t.body,
      footer: t.footer,
      buttonText: t.buttonText,
      sections: t.sections.map((s) => ({ title: s.title, rows: s.rows.map((r) => ({ ...r, description: r.description || '' })) })),
      enabled: t.enabled,
    });
    setView('edit');
  };

  const handleSave = async () => {
    setSavingId(form.id || 'new');
    try {
      const token = await getToken();
      if (!token) { alert('يرجى تسجيل الدخول مرة أخرى'); return; }
      const method = form.id ? 'PATCH' : 'POST';
      const res = await fetch('/api/list-templates', {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      const data = await res.json();
      if (!res.ok) {
        alert(`فشل الحفظ: ${data.error || res.status}`);
      } else {
        setView('browse');
        await refresh();
      }
    } catch (err) {
      alert(`خطأ: ${err instanceof Error ? err.message : err}`);
    }
    setSavingId(null);
  };

  const handleDelete = async (id: string) => {
    if (!confirm('حذف هذا النموذج؟')) return;
    try {
      const token = await getToken();
      if (!token) return;
      const res = await fetch(`/api/list-templates?id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) {
        alert(`فشل الحذف: ${data.error || res.status}`);
      } else {
        setTemplates((prev) => prev.filter((t) => t.id !== id));
      }
    } catch (err) {
      alert(`خطأ: ${err instanceof Error ? err.message : err}`);
    }
  };

  const handleSendTemplate = async (t: Template) => {
    setSending(true);
    try {
      await onSend({
        header: t.header, body: t.body, footer: t.footer,
        buttonText: t.buttonText, sections: t.sections,
      });
      setOpen(false);
    } catch (err) {
      console.error('send list failed', err);
    }
    setSending(false);
  };

  const handleSendCurrentForm = async () => {
    if (!isFormValid) return;
    setSending(true);
    try {
      await onSend({
        header: form.header, body: form.body, footer: form.footer,
        buttonText: form.buttonText, sections: form.sections,
      });
      setOpen(false);
    } catch (err) {
      console.error('send list failed', err);
    }
    setSending(false);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="shrink-0 h-8 w-8 rounded-full text-teal-500 hover:text-teal-600 hover:bg-teal-100 dark:hover:bg-teal-900/30"
          disabled={disabled}
          title="إرسال قائمة تفاعلية"
        >
          <List className="h-4 w-4" />
        </Button>
      </DialogTrigger>
      <DialogContent className="w-[95vw] max-w-2xl max-h-[85dvh] overflow-hidden flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
            <span>📋 القوائم التفاعلية</span>
            {view === 'browse' ? (
              <div className="flex items-center gap-1.5 flex-wrap">
                {isAdmin && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8 border-purple-300 dark:border-purple-700 text-purple-600 hover:bg-purple-50 dark:hover:bg-purple-900/30"
                    onClick={handleSeed}
                    disabled={seeding}
                    title="إضافة 5 نماذج جاهزة احترافية"
                  >
                    {seeding
                      ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />
                      : <Sparkles className="h-3.5 w-3.5 mr-1" />}
                    نماذج جاهزة
                  </Button>
                )}
                <Button size="sm" variant="outline" className="h-8" onClick={startNew}>
                  <Plus className="h-3.5 w-3.5 mr-1" /> نموذج جديد
                </Button>
              </div>
            ) : (
              <Button size="sm" variant="ghost" className="h-8" onClick={() => setView('browse')}>
                ← القائمة
              </Button>
            )}
          </DialogTitle>
        </DialogHeader>

        {view === 'browse' && (
          <ScrollArea className="flex-1 min-h-0 -mx-6 px-6">
            {loading ? (
              <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin" /></div>
            ) : templates.length === 0 ? (
              <div className="text-center py-12 text-muted-foreground">
                <FileText className="h-10 w-10 mx-auto mb-2 opacity-40" />
                <p className="text-sm mb-3">لا توجد نماذج بعد.</p>
                {isAdmin && (
                  <Button
                    size="sm"
                    variant="default"
                    className="bg-purple-600 hover:bg-purple-700"
                    onClick={handleSeed}
                    disabled={seeding}
                  >
                    {seeding
                      ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />
                      : <Sparkles className="h-3.5 w-3.5 mr-1" />}
                    تثبيت 5 نماذج جاهزة احترافية
                  </Button>
                )}
                <p className="text-[10px] mt-2 opacity-70">أو اضغط &quot;نموذج جديد&quot; لإنشاء واحد يدوياً</p>
              </div>
            ) : (
              <div className="space-y-2">
                {templates.map((t) => {
                  const totalT = t.sections.reduce((s, sec) => s + sec.rows.length, 0);
                  return (
                    <div key={t.id} className="border rounded-lg p-3 hover:border-teal-400 dark:hover:border-teal-600 transition">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <h3 className="text-sm font-semibold">{t.name}</h3>
                            {!t.enabled && <Badge variant="secondary" className="text-[10px]">معطّل</Badge>}
                          </div>
                          <p className="text-[11px] text-muted-foreground mt-0.5">{TRIGGER_LABELS[t.trigger]}</p>
                          <p className="text-xs text-foreground/80 mt-1.5 line-clamp-1"><strong>{t.header}</strong> — {t.body}</p>
                          <p className="text-[10px] text-muted-foreground mt-1">
                            {t.sections.length} قسم • {totalT} صف • {t.createdByName}
                          </p>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => startEdit(t)} title="تعديل">
                            <Pencil className="h-3 w-3" />
                          </Button>
                          <Button size="sm" variant="ghost" className="h-7 px-2 text-red-500 hover:text-red-600" onClick={() => handleDelete(t.id)} title="حذف">
                            <Trash2 className="h-3 w-3" />
                          </Button>
                          <Button
                            size="sm"
                            className="h-7 bg-teal-600 hover:bg-teal-700 text-white"
                            onClick={() => handleSendTemplate(t)}
                            disabled={sending}
                          >
                            {sending ? <Loader2 className="h-3 w-3 animate-spin" /> : 'إرسال'}
                          </Button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </ScrollArea>
        )}

        {view === 'edit' && (
          // On mobile the two panes stack (grid-cols-1); letting the whole
          // container scroll keeps the live-preview reachable. On md+ each pane
          // gets its own fixed-height scroll.
          <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-2 gap-3 overflow-y-auto md:overflow-hidden">
            {/* Editor — plain overflow div (md only) to avoid Radix ScrollArea's
                max-h trap; on mobile it flows into the scrolling container. */}
            <div className="md:h-[55vh] md:overflow-y-auto md:pr-2 overscroll-contain">
              <div className="space-y-2.5">
                <div>
                  <Label className="text-xs">اسم النموذج (داخلي للإدارة)</Label>
                  <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="مثلاً: قائمة الخدمات الرئيسية" className="h-8 text-sm mt-1" />
                </div>
                <div>
                  <Label className="text-xs">متى يرسل؟</Label>
                  <select
                    value={form.trigger}
                    onChange={(e) => setForm({ ...form, trigger: e.target.value as Trigger })}
                    className="w-full h-8 text-sm mt-1 rounded-md border border-input bg-background px-2"
                  >
                    {(Object.keys(TRIGGER_LABELS) as Trigger[]).map((k) => (
                      <option key={k} value={k}>{TRIGGER_LABELS[k]}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <Label className="text-xs">العنوان (Header) — {form.header.length}/60</Label>
                  <Input value={form.header} onChange={(e) => setForm({ ...form, header: e.target.value })} maxLength={60} placeholder="خدمات CVeeez" className="h-8 text-sm mt-1" />
                </div>
                <div>
                  <Label className="text-xs">المحتوى (Body)</Label>
                  <Textarea value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} maxLength={1024} rows={2} placeholder="اختر الخدمة..." className="text-sm mt-1" />
                </div>
                <div>
                  <Label className="text-xs">الفوتر — {form.footer.length}/60</Label>
                  <Input value={form.footer} onChange={(e) => setForm({ ...form, footer: e.target.value })} maxLength={60} placeholder="CVeeez" className="h-8 text-sm mt-1" />
                </div>
                <div>
                  <Label className="text-xs">نص الزر — {form.buttonText.length}/20</Label>
                  <Input value={form.buttonText} onChange={(e) => setForm({ ...form, buttonText: e.target.value })} maxLength={20} placeholder="عرض الخدمات" className="h-8 text-sm mt-1" />
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <Label className="text-xs">الأقسام والصفوف ({totalRows}/10)</Label>
                    {form.sections.length < 10 && (
                      <Button variant="ghost" size="sm" className="h-6 text-xs" onClick={() => setForm({ ...form, sections: [...form.sections, { title: '', rows: [{ id: '', title: '', description: '' }] }] })}>
                        <Plus className="h-3 w-3 mr-1" /> قسم
                      </Button>
                    )}
                  </div>
                  {form.sections.map((section, si) => (
                    <div key={si} className="border rounded-md p-2 mb-2 bg-slate-50 dark:bg-slate-900/50">
                      <div className="flex gap-2 mb-1">
                        <Input
                          value={section.title}
                          onChange={(e) => { const s = [...form.sections]; s[si] = { ...s[si], title: e.target.value }; setForm({ ...form, sections: s }); }}
                          placeholder="عنوان القسم"
                          maxLength={24}
                          className="h-7 text-xs"
                        />
                        <Button variant="ghost" size="icon" className="h-7 w-7 text-red-400" onClick={() => setForm({ ...form, sections: form.sections.filter((_, i) => i !== si) })}>
                          <Trash2 className="h-3 w-3" />
                        </Button>
                      </div>
                      {section.rows.map((row, ri) => (
                        <div key={ri} className="flex gap-1 mb-1">
                          <Input value={row.id} onChange={(e) => { const s = [...form.sections]; s[si] = { ...s[si], rows: s[si].rows.map((r, i) => i === ri ? { ...r, id: e.target.value } : r) }; setForm({ ...form, sections: s }); }} placeholder="ID" className="h-6 text-[10px] w-14" />
                          <Input value={row.title} onChange={(e) => { const s = [...form.sections]; s[si] = { ...s[si], rows: s[si].rows.map((r, i) => i === ri ? { ...r, title: e.target.value } : r) }; setForm({ ...form, sections: s }); }} placeholder="ATS — 200ج" maxLength={24} className="h-6 text-[10px]" />
                          <Input value={row.description} onChange={(e) => { const s = [...form.sections]; s[si] = { ...s[si], rows: s[si].rows.map((r, i) => i === ri ? { ...r, description: e.target.value } : r) }; setForm({ ...form, sections: s }); }} placeholder="وصف قصير (72)" maxLength={72} className="h-6 text-[10px]" />
                          <Button variant="ghost" size="icon" className="h-6 w-6 text-red-400 shrink-0" onClick={() => { const s = [...form.sections]; s[si] = { ...s[si], rows: s[si].rows.filter((_, i) => i !== ri) }; setForm({ ...form, sections: s }); }}>
                            <Trash2 className="h-2.5 w-2.5" />
                          </Button>
                        </div>
                      ))}
                      {totalRows < 10 && (
                        <Button variant="ghost" size="sm" className="h-5 text-[10px]" onClick={() => { const s = [...form.sections]; s[si] = { ...s[si], rows: [...s[si].rows, { id: '', title: '', description: '' }] }; setForm({ ...form, sections: s }); }}>
                          + صف
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
                <label className="flex items-center gap-2 text-xs cursor-pointer">
                  <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />
                  مفعّل (يرسله الـ AI تلقائياً عند المطابقة)
                </label>
              </div>
            </div>

            {/* Live preview */}
            <div className="bg-emerald-50 dark:bg-emerald-950/30 rounded-lg p-3 md:overflow-y-auto md:h-[55vh]">
              <p className="text-[10px] text-emerald-700 dark:text-emerald-300 mb-2 font-medium">📱 معاينة الواتساب</p>
              <div className="bg-white dark:bg-slate-900 rounded-lg shadow-sm border border-slate-200 dark:border-slate-700 overflow-hidden">
                {form.header && (
                  <div className="px-3 pt-2 pb-1 border-b border-slate-100 dark:border-slate-800">
                    <p className="text-sm font-bold">{form.header}</p>
                  </div>
                )}
                {form.body && (
                  <div className="px-3 py-2">
                    <p className="text-sm whitespace-pre-wrap">{form.body}</p>
                  </div>
                )}
                {form.footer && (
                  <div className="px-3 pb-2">
                    <p className="text-[11px] text-muted-foreground">{form.footer}</p>
                  </div>
                )}
                {form.buttonText && (
                  <div className="border-t border-slate-100 dark:border-slate-800 px-3 py-2 text-center">
                    <p className="text-sm text-emerald-600 dark:text-emerald-400 font-medium">📋 {form.buttonText}</p>
                  </div>
                )}
              </div>
              <div className="mt-3 bg-white dark:bg-slate-900 rounded-lg shadow-sm border border-slate-200 dark:border-slate-700 overflow-hidden">
                <div className="px-3 py-2 border-b border-slate-100 dark:border-slate-800">
                  <p className="text-xs text-muted-foreground">العميل سيرى هذه القائمة عند الضغط:</p>
                </div>
                {form.sections.map((s, si) => (
                  <div key={si}>
                    {s.title && (
                      <div className="px-3 pt-2 pb-1 bg-slate-50 dark:bg-slate-800/50">
                        <p className="text-[10px] uppercase tracking-wide text-muted-foreground font-medium">{s.title}</p>
                      </div>
                    )}
                    {s.rows.map((r, ri) => (
                      r.title && (
                        <div key={ri} className="px-3 py-2 border-t border-slate-100 dark:border-slate-800">
                          <p className="text-sm font-medium">{r.title}</p>
                          {r.description && <p className="text-[11px] text-muted-foreground">{r.description}</p>}
                        </div>
                      )
                    ))}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {view === 'edit' && (
          <DialogFooter className="border-t pt-3 gap-2">
            <Button variant="outline" onClick={handleSendCurrentForm} disabled={!isFormValid || sending}>
              {sending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
              إرسال بدون حفظ
            </Button>
            <Button onClick={handleSave} disabled={!isFormValid || savingId !== null}>
              {savingId ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Save className="h-4 w-4 mr-1" />}
              {form.id ? 'حفظ التعديلات' : 'حفظ كنموذج'}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
