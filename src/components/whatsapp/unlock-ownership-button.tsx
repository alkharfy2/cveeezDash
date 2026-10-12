'use client';

// زرار «فك الحصرية» — المخرج التشغيلي الوحيد للحصرية المطلقة.
//
// العميل اللي اشترى محادثته مقفولة على المودريتور اللي باعله وحده، ومفيش حد
// تاني بيشوفها. ده قرار المالك بعد ما اتعرض عليه الخطر صراحة: لو صاحب المحادثة
// مرض أو ساب الشغل، عملاؤه بيستنوه. الزرار ده هو اللي بيحل الحالة دي.
//
// للإدارة بس — والفرض الحقيقي في الـAPI (`action: 'unlockOwnership'` بيرفض 403
// لغير المدير). إخفاء الزرار هنا راحة واجهة مش حماية.
import { useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import { Button } from '@/components/ui/button';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { useToast } from '@/hooks/use-toast';
import { LockOpen, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';

interface Props {
  conversationId: string;
  ownerName?: string;
  onUnlocked?: () => void;
  /** الخط الرسمي — برومبت ماستر محادثاتها في مجموعة تانية بنفس الـid أحيانًا. */
  channel?: string;
  /** Shown beside the icon (side panel); omitted → icon-only header button. */
  label?: string;
  className?: string;
}

export function UnlockOwnershipButton({ conversationId, ownerName, onUnlocked, channel, label, className }: Props) {
  const { toast } = useToast();
  const [loading, setLoading] = useState(false);

  const unlock = async () => {
    setLoading(true);
    try {
      const res = await apiFetch('/api/whatsapp/conversations', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId, action: 'unlockOwnership', channel }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'فشل فك الحصرية');
      toast({
        title: 'اتفكّت الحصرية',
        description: 'المحادثة بقت متاحة لكل اللي على الشيفت.',
      });
      onUnlocked?.();
    } catch (e) {
      toast({
        variant: 'destructive',
        title: 'خطأ',
        description: e instanceof Error ? e.message : 'فشل فك الحصرية',
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          variant="ghost"
          size={label ? 'sm' : 'icon'}
          className={cn(
            'text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-900/20 hover:bg-amber-100 dark:hover:bg-amber-900/40',
            label ? 'h-8 min-h-0 gap-1.5 px-2.5 text-xs' : 'h-7 w-7',
            className,
          )}
          title="فك حصرية المحادثة"
          disabled={loading}
        >
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <LockOpen className="h-3.5 w-3.5" />}
          {label}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>فك حصرية المحادثة؟</AlertDialogTitle>
          <AlertDialogDescription>
            المحادثة دي مقفولة على {ownerName || 'المودريتور اللي باع'} لوحده، والعميل بيستناه.
            فك الحصرية هيخلّيها تظهر لكل اللي على الشيفت دلوقتي — استخدمه لما صاحبها
            يكون مش متاح (إجازة / مرض / ساب الشغل). البيع بيفضل محسوب ليه.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>إلغاء</AlertDialogCancel>
          <AlertDialogAction onClick={unlock}>فك الحصرية</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
