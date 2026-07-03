'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import {
  GraduationCap, LogOut, Loader2, MessageCircle, PenTool, UserCog, User,
  BookOpen, Bot, Trophy, ArrowLeft,
} from 'lucide-react';

interface Me { name: string; currentStage: number; status: string; }

const ROLES = [
  { icon: User, title: 'العميل', desc: 'باحث عن شغل بيدوّر على قيمة مش سعر — والثقة هي العامل الأول.' },
  { icon: MessageCircle, title: 'المودريتور (إنت)', desc: 'نقطة الثقة الفاصلة: تفهم، تشخّص، تعرض القيمة، تهندل الاعتراض، تقفل، وتسجّل.' },
  { icon: PenTool, title: 'المصمّم', desc: 'بينفّذ الـCV/البورتفوليو بعد ما تسجّل الأوردر صح.' },
  { icon: UserCog, title: 'المدير', desc: 'بيراقب الجودة والأرباح والأداء.' },
];

const STAGES = [
  { n: 1, icon: BookOpen, title: 'الاختبار النظري', desc: '٥٠ سؤال من ملفات التدريب الستة — متدرّجة من الأسهل للأصعب.' },
  { n: 2, icon: Bot, title: 'المحاكاة التدريبية', desc: 'محادثات مع عملاء (AI) + كوتشينج، وفيدباك كل ١٠ محادثات.' },
  { n: 3, icon: Trophy, title: 'الاختبار الحقيقي', desc: 'محادثات مختلطة تحت ضغط وقت — نجاح/رسوب + تصحيح لكل محادثة.' },
];

export default function AcademyWelcomePage() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('/api/academy/me');
        if (!res.ok) {
          router.replace('/academy');
          return;
        }
        setMe(await res.json());
      } catch {
        router.replace('/academy');
        return;
      } finally {
        setLoading(false);
      }
    })();
  }, [router]);

  const logout = async () => {
    await fetch('/api/academy/logout', { method: 'POST' }).catch(() => {});
    router.replace('/academy');
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center gap-2 text-slate-500">
        <Loader2 className="h-5 w-5 animate-spin" /> جارٍ التحميل…
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto px-4 py-8">
      {/* Header */}
      <div className="flex items-center justify-between mb-8">
        <div className="flex items-center gap-3">
          <div className="p-2.5 bg-emerald-500/10 rounded-xl">
            <GraduationCap className="w-7 h-7 text-emerald-600 dark:text-emerald-400" />
          </div>
          <div>
            <h1 className="text-xl font-bold">أهلاً بيك يا {me?.name}</h1>
            <p className="text-sm text-slate-500">أكاديمية المودريتور — CVeeez</p>
          </div>
        </div>
        <Button variant="ghost" size="sm" onClick={logout} className="text-slate-500">
          <LogOut className="w-4 h-4 ml-1" /> خروج
        </Button>
      </div>

      {/* Intro */}
      <div className="rounded-2xl bg-white/70 dark:bg-slate-900/50 border border-emerald-100 dark:border-slate-800 p-6 mb-8">
        <p className="leading-relaxed">
          إنت قريت الملفات — دلوقتي هنجهّزك ونختبرك <b>قبل أول عميل حقيقي</b>. إنت مش بتبيع ملف،
          إنت بتبيع أمل إن حد يوصل لحياة أحسن. المنصّة دي بتقيس معرفتك ومهارتك على ٣ مراحل.
        </p>
      </div>

      {/* Workflow / roles */}
      <h2 className="text-lg font-bold mb-3">إزاي بيمشي الشغل؟</h2>
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mb-4">
        <span>العميل</span><ArrowLeft className="w-3.5 h-3.5" />
        <span>المودريتور</span><ArrowLeft className="w-3.5 h-3.5" />
        <span>المصمّم</span><ArrowLeft className="w-3.5 h-3.5" />
        <span>المدير</span>
      </div>
      <div className="grid sm:grid-cols-2 gap-3 mb-8">
        {ROLES.map((r) => (
          <div key={r.title} className="flex gap-3 rounded-xl bg-white/60 dark:bg-slate-900/40 border border-slate-100 dark:border-slate-800 p-4">
            <r.icon className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold text-sm">{r.title}</p>
              <p className="text-sm text-slate-500">{r.desc}</p>
            </div>
          </div>
        ))}
      </div>

      {/* Stages */}
      <h2 className="text-lg font-bold mb-3">مراحل الأكاديمية</h2>
      <div className="space-y-3 mb-8">
        {STAGES.map((s) => (
          <div
            key={s.n}
            className={`flex gap-4 rounded-xl border p-4 ${
              me && me.currentStage === s.n
                ? 'border-emerald-400 bg-emerald-50/60 dark:bg-emerald-950/20'
                : 'border-slate-100 dark:border-slate-800 bg-white/50 dark:bg-slate-900/30'
            }`}
          >
            <div className="flex-none w-9 h-9 rounded-lg bg-emerald-600 text-white font-bold flex items-center justify-center">
              {s.n}
            </div>
            <div className="flex-1">
              <div className="flex items-center gap-2">
                <s.icon className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                <p className="font-semibold text-sm">{s.title}</p>
              </div>
              <p className="text-sm text-slate-500">{s.desc}</p>
            </div>
          </div>
        ))}
      </div>

      {/* Rules + start */}
      <div className="rounded-2xl bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/40 p-5 mb-6 text-sm">
        <p className="font-bold text-amber-800 dark:text-amber-300 mb-1">قواعد مهمة</p>
        <ul className="list-disc pr-5 space-y-1 text-slate-600 dark:text-slate-300">
          <li>الاختبار بيتسجّل — مينفعش تعيد إلا بموافقة المدير.</li>
          <li>اشتغل بتركيز؛ سرعتك وجودة ردّك جزء من التقييم.</li>
          <li>لو خرجت في النص، بتكمّل من مكانك.</li>
        </ul>
      </div>

      {me?.currentStage === 1 ? (
        <Button
          size="lg"
          className="w-full bg-emerald-600 hover:bg-emerald-700 text-white text-base py-6"
          onClick={() => router.push('/academy/stage-1')}
        >
          ابدأ المرحلة 1 — الاختبار النظري
        </Button>
      ) : me?.currentStage === 2 ? (
        <Button
          size="lg"
          className="w-full bg-emerald-600 hover:bg-emerald-700 text-white text-base py-6"
          onClick={() => router.push('/academy/stage-2')}
        >
          ابدأ المرحلة 2 — المحاكاة التدريبية
        </Button>
      ) : me?.currentStage === 3 && me?.status !== 'passed' && me?.status !== 'failed' ? (
        <Button
          size="lg"
          className="w-full bg-emerald-600 hover:bg-emerald-700 text-white text-base py-6"
          onClick={() => router.push('/academy/stage-3')}
        >
          ابدأ المرحلة 3 — الاختبار الحقيقي
        </Button>
      ) : me?.status === 'passed' ? (
        <div className="rounded-2xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 p-5 text-center">
          <p className="font-bold text-emerald-700 dark:text-emerald-400">خلّصت الأكاديمية 🎉</p>
          <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">في انتظار تفعيل حساب الداشبورد من المدير.</p>
        </div>
      ) : me?.status === 'failed' ? (
        <div className="rounded-2xl bg-red-50 dark:bg-red-950/20 border border-red-200 dark:border-red-900 p-5 text-center">
          <p className="font-bold text-red-700 dark:text-red-400">للأسف مجتزتش الاختبار</p>
          <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">كلّم المدير لإعادة المحاولة.</p>
        </div>
      ) : (
        <Button
          size="lg"
          className="w-full bg-emerald-600 hover:bg-emerald-700 text-white text-base py-6"
          disabled
        >
          المرحلة الجاية هتتفتح قريبًا
        </Button>
      )}
    </div>
  );
}
