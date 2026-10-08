'use client';
import { useState } from 'react';
import { RegisterSaleDialog } from '@/components/whatsapp/register-sale-dialog';
import { OrderFormDialog } from './order-form-dialog';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { conversationBrand } from '@/lib/whatsapp/brand-access';
import { getChannelById } from '@/lib/channel-config';
import { BRAND_FORMS, type OrderBrand } from '@/lib/orders/brand-forms';
import { useUser } from '@/firebase';
import { canAccessBrand } from '@/lib/whatsapp/brand-access';
type Props = React.ComponentProps<typeof RegisterSaleDialog>;
export function ChatSaleDialog(props: Props) {
  const { user } = useUser();
  const [internalOpen, setInternalOpen] = useState(false);
  const [choice, setChoice] = useState<OrderBrand | 'cveeez' | null>(null);
  const brand = conversationBrand(props.channel, props.brandId);
  if (brand === 'cveeez') {
    return <RegisterSaleDialog {...props} />;
  }
  const open = props.open ?? internalOpen;
  const setOpen = (v: boolean) => {
    if (!v) {
      setChoice(null);
    }
    props.onOpenChange ? props.onOpenChange(v) : setInternalOpen(v);
  };
  return <>
    {!props.hideTrigger && <Button variant="outline" onClick={() => setOpen(true)}>
      تسجيل بيع
    </Button>}
    <Dialog open={open && choice === null} onOpenChange={setOpen}>
      <DialogContent dir="rtl">
        <DialogHeader>
          <DialogTitle>
            اختر فورم البيع
          </DialogTitle>
        </DialogHeader>
        {(Object.keys(BRAND_FORMS) as OrderBrand[]).filter(b => canAccessBrand(user, b)).map(
          b => <Button key={b} onClick={() => setChoice(b)}>
            {BRAND_FORMS[b].label}
          </Button>)}
        <Button variant="outline" onClick={() => setChoice('cveeez')}>
          CV (cveeez)
        </Button>
      </DialogContent>
    </Dialog>
    {choice === 'cveeez' && <RegisterSaleDialog {...props} open={open} onOpenChange={setOpen} hideTrigger />}
    {choice && choice !== 'cveeez' && <OrderFormDialog
      open={open}
      onOpenChange={setOpen}
      brandId={choice}
      customer={{
        name: props.clientName,
        phone: props.clientPhone
      }}
      conversation={{
        collection: getChannelById(props.channel || 'cveeez')!.conversationsCollection,
        id: props.conversationId,
        channel: (props.channel || 'cveeez') as 'cveeez' | 'promptmaster' | 'gateway' | 'messenger',
        brandId: brand
      }} />}
  </>;
}
