import { NextRequest, NextResponse } from 'next/server';

// تشخيص مؤقت: هل توكن الواتساب (أو الفيسبوك) يقدر يقرأ إعلانات حساب الإعلان؟
// لا يكشف أي توكن — يرجّع أسماء الصلاحيات ونتيجة القراءة فقط.
const V = 'v24.0';
const G = 'https://graph.facebook.com';

async function checkToken(tok?: string, adAcct?: string) {
  if (!tok) return { configured: false };
  const out: Record<string, unknown> = { configured: true };
  try {
    const dbg = await (await fetch(`${G}/debug_token?input_token=${tok}&access_token=${tok}`)).json();
    if (dbg.error) {
      out.debugError = dbg.error.message;
    } else {
      const scopes: string[] = dbg.data?.scopes || [];
      out.isValid = dbg.data?.is_valid;
      out.type = dbg.data?.type;
      out.scopes = scopes;
      out.hasAdsRead = scopes.includes('ads_read') || scopes.includes('ads_management');
      out.expiresAt = dbg.data?.expires_at; // 0 = دائم
    }
  } catch (e) {
    out.debugError = e instanceof Error ? e.message : String(e);
  }
  if (adAcct) {
    try {
      const ins = await (await fetch(`${G}/${V}/${adAcct}/insights?fields=spend&date_preset=this_month&access_token=${tok}`)).json();
      if (ins.error) {
        out.insightsRead = { ok: false, code: ins.error.code, message: ins.error.message };
      } else {
        out.insightsRead = { ok: true, rows: ins.data?.length || 0 };
      }
    } catch (e) {
      out.insightsRead = { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  }
  return out;
}

export async function GET(_req: NextRequest) {
  const adAcct = process.env.FACEBOOK_AD_ACCOUNT_ID;
  const [whatsapp, facebook] = await Promise.all([
    checkToken(process.env.WHATSAPP_ACCESS_TOKEN, adAcct),
    checkToken(process.env.FACEBOOK_ACCESS_TOKEN, adAcct),
  ]);
  return NextResponse.json({
    adAccountConfigured: !!adAcct,
    whatsapp,
    facebook,
    note: 'temporary diagnostic — delete after use',
  });
}
