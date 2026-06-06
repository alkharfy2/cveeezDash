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
