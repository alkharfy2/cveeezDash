'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

// Redirect to unified WhatsApp inbox
export default function WhatsAppSalesPage() {
  const router = useRouter();

  useEffect(() => {
    router.replace('/dashboard/whatsapp');
  }, [router]);

  return null;
}
