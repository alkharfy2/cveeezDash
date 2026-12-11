import { NextResponse } from 'next/server';
import { recipientSuppression, SUPPRESSION_CODE, SUPPRESSION_REASON_AR, type SuppressionInput } from './suppression';

/** Uses the inbox's existing error -> toast path, with a stable machine-readable code. */
export async function suppressionResponse(input: SuppressionInput): Promise<NextResponse | null> {
  try {
    if ((await recipientSuppression(input)).suppressed) {
      return NextResponse.json({ code: SUPPRESSION_CODE, error: SUPPRESSION_REASON_AR }, { status: 409 });
    }
    return null;
  } catch {
    return NextResponse.json({ code: 'suppression_unavailable', error: 'تعذّر التحقق من إيقاف الرسائل — حاول تاني' }, { status: 503 });
  }
}
