'use client';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { FileUpload } from '@/components/ui/file-upload';
import { STORAGE_FOLDERS } from '@/lib/r2';

interface AttachmentsCardProps {
  oldCvUrls: string[];
  setOldCvUrls: (v: string[]) => void;
  certificatesUrls: string[];
  setCertificatesUrls: (v: string[]) => void;
  imagesUrls: string[];
  setImagesUrls: (v: string[]) => void;
  payment1Urls: string[];
  setPayment1Urls: (v: string[]) => void;
  payment2Urls: string[];
  setPayment2Urls: (v: string[]) => void;
  handleFileUpload: (files: File[], folder: string) => Promise<string[]>;
  handlePayment1Upload: (files: File[]) => Promise<string[]>;
  handlePayment2Upload: (files: File[]) => Promise<string[]>;
}

export function AttachmentsCard({
  oldCvUrls,
  setOldCvUrls,
  certificatesUrls,
  setCertificatesUrls,
  imagesUrls,
  setImagesUrls,
  payment1Urls,
  setPayment1Urls,
  payment2Urls,
  setPayment2Urls,
  handleFileUpload,
  handlePayment1Upload,
  handlePayment2Upload,
}: AttachmentsCardProps) {
  return (
    <Card className="border-2 border-slate-200 dark:border-slate-800 shadow-xl rounded-2xl overflow-hidden">
      <CardHeader className="bg-gradient-to-r from-rose-50 to-red-50 dark:from-rose-950/30 dark:to-red-950/30 border-b-2 border-rose-200 dark:border-rose-900">
        <CardTitle className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-slate-100 flex items-center gap-3">
          <div className="p-2 bg-gradient-to-br from-rose-500 to-rose-600 rounded-xl shadow-lg">
            <span className="text-white text-lg">5️⃣</span>
          </div>
          مرفقات العميل
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        <FileUpload
          label="CV قديم"
          description="ارفع السيرة الذاتية القديمة للعميل"
          value={oldCvUrls}
          onChange={setOldCvUrls}
          onUpload={(files) => handleFileUpload(files, STORAGE_FOLDERS.OLD_CV)}
          multiple
        />

        <FileUpload
          label="الشهادات"
          description="ارفع الشهادات والمؤهلات"
          value={certificatesUrls}
          onChange={setCertificatesUrls}
          onUpload={(files) => handleFileUpload(files, STORAGE_FOLDERS.CERTIFICATES)}
          multiple
        />

        <FileUpload
          label="الصور"
          description="ارفع الصور الشخصية"
          value={imagesUrls}
          onChange={setImagesUrls}
          onUpload={(files) => handleFileUpload(files, STORAGE_FOLDERS.IMAGES)}
          multiple
        />

        <FileUpload
          label="إيصال الدفعة الأولى"
          description="ارفع إيصال الدفعة الأولى - سيتم محاولة المطابقة التلقائية مع رسائل SMS"
          value={payment1Urls}
          onChange={setPayment1Urls}
          onUpload={handlePayment1Upload}
          multiple
        />

        <FileUpload
          label="إيصال الدفعة الثانية"
          description="ارفع إيصال الدفعة الثانية"
          value={payment2Urls}
          onChange={setPayment2Urls}
          onUpload={handlePayment2Upload}
          multiple
        />
      </CardContent>
    </Card>
  );
}
