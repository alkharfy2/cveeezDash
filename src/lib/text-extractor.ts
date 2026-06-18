import { apiFetch } from './api-client';

/**
 * استخراج النص من ملف PDF أو صورة باستخدام API endpoint
 * يستخدم Gemini Vision AI على السيرفر
 */
export async function extractTextFromPDF(file: File): Promise<string> {
  const formData = new FormData();
  formData.append('file', file);

  const response = await apiFetch('/api/extract-text', {
    method: 'POST',
    body: formData,
  });

  const data = await response.json();

  if (!response.ok || !data.success) {
    throw new Error(data.error || 'فشل في استخراج النص');
  }

  return data.text;
}

/**
 * استخراج النص من صورة باستخدام Gemini Vision AI
 * يستخدم نفس دالة PDF لأن Gemini يدعم الصور أيضاً
 */
export async function extractTextFromImage(file: File): Promise<string> {
  // استخدام نفس دالة PDF لأن Gemini Vision يدعم الصور والـ PDF
  return extractTextFromPDF(file);
}

/**
 * استخراج النص من ملف Word (.docx)
 */
export async function extractTextFromWord(file: File): Promise<string> {
  // استخدام نفس API endpoint
  return extractTextFromPDF(file);
}

/**
 * استخراج النص من ملف نصي
 */
export async function extractTextFromTextFile(file: File): Promise<string> {
  // استخدام نفس API endpoint
  return extractTextFromPDF(file);
}

/**
 * استخراج النص من أي نوع ملف مدعوم
 */
export async function extractText(file: File): Promise<string> {
  const fileType = file.type.toLowerCase();
  const fileName = file.name.toLowerCase();

  // PDF
  if (fileType === 'application/pdf' || fileName.endsWith('.pdf')) {
    return extractTextFromPDF(file);
  }

  // Images
  if (
    fileType.startsWith('image/') ||
    fileName.endsWith('.png') ||
    fileName.endsWith('.jpg') ||
    fileName.endsWith('.jpeg') ||
    fileName.endsWith('.webp') ||
    fileName.endsWith('.heic')
  ) {
    return extractTextFromImage(file);
  }

  // Word Documents
  if (
    fileType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    fileName.endsWith('.docx')
  ) {
    return extractTextFromWord(file);
  }

  // Text Files
  if (
    fileType === 'text/plain' ||
    fileName.endsWith('.txt')
  ) {
    return extractTextFromTextFile(file);
  }

  throw new Error('نوع الملف غير مدعوم. الأنواع المدعومة: PDF, صور (PNG, JPG, WEBP), Word (DOCX), نصوص (TXT)');
}

/**
 * التحقق من نوع الملف المدعوم
 */
export function isSupportedFileType(file: File): boolean {
  const fileType = file.type.toLowerCase();
  const fileName = file.name.toLowerCase();

  const supportedTypes = [
    'application/pdf',
    'text/plain',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ];

  const supportedExtensions = [
    '.pdf',
    '.txt',
    '.docx',
    '.png',
    '.jpg',
    '.jpeg',
    '.webp',
    '.heic',
  ];

  return (
    supportedTypes.includes(fileType) ||
    fileType.startsWith('image/') ||
    supportedExtensions.some((ext) => fileName.endsWith(ext))
  );
}
