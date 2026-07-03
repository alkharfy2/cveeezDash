export const runtime = 'nodejs';

import { NextResponse } from 'next/server';
import { ACADEMY_COOKIE } from '@/lib/academy/auth';

// POST — clear the academy session cookie.
export async function POST() {
  const res = NextResponse.json({ ok: true });
  res.cookies.set(ACADEMY_COOKIE, '', {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: '/',
    maxAge: 0,
  });
  return res;
}
