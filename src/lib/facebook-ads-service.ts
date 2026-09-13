/**
 * Facebook Marketing API Service
 *
 * هذه الخدمة تتيح جلب بيانات مصروفات الإعلانات من Facebook Marketing API
 * تستخدم API Route على السيرفر لتجاوز مشاكل CORS والأمان
 */

import type { FacebookAdSpend } from './types';
import { apiFetch } from './api-client';

/**
 * Check if Facebook API is configured
 */
export function isFacebookAPIConfigured(): boolean {
  const configured = process.env.NEXT_PUBLIC_FACEBOOK_ADS_CONFIGURED;
  return configured === 'true';
}

/**
 * Fetch ad spend data from our API route
 *
 * @param startDate - Start date (YYYY-MM-DD)
 * @param endDate - End date (YYYY-MM-DD)
 * @returns Promise<FacebookAdSpend | null>
 */
export async function getAdSpendByDateRange(
  startDate: string,
  endDate: string
): Promise<FacebookAdSpend | null> {
  try {
    const url = new URL('/api/facebook-ads', window.location.origin);
    url.searchParams.append('start_date', startDate);
    url.searchParams.append('end_date', endDate);

    const response = await apiFetch(url.toString());
    const data = await response.json();

    if (data.error) {
      console.error('Facebook API Error:', data.error);
      return null;
    }

    return data as FacebookAdSpend;
  } catch (error) {
    console.error('Error fetching Facebook ad spend:', error);
    return null;
  }
}

/**
 * Fetch ad spend with a per-day breakdown (time_increment=1) for trend charts.
 * @returns { total, daily: [{date, spend}] } | null
 */
export async function getAdSpendDailyByDateRange(
  startDate: string,
  endDate: string
): Promise<{ total: number; daily: Array<{ date: string; spend: number }> } | null> {
  try {
    const url = new URL('/api/facebook-ads', window.location.origin);
    url.searchParams.append('start_date', startDate);
    url.searchParams.append('end_date', endDate);
    url.searchParams.append('daily', '1');

    const response = await apiFetch(url.toString());
    const data = await response.json();
    if (data.error) {
      console.error('Facebook API Error:', data.error);
      return null;
    }
    return { total: data.spend || 0, daily: Array.isArray(data.daily) ? data.daily : [] };
  } catch (error) {
    console.error('Error fetching daily Facebook ad spend:', error);
    return null;
  }
}
