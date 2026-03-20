import { NextRequest, NextResponse } from 'next/server';
import { runAutoQc } from '@/ai/flows/auto-qc';

// TODO: Add authentication — verify Firebase ID token before processing
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();

    const {
      clientName,
      clientJobTitle,
      clientEmail,
      clientPhone,
      clientEducation,
      clientExperience,
      clientSkills,
      generatedProfessionalSummary,
      generatedExperience,
      generatedEducation,
      generatedSkills,
      generatedFullText,
    } = body;

    if (!clientName || !generatedFullText) {
      return NextResponse.json(
        { error: 'بيانات ناقصة لتشغيل فحص الجودة التلقائي.' },
        { status: 400 }
      );
    }

    const result = await runAutoQc({
      clientName,
      clientJobTitle: clientJobTitle || '',
      clientEmail: clientEmail || '',
      clientPhone: clientPhone || '',
      clientEducation: clientEducation || '',
      clientExperience: clientExperience || '',
      clientSkills: clientSkills || '',
      generatedProfessionalSummary: generatedProfessionalSummary || '',
      generatedExperience: generatedExperience || '',
      generatedEducation: generatedEducation || '',
      generatedSkills: generatedSkills || '',
      generatedFullText: generatedFullText || '',
    });

    return NextResponse.json({ result, error: null });
  } catch (err) {
    console.error('Auto-QC error:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'حدث خطأ أثناء فحص الجودة التلقائي' },
      { status: 500 }
    );
  }
}
