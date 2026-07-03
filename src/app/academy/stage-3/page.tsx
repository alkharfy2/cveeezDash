'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Loader2, Send, Flag, Trophy, ArrowLeft } from 'lucide-react';

interface Msg { role: 'customer' | 'trainee'; text: string; }
interface Correction {
  label: string;
  correction: { idealModel: string; whatWasWrong: string; quotedTraineeLine: string };
}

type Phase = 'loading' | 'chat' | 'between' | 'finished' | 'error';

export default function Stage3Page() {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>('loading');
  const [error, setError] = useState('');
  const [simId, setSimId] = useState('');
  const [index, setIndex] = useState(1);
  const [examMin, setExamMin] = useState(12);
  const [examMax, setExamMax] = useState(25);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [ending, setEnding] = useState(false);
  const [aiWarning, setAiWarning] = useState(false);
  const [corrections, setCorrections] = useState<Correction[]>([]);
  const [finishedStatus, setFinishedStatus] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);

  const loadFinished = useCallback(async () => {
    try {
      const r = await fetch('/api/academy/exam3/status');
      const d = await r.json();
      setCorrections(d.corrections || []);
      setFinishedStatus(d.status || '');
    } catch { /* ignore */ }
    setPhase('finished');
  }, []);

  const startConversation = useCallback(async () => {
    setPhase('loading'); setError(''); setMessages([]); setAiWarning(false);
    try {
      const res = await fetch('/api/academy/sim/start', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stage: 3 }),
      });
      if (res.status === 401) { router.replace('/academy'); return; }
      if (res.status === 403) { router.replace('/academy/welcome'); return; }
      const d = await res.json();
      if (d.examComplete) { await loadFinished(); return; }
      if (!res.ok || d.error) {
        setError(d.error === 'no_personas' ? 'المدير لسه مبناش شخصيات الامتحان.' : 'حصل خطأ في بدء الامتحان.');
        setPhase('error'); return;
      }
      setSimId(d.simId); setIndex(d.index || 1); setExamMin(d.examMin || 12); setExamMax(d.examMax || 25);
      // Resumed conversation → restore the turns so far; otherwise start with the opening.
      setMessages(
        d.resumed && Array.isArray(d.turns)
          ? d.turns.map((x: { role: string; text: string }) => ({ role: x.role === 'trainee' ? 'trainee' : 'customer', text: x.text }))
          : [{ role: 'customer', text: d.opening }],
      );
      setPhase('chat');
    } catch { setError('تعذّر الاتصال.'); setPhase('error'); }
  }, [router, loadFinished]);

  useEffect(() => { startConversation(); }, [startConversation]);
  useEffect(() => { scrollRef.current?.scrollTo(0, scrollRef.current.scrollHeight); }, [messages, sending]);

  const endConversation = useCallback(async (id: string) => {
    setEnding(true);
    try {
      const res = await fetch('/api/academy/sim/end', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ simId: id }),
      });
      const d = await res.json();
      if (d.examComplete) { await loadFinished(); }
      else { setPhase('between'); }
    } catch { setPhase('between'); } finally { setEnding(false); }
  }, [loadFinished]);

  const send = async () => {
    const text = input.trim();
    if (!text || sending || ending) return;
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
      if (d.ended) endConversation(simId);
    } catch { /* ignore */ } finally { setSending(false); }
  };

  if (phase === 'loading') {
    return <div className="min-h-screen flex items-center justify-center gap-2 text-slate-500"><Loader2 className="h-5 w-5 animate-spin" /> جارٍ التجهيز…</div>;
  }
  if (phase === 'error') {
    return (
      <div className="max-w-md mx-auto px-4 py-20 text-center space-y-4">
        <p className="text-slate-600 dark:text-slate-300">{error}</p>
        <Button variant="outline" onClick={() => router.replace('/academy/welcome')}>رجوع</Button>
      </div>
    );
  }

  // ── Exam finished — awaiting manager review + per-conversation corrections ──
  if (phase === 'finished') {
    return (
      <div className="max-w-2xl mx-auto px-4 py-10">
        <div className="text-center mb-6">
          <div className="inline-flex p-3 rounded-2xl bg-emerald-500/10 mb-3"><Trophy className="w-8 h-8 text-emerald-600 dark:text-emerald-400" /></div>
          {finishedStatus === 'passed' ? (
            <>
              <h1 className="text-xl font-bold">خلّصت الأكاديمية 🎉</h1>
              <p className="text-slate-500 mt-1 text-sm">في انتظار تفعيل حساب الداشبورد من المدير.</p>
            </>
          ) : finishedStatus === 'failed' ? (
            <>
              <h1 className="text-xl font-bold text-red-600 dark:text-red-400">للأسف مجتزتش الاختبار</h1>
              <p className="text-slate-500 mt-1 text-sm">كلّم المدير لإعادة المحاولة.</p>
            </>
          ) : (
            <>
              <h1 className="text-xl font-bold">خلّصت الاختبار الحقيقي</h1>
              <p className="text-slate-500 mt-1 text-sm">النتيجة النهائية بيعتمدها المدير.</p>
              <p className="inline-block mt-3 text-xs px-3 py-1 rounded-full bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-300">⏳ في انتظار اعتماد المدير</p>
            </>
          )}
        </div>

        {corrections.length > 0 && (
          <>
            <h2 className="font-semibold text-sm mb-2">تصحيح المحادثات (للتعلّم):</h2>
            <div className="space-y-2 mb-6">
              {corrections.map((cr, i) => (
                <div key={i} className="rounded-lg border border-slate-100 dark:border-slate-800 p-3 text-sm">
                  <div className="flex items-center justify-between mb-1">
                    <span className="font-medium">محادثة {i + 1}{cr.label ? ` — ${cr.label}` : ''}</span>
                  </div>
                  <p className="text-xs text-slate-500">النموذج المثالي: «{cr.correction.idealModel}»</p>
                  {cr.correction.whatWasWrong && <p className="text-xs text-red-600 dark:text-red-400 mt-0.5">الملاحظات: {cr.correction.whatWasWrong}</p>}
                  {cr.correction.quotedTraineeLine && <p className="text-xs text-slate-400 mt-0.5">من كلامك: «{cr.correction.quotedTraineeLine}»</p>}
                </div>
              ))}
            </div>
          </>
        )}

        <Button variant="outline" className="w-full" onClick={() => router.replace('/academy/welcome')}>خروج</Button>
      </div>
    );
  }

  // ── Between conversations ──
  if (phase === 'between') {
    return (
      <div className="max-w-md mx-auto px-4 py-20 text-center space-y-4">
        <p className="text-slate-600 dark:text-slate-300">خلّصت محادثة {index}. جاهز للمحادثة الجاية؟</p>
        <p className="text-xs text-slate-400">الاختبار بيوقف لوحده لما نوصل لقرار واضح (بين {examMin} و{examMax} محادثة).</p>
        <Button className="bg-emerald-600 hover:bg-emerald-700 text-white" onClick={startConversation} disabled={ending}>
          {ending ? <Loader2 className="w-4 h-4 animate-spin" /> : 'المحادثة الجاية'}
        </Button>
      </div>
    );
  }

  // ── Chat (no feedback shown during the summative exam) ──
  return (
    <div className="max-w-2xl mx-auto px-4 py-6 flex flex-col h-screen">
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2 text-emerald-600 dark:text-emerald-400">
          <Trophy className="w-5 h-5" />
          <span className="font-semibold text-sm">الاختبار الحقيقي — محادثة {index}</span>
        </div>
        <span className="text-[11px] text-amber-500">🔒 امتحان — من غير مساعدة</span>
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
        {ending && <div className="text-center text-sm text-slate-500 py-2"><Loader2 className="w-4 h-4 animate-spin inline ml-1" /> بنسجّل المحادثة…</div>}
      </div>

      {aiWarning && (
        <div className="mb-2 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
          ⚠️ محرّك الـAI مش متاح دلوقتي. رسالتك اتحفظت — ابعت تاني بعد لحظات.
        </div>
      )}

      <div className="flex items-end gap-2">
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
          placeholder="اكتب ردّك للعميل…"
          rows={2}
          disabled={ending}
          className="flex-1 resize-none rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-emerald-400"
        />
        <div className="flex flex-col gap-1.5">
          <Button size="icon" className="bg-emerald-600 hover:bg-emerald-700 text-white" onClick={send} disabled={sending || ending || !input.trim()}>
            <Send className="w-4 h-4" />
          </Button>
          <Button size="icon" variant="outline" title="إنهاء المحادثة" onClick={() => endConversation(simId)} disabled={ending}>
            <Flag className="w-4 h-4" />
          </Button>
        </div>
      </div>
      <button onClick={() => router.replace('/academy/welcome')} className="mt-2 text-xs text-slate-400 hover:text-slate-600 inline-flex items-center gap-1 self-start">
        <ArrowLeft className="w-3 h-3" /> خروج مؤقت (بتكمّل من مكانك)
      </button>
    </div>
  );
}
