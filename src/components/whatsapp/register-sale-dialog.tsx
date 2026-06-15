'use client';
import { apiFetch } from '@/lib/api-client';

import { useState, useEffect } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { ShoppingCart, Loader2 } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { collection, addDoc, Timestamp, doc, updateDoc } from 'firebase/firestore';
import { useFirestore } from '@/firebase';
import { DELIVERY_POLICY_MESSAGE } from '@/lib/policy-templates';

const PACKAGES = [
  // ids kept stable (stored in `sales.packageId` — historical records depend on them).
  { id: 'basic', name: 'الأساسية — Standard CV (لغة واحدة)', price: 200 },
  { id: 'advanced', name: 'المتقدمة — ATS + Cover Letter (لغة واحدة)', price: 250 },
  { id: 'vip', name: 'VIP — ATS + Cover Letter (لغتين)', price: 450 },
] as const;

const PROMO_CODES: Record<string, number> = {
  'AI56': 20,
};

interface RegisterSaleDialogProps {
  clientName: string;
  clientPhone: string;
  conversationId: string;
  userId: string;
  userName: string;
  policySentAt?: { seconds: number } | null;
  /** Optional controlled open — lets the parent auto-open it (e.g. when the lead
   *  stage is set to "تم البيع"). Falls back to internal state + the 🛒 trigger. */
  open?: boolean;
  onOpenChange?: (v: boolean) => void;
}

export function RegisterSaleDialog({ clientName, clientPhone, conversationId, userId, userName, policySentAt, open: controlledOpen, onOpenChange }: RegisterSaleDialogProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = (v: boolean) => { if (onOpenChange) onOpenChange(v); else setInternalOpen(v); };
  const [loading, setLoading] = useState(false);
  const [packageId, setPackageId] = useState<string>('');
  const [promoCode, setPromoCode] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<string>('');
  const [paymentStatus, setPaymentStatus] = useState<string>('pending');
  const [notes, setNotes] = useState('');
  const [sendPolicy, setSendPolicy] = useState(true);
  const [policySettingLoaded, setPolicySettingLoaded] = useState(false);
  const policyAlreadySent = !!policySentAt;

  // Load autoPolicySendEnabled setting from API
  useEffect(() => {
    if (open && !policySettingLoaded) {
      apiFetch('/api/whatsapp/settings')
        .then(r => r.json())
        .then(data => {
          if (data.autoPolicySendEnabled === false) {
            setSendPolicy(false);
          }
          setPolicySettingLoaded(true);
        })
        .catch(() => setPolicySettingLoaded(true));
    }
  }, [open, policySettingLoaded]);
  const { toast } = useToast();
  const firestore = useFirestore();

  const selectedPkg = PACKAGES.find(p => p.id === packageId);
  const discount = PROMO_CODES[promoCode.toUpperCase()] || 0;
  const originalPrice = selectedPkg?.price || 0;
  const finalAmount = Math.max(0, originalPrice - discount);

  const handleSubmit = async () => {
    if (!packageId) {
      toast({ variant: 'destructive', title: 'خطأ', description: 'اختر الباقة' });
      return;
    }
    setLoading(true);
    try {
      const now = Timestamp.now();
      const saleRef = await addDoc(collection(firestore, 'sales'), {
        clientName,
        clientPhone,
        conversationId,
        packageId,
        packageName: selectedPkg?.name || packageId,
        originalPrice,
        promoCode: promoCode.toUpperCase() || null,
        discount: discount || 0,
        finalAmount,
        currency: 'EGP',
        paymentStatus,
        paymentMethod: paymentMethod || null,
        notes: notes || null,
        createdBy: userId,
        createdByName: userName,
        createdAt: now,
        updatedAt: now,
      });
      // Send delivery policy message if checkbox is checked and not already sent
      if (sendPolicy && !policyAlreadySent) {
        try {
          const phoneDigits = clientPhone.replace(/\D/g, '');
          await apiFetch('/api/whatsapp/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              to: phoneDigits,
              type: 'text',
              content: { text: DELIVERY_POLICY_MESSAGE },
              sentBy: userId,
            }),
          });
          // Mark policySentAt on the conversation to prevent duplicates
          await updateDoc(doc(firestore, 'whatsapp_conversations', conversationId), {
            policySentAt: Timestamp.now(),
          });
        } catch (policyErr) {
          console.error('Error sending delivery policy:', policyErr);
          toast({ variant: 'destructive', title: 'تنبيه', description: 'تم تسجيل البيع لكن فشل إرسال سياسة التسليم' });
        }
      }
      // Send Facebook CAPI Purchase event. Pass conversationId so the server
      // enriches it (client data + ad ctwa_clid) and uses a deterministic
      // event_id (sale_<docId>) → dedupes with the later "completed" tag event.
      try {
        const phoneDigits = clientPhone.replace(/\D/g, '');
        await fetch('/api/facebook-conversions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'purchase',
            phone: phoneDigits,
            conversationId,
            value: finalAmount,
            currency: 'EGP',
            eventId: `sale_${saleRef.id}`,
            contentName: selectedPkg?.name || packageId,
            contentIds: [packageId],
          }),
        });
      } catch (capiErr) {
        console.error('CAPI purchase event error:', capiErr);
      }
      toast({ title: 'تم تسجيل البيع', description: `${selectedPkg?.name} - ${finalAmount} ج.م${sendPolicy ? ' + تم إرسال سياسة التسليم' : ''}` });
      setOpen(false);
      resetForm();
    } catch (err) {
      console.error('Error registering sale:', err);
      toast({ variant: 'destructive', title: 'خطأ', description: 'فشل تسجيل البيع' });
    } finally {
      setLoading(false);
    }
  };

  const resetForm = () => {
    setPackageId('');
    setPromoCode('');
    setPaymentMethod('');
    setPaymentStatus('pending');
    setNotes('');
    setSendPolicy(true);
  };

  return (
    <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) resetForm(); }}>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 text-orange-600 dark:text-orange-400"
          title="تسجيل بيع"
        >
          <ShoppingCart className="h-3.5 w-3.5" />
        </Button>
      </DialogTrigger>
      <DialogContent className="w-[95vw] sm:max-w-md max-h-[85dvh] overflow-y-auto" dir="rtl">
        <DialogHeader>
          <DialogTitle>تسجيل بيع جديد</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 mt-2">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">العميل</Label>
              <Input value={clientName} disabled className="h-8 text-sm" />
            </div>
            <div>
              <Label className="text-xs">الهاتف</Label>
              <Input value={clientPhone} disabled dir="ltr" className="h-8 text-sm" />
            </div>
          </div>

          <div>
            <Label className="text-xs">الباقة *</Label>
            <Select value={packageId} onValueChange={setPackageId}>
              <SelectTrigger className="h-8 text-sm">
                <SelectValue placeholder="اختر الباقة" />
              </SelectTrigger>
              <SelectContent>
                {PACKAGES.map(pkg => (
                  <SelectItem key={pkg.id} value={pkg.id}>
                    {pkg.name} — {pkg.price} ج.م
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">كود الخصم</Label>
              <Input
                value={promoCode}
                onChange={e => setPromoCode(e.target.value)}
                placeholder="مثل AI56"
                dir="ltr"
                className="h-8 text-sm"
              />
              {discount > 0 && (
                <p className="text-xs text-green-600 mt-0.5">خصم {discount} ج.م</p>
              )}
            </div>
            <div>
              <Label className="text-xs">طريقة الدفع</Label>
              <Select value={paymentMethod} onValueChange={setPaymentMethod}>
                <SelectTrigger className="h-8 text-sm">
                  <SelectValue placeholder="اختر" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="vodafone_cash">فودافون كاش</SelectItem>
                  <SelectItem value="e_wallet">محفظة إلكترونية</SelectItem>
                  <SelectItem value="kashier">كاشير</SelectItem>
                  <SelectItem value="other">أخرى</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div>
            <Label className="text-xs">حالة الدفع</Label>
            <Select value={paymentStatus} onValueChange={setPaymentStatus}>
              <SelectTrigger className="h-8 text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="pending">معلق</SelectItem>
                <SelectItem value="paid">تم الدفع</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div>
            <Label className="text-xs">ملاحظات</Label>
            <Textarea
              value={notes}
              onChange={e => setNotes(e.target.value)}
              rows={2}
              className="text-sm resize-none"
            />
          </div>

          {selectedPkg && (
            <div className="bg-orange-50 dark:bg-orange-950/30 rounded-lg p-3 text-sm">
              <div className="flex justify-between">
                <span>السعر الأصلي:</span>
                <span>{originalPrice} ج.م</span>
              </div>
              {discount > 0 && (
                <div className="flex justify-between text-green-600">
                  <span>الخصم:</span>
                  <span>-{discount} ج.م</span>
                </div>
              )}
              <div className="flex justify-between font-bold border-t mt-1 pt-1">
                <span>الإجمالي:</span>
                <span>{finalAmount} ج.م</span>
              </div>
            </div>
          )}

          <div className="flex items-center gap-2">
            <Checkbox
              id="sendPolicy"
              checked={sendPolicy && !policyAlreadySent}
              onCheckedChange={(checked) => setSendPolicy(checked === true)}
              disabled={policyAlreadySent}
            />
            <Label htmlFor="sendPolicy" className="text-xs cursor-pointer">
              {policyAlreadySent ? '✅ تم إرسال سياسة التسليم مسبقاً' : '📋 إرسال سياسة التسليم للعميل بعد البيع'}
            </Label>
          </div>

          <Button
            onClick={handleSubmit}
            disabled={loading || !packageId}
            className="w-full bg-orange-600 hover:bg-orange-700"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin ml-2" /> : <ShoppingCart className="h-4 w-4 ml-2" />}
            تسجيل البيع
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
