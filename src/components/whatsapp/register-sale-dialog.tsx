'use client';
import { useBrandRegistry } from '@/lib/brands/use-brand-registry';
import { resolveRegistryBrand } from '@/lib/brands/registry';
import { conversationBrand } from '@/lib/whatsapp/brand-access';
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
import { Timestamp, doc, updateDoc } from 'firebase/firestore';
import { useFirestore } from '@/firebase';
import { DELIVERY_POLICY_MESSAGE } from '@/lib/policy-templates';
import { SALE_PACKAGES } from '@/lib/pricing-config';
import { isBsuid } from '@/lib/whatsapp/identity';

// The promo-code field was removed 2026-08-01. It carried a single hardcoded entry,
// `AI56: 20`, which belonged to a DIFFERENT product (PromptMaster, the AI book on the
// dormant sales line) where that code means "90% off", not a flat 20 EGP. On a Cveeez
// CV sale it could only ever silently shave 20 EGP off recorded revenue for a promotion
// that does not exist here. Zero sales in the entire `sales` collection have ever used
// it. A discounted price is still recordable via «مبلغ مخصص».
interface RegisterSaleDialogProps {
  clientName: string;
  clientPhone: string;
  conversationId: string;
  userId: string;
  userName: string;
  policySentAt?: { seconds: number } | null;
  /** Conversation channel — gateway (WAHA) sales still create the sale row + fire the
   *  Purchase, but skip the delivery-policy auto-send (it targets the official Meta
   *  number + writes whatsapp_conversations, neither valid for a gateway thread). */
  channel?: string;
  /** Gateway brand of the conversation — persisted on the sale so multi-brand
   *  gateway revenue is attributable per brand (absent/ignored for official). */
  brandId?: string;
  /** Optional controlled open — lets the parent auto-open it (e.g. when the lead
   *  stage is set to "تم البيع"). Falls back to internal state + the 🛒 trigger. */
  open?: boolean;
  onOpenChange?: (v: boolean) => void;
  /** Drop the built-in 🛒 trigger. Only valid alongside a controlled `open` — the desktop
   *  chat header renders its own labelled «تسجيل بيع» button, and without this the cart
   *  icon rendered right next to it as a second, identical entry point. */
  hideTrigger?: boolean;
}

export function RegisterSaleDialog({ clientName, clientPhone, conversationId, userId, userName, policySentAt, channel, brandId, open: controlledOpen, onOpenChange, hideTrigger }: RegisterSaleDialogProps) {
  const registry = useBrandRegistry();
  const saleBrand = resolveRegistryBrand(conversationBrand(channel, brandId, registry), registry);
  const isGateway = channel === 'gateway';
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = (v: boolean) => { if (onOpenChange) onOpenChange(v); else setInternalOpen(v); };
  const [loading, setLoading] = useState(false);
  const [packageId, setPackageId] = useState<string>('');
  // Gateway is multi-brand — the Cveeez SALE_PACKAGES don't fit every brand's price,
  // so a «مبلغ مخصص» option lets the moderator enter any amount + service name.
  const [customAmount, setCustomAmount] = useState('');
  const [customName, setCustomName] = useState('');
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

  const isCustom = packageId === 'custom';
  const selectedPkg = SALE_PACKAGES.find(p => p.id === packageId);
  const originalPrice = isCustom ? (Number(customAmount) || 0) : (selectedPkg?.price || 0);
  const finalAmount = originalPrice;
  const effectivePackageName = isCustom ? (customName.trim() || 'مبلغ مخصص') : (selectedPkg?.name || packageId);
  const hasSummary = !!selectedPkg || (isCustom && originalPrice > 0);

  const handleSubmit = async () => {
    if (!packageId) {
      toast({ variant: 'destructive', title: 'خطأ', description: 'اختر الباقة' });
      return;
    }
    if (isCustom && !(Number(customAmount) > 0)) {
      toast({ variant: 'destructive', title: 'خطأ', description: 'أدخل مبلغ صحيح' });
      return;
    }
    setLoading(true);
    try {
      // Create the sale + fire the CAPI Purchase server-side (Admin SDK). The
      // client can't write `sales` directly (Firestore rules) — that was the
      // "فشل تسجيل البيع" cause.
      const res = await apiFetch('/api/whatsapp/register-sale', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientName,
          // A BSUID is an address, never a phone: the sale/task records keep the
          // phone field empty for a username-only customer (same rule as lid threads).
          clientPhone: isBsuid(clientPhone) ? null : clientPhone,
          conversationId,
          channel: channel || null,
          brandId: brandId || null,
          packageId,
          packageName: effectivePackageName,
          originalPrice,
          // Kept in the payload so the `sales` document shape and every downstream
          // reader (revenue, reports, payroll, CAPI Purchase value) stay unchanged.
          promoCode: null,
          discount: 0,
          finalAmount,
          currency: 'EGP',
          paymentStatus,
          paymentMethod: paymentMethod || null,
          notes: notes || null,
          createdBy: userId,
          createdByName: userName,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || 'فشل تسجيل البيع');

      // Send delivery policy message if checkbox is checked and not already sent.
      // Gateway threads are excluded: the send would go out via the official Meta
      // number and the policySentAt write targets whatsapp_conversations (wrong doc).
      let policyActuallySent = false;
      if (sendPolicy && !policyAlreadySent && !isGateway) {
        try {
          // phone digits, or the BSUID the dialog was opened with for a username-only customer
          const phoneDigits = isBsuid(clientPhone) ? clientPhone : clientPhone.replace(/\D/g, '');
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
          policyActuallySent = true;
        } catch (policyErr) {
          console.error('Error sending delivery policy:', policyErr);
          toast({ variant: 'destructive', title: 'تنبيه', description: 'تم تسجيل البيع لكن فشل إرسال سياسة التسليم' });
        }
      }
      // Only claim the policy was sent if the send actually succeeded.
      toast({ title: 'تم تسجيل البيع', description: `${effectivePackageName} - ${finalAmount} ج.م${policyActuallySent ? ' + تم إرسال سياسة التسليم' : ''}` });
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
    setCustomAmount('');
    setCustomName('');
    setPaymentMethod('');
    setPaymentStatus('pending');
    setNotes('');
    setSendPolicy(true);
  };

  if (saleBrand.status === 'stopped' || saleBrand.features.registerSale === false) return null;
  return (
    <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) resetForm(); }}>
      {!hideTrigger && (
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
      )}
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
              <Input value={isBsuid(clientPhone) ? "بدون رقم (اسم مستخدم واتساب)" : clientPhone} disabled dir={isBsuid(clientPhone) ? "rtl" : "ltr"} className="h-8 text-sm" />
            </div>
          </div>

          <div>
            <Label className="text-xs">الباقة *</Label>
            <Select value={packageId} onValueChange={setPackageId}>
              <SelectTrigger className="h-8 text-sm">
                <SelectValue placeholder="اختر الباقة" />
              </SelectTrigger>
              <SelectContent>
                {SALE_PACKAGES.map(pkg => (
                  <SelectItem key={pkg.id} value={pkg.id}>
                    {pkg.name} — {pkg.price} ج.م
                  </SelectItem>
                ))}
                {/* Gateway is multi-brand — allow a free amount for brands whose prices
                    differ from the Cveeez packages. */}
                {isGateway && <SelectItem value="custom">✏️ مبلغ مخصص</SelectItem>}
              </SelectContent>
            </Select>
          </div>

          {isCustom && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <Label className="text-xs">المبلغ (ج.م) *</Label>
                <Input
                  type="number"
                  inputMode="numeric"
                  value={customAmount}
                  onChange={e => setCustomAmount(e.target.value)}
                  placeholder="مثال 300"
                  dir="ltr"
                  className="h-8 text-sm"
                />
              </div>
              <div>
                <Label className="text-xs">اسم الخدمة (اختياري)</Label>
                <Input
                  value={customName}
                  onChange={e => setCustomName(e.target.value)}
                  placeholder="مثال: تصميم سيرة"
                  className="h-8 text-sm"
                />
              </div>
            </div>
          )}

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

          {hasSummary && (
            <div className="bg-orange-50 dark:bg-orange-950/30 rounded-lg p-3 text-sm">
              {/* Single line: with the promo field gone, originalPrice === finalAmount,
                  so the old "السعر الأصلي / الخصم / الإجمالي" breakdown printed the same
                  number twice with an empty middle row. */}
              <div className="flex justify-between font-bold">
                <span>الإجمالي:</span>
                <span>{finalAmount} ج.م</span>
              </div>
            </div>
          )}

          {!isGateway && (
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
          )}

          <Button
            onClick={handleSubmit}
            disabled={loading || !packageId || (isCustom && !(Number(customAmount) > 0))}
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
