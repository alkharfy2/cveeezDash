'use client';

import { useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { ShoppingCart, Loader2 } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { collection, addDoc, Timestamp } from 'firebase/firestore';
import { useFirestore } from '@/firebase';

const PACKAGES = [
  { id: 'basic', name: 'الباقة الأساسية', price: 150 },
  { id: 'advanced', name: 'الباقة المتقدمة', price: 250 },
  { id: 'vip', name: 'باقة VIP', price: 400 },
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
}

export function RegisterSaleDialog({ clientName, clientPhone, conversationId, userId, userName }: RegisterSaleDialogProps) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [packageId, setPackageId] = useState<string>('');
  const [promoCode, setPromoCode] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<string>('');
  const [paymentStatus, setPaymentStatus] = useState<string>('pending');
  const [notes, setNotes] = useState('');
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
      await addDoc(collection(firestore, 'sales'), {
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
      toast({ title: 'تم تسجيل البيع', description: `${selectedPkg?.name} - ${finalAmount} ج.م` });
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
      <DialogContent className="sm:max-w-md" dir="rtl">
        <DialogHeader>
          <DialogTitle>تسجيل بيع جديد</DialogTitle>
        </DialogHeader>
        <div className="space-y-4 mt-2">
          <div className="grid grid-cols-2 gap-3">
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

          <div className="grid grid-cols-2 gap-3">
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
