'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { PageHeader, Section } from '@/components/ds';
import { apiFetch } from '@/lib/api-client';
export default function Help() {
  const [sections, setSections] = useState<{ title: string; body: string }[]>([]), [error, setError] = useState('');
  useEffect(() => { apiFetch('/api/help').then(async r => { const d = await r.json(); if (!r.ok) throw Error(d.error); setSections(d.sections); }).catch(e => setError(String(e))); }, []);
  return <div className="space-y-4 p-4"><PageHeader title="دليل الاستخدام" />{error && <p role="alert">{error}</p>}{sections.map(({ title, body }) => <Section key={title} title={title}><p className="whitespace-pre-line">{body}</p></Section>)}<Section title="روابط سريعة"><div className="flex gap-4"><Link href="/dashboard/academy/courses">الكورسات</Link><Link href="/dashboard/attendance/swaps">طلبات التبديل</Link></div></Section></div>;
}
