import type { ReceiptInput } from './receipt';

interface OrderPayment {
  id: string;
  amount: number;
  verified: boolean;
  method?: string;
}

// Compare committed snapshots; never emit ledger writes from a transaction callback.
export function orderPaymentReceipts(orderId: string, previous: OrderPayment[], next: OrderPayment[], actor: string, at: Date): ReceiptInput[] {
  const receipt = (payment: OrderPayment): ReceiptInput => ({
    source: 'order', sourceId: orderId + '_' + payment.id, amount: payment.amount,
    allocatedAmount: payment.verified ? payment.amount : 0,
    target: { type: 'order', id: orderId }, actor, at,
    method: payment.method, payload: { method: payment.method },
  });
  return [
    ...next.filter(payment => !previous.some(old => old.id === payment.id && old.verified === payment.verified)).map(receipt),
    ...previous.filter(old => old.verified && !next.some(payment => payment.id === old.id && payment.verified)).map(payment => ({
      ...receipt(payment), allocatedAmount: -payment.amount, reversal: true,
    })),
  ];
}
