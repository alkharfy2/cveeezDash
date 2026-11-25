import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'سند · ربط Gmail', robots: { index: false, follow: false }, referrer: 'no-referrer' };

const MESSAGES: Record<string, { title: string; body: string }> = {
  connected: { title: 'تم الربط ✅', body: 'ارجع لواتساب سند، هتلاقي رسالة تأكيد فيها الإيميل اللي اتربط.' },
  denied: { title: 'ملحقناش نربط', body: 'اخترت «إلغاء» في صفحة Google. لو غيّرت رأيك افتح نفس اللينك تاني من واتساب.' },
  scope: { title: 'محتاجين صلاحية الإرسال', body: 'في صفحة Google لازم تسيب علامة ✓ على «إرسال الإيميل». افتح نفس اللينك تاني وعلّم على كل الصلاحيات.' },
  expired: { title: 'اللينك ده خلص', body: 'ابعت «اربط الإيميل» على واتساب سند وهيوصلك لينك جديد.' },
  invalid: { title: 'افتح اللينك من نفس المتصفح', body: 'ابدأ من لينك واتساب تاني، وكمّل الخطوات في نفس المتصفح من غير ما تقفله.' },
  busy: { title: 'في محاولة ربط شغالة', body: 'استنى دقيقتين وافتح نفس لينك واتساب تاني لو الرسالة ما وصلتكش.' },
  unavailable: { title: 'حصلت مشكلة مؤقتة', body: 'جرّب تاني بعد شوية من نفس لينك واتساب.' },
  error: { title: 'حصلت مشكلة', body: 'جرّب تاني من لينك واتساب. لو اتكررت ابعتلنا على واتساب.' },
};

export default async function ConnectDonePage({ searchParams }: { searchParams: Promise<{ r?: string }> }) {
  const { r } = await searchParams;
  const m = MESSAGES[r ?? ''] ?? MESSAGES.error;
  return (
    <main dir="rtl" className="mx-auto w-full max-w-[560px] space-y-4 px-4 py-12 text-right leading-relaxed">
      <p className="text-sm font-medium text-muted-foreground">Sanad by CVeeez</p>
      <h1 className="text-2xl font-bold">{m.title}</h1>
      <p>{m.body}</p>
    </main>
  );
}
