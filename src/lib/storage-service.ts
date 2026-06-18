/**
 * خدمة رفع الملفات - تستخدم Cloudflare R2 عبر API Routes
 */

// نعيد تصدير StorageFolder من r2 للتوافقية
export type { StorageFolder } from './r2';

import { apiFetch } from './api-client';

/**
 * نتيجة رفع ملف
 */
export interface UploadResult {
  url: string;
  error: string | null;
  fileName?: string;
}

/**
 * رفع ملف واحد إلى Cloudflare R2 Storage
 *
 * @param file الملف المراد رفعه
 * @param taskId معرف المهمة
 * @param folder المجلد الفرعي
 * @returns نتيجة الرفع (URL أو خطأ)
 */
export async function uploadFile(
  file: File,
  taskId: string,
  folder: string
): Promise<UploadResult> {
  try {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('taskId', taskId);
    formData.append('folder', folder);

    const response = await apiFetch('/api/upload', {
      method: 'POST',
      body: formData,
    });

    const result = await response.json();

    if (!response.ok) {
      return { url: '', error: result.error || 'حدث خطأ أثناء رفع الملف' };
    }

    return {
      url: result.url,
      error: null,
      fileName: result.fileName || file.name,
    };
  } catch (err) {
    console.error('Upload error:', err);
    return {
      url: '',
      error: err instanceof Error ? err.message : 'حدث خطأ أثناء رفع الملف',
    };
  }
}

/**
 * رفع ملفات متعددة
 *
 * @param files قائمة الملفات
 * @param taskId معرف المهمة
 * @param folder المجلد الفرعي
 * @param onProgress دالة callback لتتبع التقدم (اختياري)
 * @returns قائمة الـ URLs للملفات المرفوعة بنجاح
 */
export async function uploadMultipleFiles(
  files: File[],
  taskId: string,
  folder: string,
  onProgress?: (current: number, total: number, fileName: string) => void
): Promise<string[]> {
  const urls: string[] = [];

  for (let i = 0; i < files.length; i++) {
    const file = files[i];

    // إشعار بالتقدم
    onProgress?.(i + 1, files.length, file.name);

    const result = await uploadFile(file, taskId, folder);

    if (result.error) {
      console.error(`فشل رفع ${file.name}:`, result.error);
      // نستمر في رفع باقي الملفات حتى لو فشل ملف واحد
    } else {
      urls.push(result.url);
    }
  }

  return urls;
}

/**
 * حذف ملف من Storage
 *
 * @param fileUrl الـ URL الكامل للملف
 * @returns true إذا نجح الحذف، false إذا فشل
 */
export async function deleteFile(fileUrl: string): Promise<boolean> {
  try {
    const response = await apiFetch('/api/delete-file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileUrl }),
    });

    if (!response.ok) {
      const result = await response.json();
      console.error('Delete error:', result.error);
      return false;
    }

    return true;
  } catch (err) {
    console.error('Delete error:', err);
    return false;
  }
}

/**
 * حذف جميع ملفات مهمة معينة
 *
 * @param taskId معرف المهمة
 * @returns true إذا نجح الحذف
 */
export async function deleteTaskFiles(taskId: string): Promise<boolean> {
  try {
    const response = await apiFetch('/api/delete-file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskId }),
    });

    if (!response.ok) {
      const result = await response.json();
      console.error('Delete task files error:', result.error);
      return false;
    }

    return true;
  } catch (err) {
    console.error('Delete task files error:', err);
    return false;
  }
}
