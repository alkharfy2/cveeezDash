'use client';

/**
 * "This client paid — send them their CV" banner.
 *
 * The funnel tells a client, in writing, that their full CV is coming "within
 * minutes" once their receipt is reviewed. Before this existed there was no
 * signal in the dashboard that anyone was waiting, and no way to deliver:
 * `awaitingPaymentReview` was written to Firestore and read by nothing.
 *
 * Shown only while that flag is set, so it disappears the moment the file is
 * actually delivered — and stays if the delivery failed, because a client who
 * paid and received nothing must not vanish from the queue.
 */

import { useState } from 'react';
import { Loader2, BadgeCheck, AlertCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';
import { apiFetch } from '@/lib/api-client';

interface Props {
  conversationId: string;
  /** The funnel's quoted price, so the moderator isn't typing it from memory. */
  expectedPriceEgp?: number;
}

// Default mirrors the pipeline's own last-resort fallback (the ATS list price —
// the fixed-150 tier was retired in merge phase 3). Real conversations carry
// their negotiated price in previewPriceEgp, which the caller passes in.
export function FunnelUnlockBanner({ conversationId, expectedPriceEgp = 250 }: Props) {
  const { toast } = useToast();
  const [paymentRef, setPaymentRef] = useState('');
  const [amount, setAmount] = useState(String(expectedPriceEgp));
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!paymentRef.trim()) {
      toast({ title: 'محتاج رقم عملية الدفع', description: 'الرقم ده بيمنع إن نفس التحويل يفك أكتر من سيرة.', variant: 'destructive' });
      return;
    }
    setBusy(true);
    try {
      const res = await apiFetch('/api/funnel/unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId, paymentRef: paymentRef.trim(), amountEgp: Number(amount) }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast({ title: data.error || 'فشل فك القفل', description: data.details || data.hint, variant: 'destructive' });
        return;
      }
      // Delivered and unlocked are DIFFERENT outcomes, and the moderator has to
      // act differently on each: an unlocked-but-not-sent CV is still the
      // client's, and needs a manual re-send rather than a second payment.
      if (data.delivered && data.sendError) {
        // Delivered, but not everything. The client was promised "PDF + Word",
        // and this banner is about to unmount — so say what is still owed
        // rather than showing a clean tick and losing it.
        toast({
          title: 'الـ PDF اتبعت ✅ بس نسخة Word لأ',
          description: `${data.sendError} — ابعتلهم نسخة Word يدوي، دي جزء من اللي دفعوا عشانه.`,
          variant: 'destructive',
        });
      } else if (data.delivered && data.balanceDueEgp > 0) {
        // A short payment. The teaser asks for the full amount, so this is a
        // discount or a mis-typed figure — either way somebody has to see it,
        // because the CV has already gone out.
        toast({
          title: `اتبعتت ✅ — بس فاضل ${data.balanceDueEgp} جنيه`,
          description: 'المبلغ أقل من السعر المعروض. المحادثة اتعلّمت «دفع جزئي» — راجعها.',
          variant: 'destructive',
        });
      } else if (data.delivered) {
        toast({ title: 'اتبعتت للعميل ✅', description: 'السيرة الكاملة وصلت على واتساب (PDF + Word).' });
      } else {
        toast({
          title: 'اتفك القفل بس الملف ماتبعتش',
          description: `${data.sendError || data.renderError || 'جرّب تاني'} — العميل مالك السيرة فعلاً، حاول تبعتها تاني.`,
          variant: 'destructive',
        });
      }
    } catch (err) {
      toast({ title: 'خطأ', description: err instanceof Error ? err.message : String(err), variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="px-3 py-2 bg-emerald-50 dark:bg-emerald-900/20 border-b border-emerald-200 dark:border-emerald-800">
      <div className="flex items-center gap-2 mb-2">
        <AlertCircle className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
        <span className="text-xs font-medium text-emerald-800 dark:text-emerald-200">
          العميل ده باعت إيصال دفع ومستني سيرته الكاملة — راجع الإيصال واضغط تسليم.
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={paymentRef}
          onChange={(e) => setPaymentRef(e.target.value)}
          placeholder="رقم عملية التحويل"
          className="h-8 text-xs flex-1 min-w-[140px]"
          disabled={busy}
        />
        <Input
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          type="number"
          className="h-8 text-xs w-20"
          disabled={busy}
        />
        <Button size="sm" className="h-8 gap-1.5" onClick={submit} disabled={busy}>
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <BadgeCheck className="h-3.5 w-3.5" />}
          تسليم السيرة
        </Button>
      </div>
    </div>
  );
}
