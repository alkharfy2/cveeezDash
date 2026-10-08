'use client';

// نافذة الموظف لطلب إجازة أو التظلّم على يوم.
//
// موجودة جنب زرار الحضور عن قصد: ده المكان الوحيد اللي الموظف بيفتحه كل يوم، فلو
// حطّينا الطلبات في صفحة تانية محدش هيلاقيها والنتيجة إنه هيكلّم الإدارة زي الأول —
// وده بالظبط اللي النظام مفروض يوفّره.
import { useState } from 'react';
import { CalendarPlus, Loader2, Scale } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { apiFetch } from '@/lib/api-client';
import { businessYmd } from '@/lib/tz';

const ERROR_AR: Record<string, string> = {
  'bad-dates': 'التواريخ مش مظبوطة — تأكد إن تاريخ النهاية بعد البداية.',
  'range-too-long': 'المدة طويلة أوي. قسّمها لطلبات أقصر.',
  'reason-required': 'اكتب السبب من فضلك.',
  'appeal-future-day': 'مينفعش تتظلّم على يوم لسه ماجاش.',
};

export function LeaveRequestDialog({ kind, open: controlledOpen, onOpenChange }: { kind: 'leave' | 'appeal'; open?: boolean; onOpenChange?: (open: boolean) => void }) {
  const { toast } = useToast();
  const [localOpen, setLocalOpen] = useState(false);
  const open = controlledOpen ?? localOpen;
  const setOpen = onOpenChange ?? setLocalOpen;
  const [from, setFrom] = useState(businessYmd());
  const [to, setTo] = useState(businessYmd());
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const isAppeal = kind === 'appeal';

  const submit = async () => {
    setBusy(true);
    try {
      const res = await apiFetch('/api/attendance/leave', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, fromYmd: from, toYmd: isAppeal ? from : to, reason }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; updated?: boolean };
      if (!res.ok) {
        toast({ variant: 'destructive', title: 'الطلب ماتبعتش', description: ERROR_AR[data.error || ''] || data.error || 'حاول تاني' });
        return;
      }
      toast({
        title: 'اتبعت ✅',
        description: data.updated ? 'حدّثنا طلبك المستني بدل ما نبعت واحد جديد.' : 'الإدارة هتراجعه ويوصلك إشعار بالقرار.',
      });
      setOpen(false);
      setReason('');
    } catch (e) {
      toast({ variant: 'destructive', title: 'حصل خطأ', description: String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" className="gap-1.5 text-xs">
          {isAppeal ? <Scale className="h-3.5 w-3.5" /> : <CalendarPlus className="h-3.5 w-3.5" />}
          {isAppeal ? 'تظلّم على يوم' : 'اطلب إجازة'}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{isAppeal ? 'تظلّم على يوم' : 'طلب إجازة'}</DialogTitle>
          <DialogDescription>
            {isAppeal
              ? 'لو فيه يوم اتخصم منك وإنت شايف إن ليك عذر، اطلب مراجعته. لو الإدارة وافقت الخصم بيتشال من مرتبك.'
              : 'الإجازة المعتمدة مبتتحسبش غياب ومفيهاش خصم.'}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="lrFrom" className="text-sm">{isAppeal ? 'اليوم' : 'من يوم'}</Label>
              <Input id="lrFrom" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </div>
            {!isAppeal && (
              <div>
                <Label htmlFor="lrTo" className="text-sm">لـ يوم</Label>
                <Input id="lrTo" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
              </div>
            )}
          </div>
          <div>
            <Label htmlFor="lrReason" className="text-sm">السبب</Label>
            <Textarea
              id="lrReason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={isAppeal ? 'كنت في المواصلات وقفلت عليّا…' : 'ظرف عائلي…'}
              rows={3}
            />
          </div>
        </div>

        <DialogFooter>
          <Button onClick={() => void submit()} disabled={busy || !reason.trim()} className="gap-2">
            {busy && <Loader2 className="h-4 w-4 animate-spin" />} إرسال الطلب
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
