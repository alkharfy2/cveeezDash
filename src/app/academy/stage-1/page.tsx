'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Loader2, CheckCircle2, XCircle, ChevronLeft, ChevronRight, BookOpen } from 'lucide-react';

interface Q { id: string; category: string; difficulty: number; text: string; options: string[]; }
interface Result { passed: boolean; score: number; correct: number; total: number; }

export default function Stage1Page() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [questions, setQuestions] = useState<Q[]>([]);
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [current, setCurrent] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<Result | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('/api/academy/exam/start', { method: 'POST' });
        if (res.status === 401) { router.replace('/academy'); return; }
        if (res.status === 403) { router.replace('/academy/welcome'); return; }
        const d = await res.json();
        if (d.submitted) {
          setResult({ passed: d.passed, score: d.score, correct: d.correct ?? 0, total: d.total ?? 0 });
        } else {
          setQuestions(d.questions || []);
          setAnswers(d.answers || {});
        }
      } catch {
        router.replace('/academy');
        return;
      } finally {
        setLoading(false);
      }
    })();
  }, [router]);

  const choose = useCallback((qid: string, idx: number) => {
    setAnswers((a) => ({ ...a, [qid]: idx }));
    fetch('/api/academy/exam/answer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ questionId: qid, choiceIndex: idx }),
    }).catch(() => {});
  }, []);

  const submit = async () => {
    setSubmitting(true);
    try {
      const res = await fetch('/api/academy/exam/submit', { method: 'POST' });
      const d = await res.json();
      setResult({ passed: d.passed, score: d.score, correct: d.correct, total: d.total });
    } catch {
      /* ignore */
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center gap-2 text-slate-500">
        <Loader2 className="h-5 w-5 animate-spin" /> جارٍ تحميل الاختبار…
      </div>
    );
  }

  // ── Result screen ──
  if (result) {
    const pct = Math.round(result.score * 100);
    return (
      <div className="max-w-md mx-auto px-4 py-16 text-center">
        {result.passed ? (
          <CheckCircle2 className="w-16 h-16 mx-auto text-emerald-500 mb-4" />
        ) : (
          <XCircle className="w-16 h-16 mx-auto text-red-500 mb-4" />
        )}
        <h1 className="text-2xl font-bold mb-1">{result.passed ? 'مبروك — نجحت! 🎉' : 'للأسف مانجحتش'}</h1>
        <p className="text-4xl font-extrabold my-3 text-emerald-600 dark:text-emerald-400">{pct}%</p>
        <p className="text-slate-500 mb-6">جاوبت صح على {result.correct} من {result.total}.</p>
        {result.passed ? (
          <Button className="w-full bg-emerald-600 hover:bg-emerald-700 text-white" onClick={() => router.replace('/academy/welcome')}>
            روح للمرحلة الجاية
          </Button>
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-slate-500">مينفعش تعيد إلا بموافقة المدير — كلّمه.</p>
            <Button variant="outline" className="w-full" onClick={() => router.replace('/academy/welcome')}>
              رجوع
            </Button>
          </div>
        )}
      </div>
    );
  }

  // ── Exam screen ──
  const q = questions[current];
  const answeredCount = Object.keys(answers).length;
  const isLast = current === questions.length - 1;
  const chosen = q ? answers[q.id] : undefined;

  if (!q) {
    return <div className="min-h-screen flex items-center justify-center text-slate-500">مفيش أسئلة متاحة.</div>;
  }

  return (
    <div className="max-w-2xl mx-auto px-4 py-8">
      {/* Header + progress */}
      <div className="flex items-center gap-2 mb-2 text-emerald-600 dark:text-emerald-400">
        <BookOpen className="w-5 h-5" />
        <span className="font-semibold text-sm">المرحلة 1 — الاختبار النظري</span>
      </div>
      <div className="flex items-center justify-between text-xs text-slate-500 mb-2">
        <span>سؤال {current + 1} من {questions.length}</span>
        <span>مُجاوَب: {answeredCount}/{questions.length}</span>
      </div>
      <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 mb-6 overflow-hidden">
        <div
          className="h-full bg-emerald-500 transition-all"
          style={{ width: `${((current + 1) / questions.length) * 100}%` }}
        />
      </div>

      {/* Question */}
      <div className="rounded-2xl border border-slate-100 dark:border-slate-800 bg-white/70 dark:bg-slate-900/50 p-6 mb-6">
        <span className="inline-block text-[11px] text-slate-400 mb-2">مستوى {q.difficulty}</span>
        <p className="text-lg font-semibold mb-5 leading-relaxed">{q.text}</p>
        <div className="space-y-2.5">
          {q.options.map((opt, idx) => {
            const selected = chosen === idx;
            return (
              <button
                key={idx}
                type="button"
                onClick={() => choose(q.id, idx)}
                className={`w-full text-right rounded-xl border px-4 py-3 text-sm transition-all ${
                  selected
                    ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/30 ring-1 ring-emerald-400'
                    : 'border-slate-200 dark:border-slate-700 hover:border-emerald-300 hover:bg-emerald-50/40 dark:hover:bg-slate-800/50'
                }`}
              >
                {opt}
              </button>
            );
          })}
        </div>
      </div>

      {/* Navigation */}
      <div className="flex items-center justify-between gap-3">
        <Button
          variant="outline"
          onClick={() => setCurrent((c) => Math.max(0, c - 1))}
          disabled={current === 0}
        >
          <ChevronRight className="w-4 h-4 ml-1" /> السابق
        </Button>

        {isLast ? (
          <Button
            className="bg-emerald-600 hover:bg-emerald-700 text-white"
            onClick={submit}
            disabled={submitting}
          >
            {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : `إنهاء الاختبار${answeredCount < questions.length ? ` (${questions.length - answeredCount} فاضية)` : ''}`}
          </Button>
        ) : (
          <Button
            className="bg-emerald-600 hover:bg-emerald-700 text-white"
            onClick={() => setCurrent((c) => Math.min(questions.length - 1, c + 1))}
          >
            التالي <ChevronLeft className="w-4 h-4 mr-1" />
          </Button>
        )}
      </div>
    </div>
  );
}
