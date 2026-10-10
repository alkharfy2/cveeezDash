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
    <Card className="border-border bg-surface text-text border shadow-sm rounded-2xl overflow-hidden">
      <CardHeader className="border-b border-danger/30 bg-surface">
        <CardTitle className="text-xl sm:text-2xl font-bold text-text flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-primary text-primary-foreground flex items-center justify-center font-bold text-sm">
            <span className="text-primary-foreground text-sm">5️⃣</span>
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
