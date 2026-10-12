import { NextRequest, NextResponse } from 'next/server';
import { rateLimit, getClientIp } from '@/lib/rate-limiter';
import { requireOperator } from '@/lib/api-auth';

const FACEBOOK_API_VERSION = 'v24.0';
const FACEBOOK_GRAPH_URL = 'https://graph.facebook.com';

export async function GET(request: NextRequest) {
  // مصروف الإعلان بيانات مالية حساسة — لازم مستخدم مصرّح (مش متاح بدون توكن)
  const op = await requireOperator(request);
  if (op instanceof NextResponse) return op;

  const limited = rateLimit(getClientIp(request), { maxRequests: 30, windowMs: 60_000 });
  if (limited) return limited;

  const searchParams = request.nextUrl.searchParams;
  const startDate = searchParams.get('start_date');
  const endDate = searchParams.get('end_date');
  const wantDaily = searchParams.get('daily') === '1';

  // The ad accounts saved per brand (brands/<id>/ads), each with its brand's token — owner decision Oct-12 2026. Only
  // when no brand has an account yet does the old env account below answer. A Firestore failure is an error, never a
  // silent fall back: the accounting page saves whatever comes back as the month's ad cost.
  try {
    const { brandAdAccounts, sumAdSpend } = await import('@/lib/brands/ad-spend');
    const { getAdminDb } = await import('@/lib/firebase-admin');
    const accounts = await brandAdAccounts(getAdminDb());
    if (accounts.length) {
      try {
        const t = await sumAdSpend(accounts, startDate && endDate ? { since: startDate, until: endDate } : null, wantDaily);
        return NextResponse.json({
          date: startDate || new Date().toISOString().split('T')[0], spend: t.spend, impressions: t.impressions, clicks: t.clicks,
          accountId: t.accountIds.join(','), source: 'brands', ...(wantDaily ? { daily: t.daily ?? [] } : {}),
        });
      } catch (e) {
        console.error('Facebook API Error (brand accounts):', e);
        return NextResponse.json({ error: e instanceof Error ? e.message : 'تعذر جلب صرف الإعلانات' }, { status: 400 });
      }
    }
  } catch (e) {
    console.error('Error reading brand ad accounts:', e);
    return NextResponse.json({ error: 'تعذر قراءة حسابات الإعلانات المحفوظة' }, { status: 500 });
  }

  const accessToken = process.env.FACEBOOK_ACCESS_TOKEN;
  const adAccountId = process.env.FACEBOOK_AD_ACCOUNT_ID;

  if (!accessToken || !adAccountId) {
    return NextResponse.json(
      { error: 'Facebook API credentials not configured' },
      { status: 500 }
    );
  }

  try {
    const url = new URL(
      `${FACEBOOK_GRAPH_URL}/${FACEBOOK_API_VERSION}/${adAccountId}/insights`
    );

    url.searchParams.append('fields', 'spend,impressions,clicks,date_start,date_stop');
    url.searchParams.append('access_token', accessToken);

    if (startDate && endDate) {
      url.searchParams.append('time_range', JSON.stringify({
        since: startDate,
        until: endDate,
      }));
    } else {
      url.searchParams.append('date_preset', 'today');
    }

    // Daily breakdown (one insight row per day) for cost-vs-revenue trends.
    if (wantDaily) url.searchParams.append('time_increment', '1');

    const response = await fetch(url.toString());
    const data = await response.json();

    if (data.error) {
      console.error('Facebook API Error:', data.error);
      return NextResponse.json(
        { error: data.error.message, code: data.error.code },
        { status: 400 }
      );
    }

    // Process the response
    if (!data.data || data.data.length === 0) {
      return NextResponse.json({
        date: startDate || new Date().toISOString().split('T')[0],
        spend: 0,
        impressions: 0,
        clicks: 0,
        accountId: adAccountId.replace('act_', ''),
        ...(wantDaily ? { daily: [] } : {}),
      });
    }

    // Daily mode: sum across the per-day rows + return the series.
    if (wantDaily) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const rows = data.data as any[];
      const daily = rows.map(r => ({
        date: r.date_start as string,
        spend: parseFloat(r.spend) || 0,
      }));
      const totalSpend = daily.reduce((s, d) => s + d.spend, 0);
      return NextResponse.json({
        date: startDate || daily[0]?.date,
        spend: totalSpend,
        impressions: rows.reduce((s, r) => s + (parseInt(r.impressions) || 0), 0),
        clicks: rows.reduce((s, r) => s + (parseInt(r.clicks) || 0), 0),
        accountId: rows[0]?.account_id || adAccountId.replace('act_', ''),
        daily,
      });
    }

    const insight = data.data[0];
    return NextResponse.json({
      date: insight.date_start,
      spend: parseFloat(insight.spend) || 0,
      impressions: parseInt(insight.impressions) || 0,
      clicks: parseInt(insight.clicks) || 0,
      accountId: insight.account_id,
    });
  } catch (error) {
    console.error('Error fetching Facebook ad spend:', error);
    return NextResponse.json(
      { error: 'Failed to fetch ad spend data' },
      { status: 500 }
    );
  }
}
