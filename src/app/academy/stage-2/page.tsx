'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Loader2, Send, Flag, CheckCircle2, XCircle, AlertTriangle, Bot } from 'lucide-react';

interface Msg { role: 'customer' | 'trainee'; text: string; }
interface Dim { key: string; label: string; score: number; weight: number; evidenceQuote: string; note: string; }
interface Grade {
  dimensions: Dim[]; weightedScore: number; reachedClose: boolean;
  hardFails: { type: string; evidence: string }[]; avgLatencyMs: number; summary: string; verdict: string;
}

const VERDICT: Record<string, { t: string; c: string }> = {
  excellent: { t: 'ممتاز 🎉', c: 'text-emerald-600 dark:text-emerald-400' },
  good: { t: 'كويس 👍', c: 'text-emerald-600 dark:text-emerald-400' },
  needs_work: { t: 'محتاج شغل', c: 'text-amber-600 dark:text-amber-400' },
  fail: { t: 'راسب', c: 'text-red-600 dark:text-red-400' },
};

export default function Stage2Page() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [simId, setSimId] = useState('');
  const [label, setLabel] = useState('');
  const [index, setIndex] = useState(1);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [ended, setEnded] = useState(false);
  const [grading, setGrading] = useState(false);
  const [grade, setGrade] = useState<Grade | null>(null);
  const [aiWarning, setAiWarning] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  const start = useCallback(async () => {
    setLoading(true); setError(''); setGrade(null); setEnded(false); setMessages([]);
    try {
      const res = await fetch('/api/academy/sim/start', { method: 'POST' });
      if (res.status === 401) { router.replace('/academy'); return; }
      if (res.status === 403) { router.replace('/academy/welcome'); return; }
      const d = await res.json();
      if (!res.ok || d.error) {
        setError(d.error === 'no_personas' ? 'المدير لسه مبناش شخصيات المحاكاة (من صفحة الأكاديمية → «استخرج الشخصيات»).' : 'حصل خطأ في بدء المحاكاة.');
        return;
      }
      setSimId(d.simId); setLabel(d.label || ''); setIndex(d.index || 1);
      setMessages([{ role: 'customer', text: d.opening }]);
    } catch { setError('تعذّر الاتصال.'); } finally { setLoading(false); }
  }, [router]);

  useEffect(() => { start(); }, [start]);
  useEffect(() => { scrollRef.current?.scrollTo(0, scrollRef.current.scrollHeight); }, [messages, grading]);

  const gradeNow = useCallback(async (id: string) => {
    setEnded(true); setGrading(true);
    try {
      const res = await fetch('/api/academy/sim/end', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ simId: id }),
      });
      const d = await res.json();
      if (res.ok) setGrade(d);
    } catch { /* ignore */ } finally { setGrading(false); }
  }, []);

  const send = async () => {
    const text = input.trim();
    if (!text || sending || ended) return;
    setInput(''); setSending(true);
    setMessages((m) => [...m, { role: 'trainee', text }]);
    try {
      const res = await fetch('/api/academy/sim/turn', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ simId, traineeText: text }),
      });
      const d = await res.json();
      if (d.aiUnavailable) { setAiWarning(true); return; }
      setAiWarning(false);
      if (d.customerReply) setMessages((m) => [...m, { role: 'customer', text: d.customerReply }]);
      if (d.ended) gradeNow(simId);
    } catch { /* ignore */ } finally { setSending(false); }
  };

  if (loading) {
    return <div className="min-h-screen flex items-center justify-center gap-2 text-slate-500"><Loader2 className="h-5 w-5 animate-spin" /> جارٍ تجهيز المحاكاة…</div>;
  }
  if (error) {
    return (
      <div className="max-w-md mx-auto px-4 py-20 text-center space-y-4">
        <p className="text-slate-600 dark:text-slate-300">{error}</p>
        <Button variant="outline" onClick={() => router.replace('/academy/welcome')}>رجوع</Button>
      </div>
    );
  }

  // ── Grade screen ──
  if (grade) {
    const v = VERDICT[grade.verdict] || VERDICT.needs_work;
    return (
      <div className="max-w-2xl mx-auto px-4 py-8">
        <h1 className="text-xl font-bold mb-1">نتيجة المحادثة {index}</h1>
        <p className={`text-2xl font-extrabold ${v.c} mb-4`}>{v.t} — {grade.weightedScore}%</p>

        {grade.hardFails.length > 0 && (
          <div className="rounded-xl border border-red-200 dark:border-red-900 bg-red-50/60 dark:bg-red-950/20 p-4 mb-4">
            <p className="flex items-center gap-2 font-semibold text-red-700 dark:text-red-400 mb-1"><AlertTriangle className="w-4 h-4" /> أخطاء جسيمة (رسوب فوري):</p>
            <ul className="text-sm space-y-1 pr-5 list-disc text-red-700 dark:text-red-300">
              {grade.hardFails.map((h, i) => <li key={i}>{h.type}{h.evidence ? ` — «${h.evidence}»` : ''}</li>)}
            </ul>
          </div>
        )}

        <div className="space-y-2 mb-4">
          {grade.dimensions.map((d) => (
            <div key={d.key} className="rounded-lg border border-slate-100 dark:border-slate-800 p-3">
              <div className="flex items-center justify-between text-sm">
                <span className="font-medium">{d.label}</span>
                <span className={d.score >= 2 ? 'text-emerald-600' : d.score === 1 ? 'text-amber-600' : 'text-red-600'}>{d.score}/3</span>
              </div>
              {d.note && <p className="text-xs text-slate-500 mt-1">{d.note}</p>}
              {d.evidenceQuote && <p className="text-xs text-slate-400 mt-0.5">الدليل: «{d.evidenceQuote}»</p>}
            </div>
          ))}
        </div>

        <div className="rounded-xl bg-slate-50 dark:bg-slate-900/50 p-4 text-sm mb-6">
          <p>{grade.summary}</p>
          <p className="text-xs text-slate-500 mt-2">
            {grade.reachedClose ? '✓ وصلت لإغلاق' : '✗ مقفلتش'} · متوسط سرعة ردّك: {Math.round(grade.avgLatencyMs / 1000)} ثانية
          </p>
        </div>

        <div className="flex gap-3">
          <Button className="flex-1 bg-emerald-600 hover:bg-emerald-700 text-white" onClick={start}>المحادثة الجاية</Button>
          <Button variant="outline" onClick={() => router.replace('/academy/welcome')}>خروج</Button>
        </div>
      </div>
    );
  }

  // ── Chat screen ──
  return (
    <div className="max-w-2xl mx-auto px-4 py-6 flex flex-col h-screen">
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2 text-emerald-600 dark:text-emerald-400">
          <Bot className="w-5 h-5" />
          <span className="font-semibold text-sm">المحاكاة التدريبية — محادثة {index}</span>
        </div>
        <span className="text-[11px] text-slate-400">{label}</span>
      </div>

      <div ref={scrollRef} className="flex-1 overflow-y-auto space-y-2 rounded-2xl border border-slate-100 dark:border-slate-800 bg-white/50 dark:bg-slate-900/40 p-4 mb-3">
        {messages.map((m, i) => (
          <div key={i} className={`flex ${m.role === 'trainee' ? 'justify-end' : 'justify-start'}`}>
            <div className={`max-w-[80%] rounded-2xl px-3.5 py-2 text-sm ${
              m.role === 'trainee'
                ? 'bg-emerald-600 text-white rounded-tl-sm'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 rounded-tr-sm'
            }`}>
              {m.text}
            </div>
          </div>
        ))}
        {sending && <div className="flex justify-start"><div className="rounded-2xl px-3.5 py-2 bg-slate-100 dark:bg-slate-800 text-slate-400 text-sm"><Loader2 className="w-4 h-4 animate-spin inline" /></div></div>}
        {grading && <div className="text-center text-sm text-slate-500 py-2"><Loader2 className="w-4 h-4 animate-spin inline ml-1" /> بنقيّم المحادثة…</div>}
      </div>

      {aiWarning && (
        <div className="mb-2 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
          ⚠️ محرّك الـAI مش متاح دلوقتي (مفيش مفتاح شغّال). ضيف مفتاح Gemini أو Groq في <code>.env.local</code> وأعد تشغيل السيرفر، أو جرّبها على Vercel. رسالتك اتحفظت — ابعت تاني بعد ما تظبط المفتاح.
        </div>
      )}

      <div className="flex items-end gap-2">
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
          placeholder="اكتب ردّك للعميل…"
          rows={2}
          disabled={ended}
          className="flex-1 resize-none rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-emerald-400"
        />
        <div className="flex flex-col gap-1.5">
          <Button size="icon" className="bg-emerald-600 hover:bg-emerald-700 text-white" onClick={send} disabled={sending || ended || !input.trim()}>
            <Send className="w-4 h-4" />
          </Button>
          <Button size="icon" variant="outline" title="إنهاء المحادثة وتقييمها" onClick={() => gradeNow(simId)} disabled={ended}>
            <Flag className="w-4 h-4" />
          </Button>
        </div>
      </div>
    </div>
  );
}
