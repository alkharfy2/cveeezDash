import { NextRequest, NextResponse } from 'next/server';
import { generateCvContent } from '@/ai/flows/unified-cv-writer';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();

    const {
      clientName,
      clientJobTitle,
      clientEmail,
      clientPhone,
      clientAddress,
      clientEducation,
      clientExperience,
      clientSkills,
      clientLinkedIn,
      clientCountry,
      clientBirthYear,
      language,
      serviceType,
    } = body;

    // Validate required fields
    if (!clientName || !clientJobTitle || !clientEducation || !clientExperience || !clientSkills) {
      return NextResponse.json(
        { error: 'بيانات العميل ناقصة. تأكد من إكمال جميع الحقول المطلوبة.' },
        { status: 400 }
      );
    }

    const result = await generateCvContent({
      clientName,
      clientJobTitle,
      clientEmail: clientEmail || '',
      clientPhone: clientPhone || '',
      clientAddress: clientAddress || '',
      clientEducation,
      clientExperience,
      clientSkills,
      clientLinkedIn: clientLinkedIn || '',
      clientCountry: clientCountry || '',
      clientBirthYear: clientBirthYear || undefined,
      language: language || 'عربي',
      serviceType: serviceType || 'سيرة ذاتية (ATS)',
    });

    return NextResponse.json({ result, error: null });
  } catch (err) {
    console.error('CV Generation error:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'حدث خطأ أثناء توليد السيرة الذاتية' },
      { status: 500 }
    );
  }
}
