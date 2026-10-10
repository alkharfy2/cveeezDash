'use client';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Eye, Trash2 } from 'lucide-react';
import { FileUpload } from '@/components/ui/file-upload';

interface FilesTabProps {
  task: any;
  canEditClientAttachments: boolean;
  updating: boolean;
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
  handleOldCvUpload: (files: File[]) => Promise<string[]>;
  handleCertificatesUpload: (files: File[]) => Promise<string[]>;
  handleImagesUpload: (files: File[]) => Promise<string[]>;
  handlePayment1Upload: (files: File[]) => Promise<string[]>;
  handlePayment2Upload: (files: File[]) => Promise<string[]>;
  handleDeleteAttachment: (type: string, index: number) => void;
  handlePreviewFile: (files: string[], index: number) => void;
}

function FileGrid({ urls, onPreview, onDelete, canEdit, updating, label }: {
  urls: string[];
  onPreview: (urls: string[], index: number) => void;
  onDelete?: (index: number) => void;
  canEdit: boolean;
  updating: boolean;
  label: string;
}) {
  if (urls.length === 0) return null;
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
      {urls.map((url: string, index: number) => (
        <div key={index} className={canEdit ? 'relative group' : ''}>
          <button
            onClick={() => onPreview(urls, index)}
            className="w-full p-3 sm:p-4 border rounded-lg hover:bg-surface transition-colors text-center"
          >
            <Eye className="h-5 w-5 sm:h-6 sm:w-6 mx-auto mb-2" />
            <p className="text-xs truncate">{label} {index + 1}</p>
          </button>
          {canEdit && onDelete && (
            <Button
              size="icon"
              variant="destructive"
              className="absolute -top-2 -right-2 h-6 w-6 sm:h-7 sm:w-7 opacity-0 group-hover:opacity-100 transition-opacity"
              onClick={() => onDelete(index)}
              disabled={updating}
            >
              <Trash2 className="h-3 w-3 sm:h-4 sm:w-4" />
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}

function ImageGrid({ urls, onPreview, onDelete, canEdit, updating }: {
  urls: string[];
  onPreview: (urls: string[], index: number) => void;
  onDelete?: (index: number) => void;
  canEdit: boolean;
  updating: boolean;
}) {
  if (urls.length === 0) return null;
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
      {urls.map((url: string, index: number) => (
        <div key={index} className={canEdit ? 'relative group' : ''}>
          <button
            onClick={() => onPreview(urls, index)}
            className="relative block aspect-square rounded-lg overflow-hidden border hover:opacity-80 transition-opacity w-full"
          >
            <img src={url} alt={`صورة ${index + 1}`} className="w-full h-full object-cover" />
          </button>
          {canEdit && onDelete && (
            <Button
              size="icon"
              variant="destructive"
              className="absolute -top-2 -right-2 h-6 w-6 sm:h-7 sm:w-7 opacity-0 group-hover:opacity-100 transition-opacity"
              onClick={() => onDelete(index)}
              disabled={updating}
            >
              <Trash2 className="h-3 w-3 sm:h-4 sm:w-4" />
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}

export function FilesTab({
  canEditClientAttachments, updating,
  oldCvUrls, setOldCvUrls,
  certificatesUrls, setCertificatesUrls,
  imagesUrls, setImagesUrls,
  payment1Urls, setPayment1Urls,
  payment2Urls, setPayment2Urls,
  handleOldCvUpload, handleCertificatesUpload, handleImagesUpload,
  handlePayment1Upload, handlePayment2Upload,
  handleDeleteAttachment, handlePreviewFile,
}: FilesTabProps) {
  return (
    <div className="space-y-4 sm:space-y-6">
      <Card className="border-border bg-surface text-text">
        <CardHeader>
          <CardTitle>مرفقات العميل</CardTitle>
          <p className="text-sm text-text-muted">
            {canEditClientAttachments
              ? 'يمكنك إضافة أو حذف مرفقات العميل'
              : 'عرض مرفقات العميل فقط'}
          </p>
        </CardHeader>
        <CardContent className="space-y-6">
          {/* CV قديم */}
          <div className="space-y-3">
            <h4 className="font-semibold text-sm sm:text-base">CV قديم</h4>
            {canEditClientAttachments && (
              <FileUpload label="" description="ارفع ملفات CV القديمة" value={oldCvUrls} onChange={setOldCvUrls} onUpload={handleOldCvUpload} multiple accept=".pdf,.doc,.docx,image/*" showPreview={false} />
            )}
            <FileGrid urls={oldCvUrls} onPreview={handlePreviewFile} onDelete={canEditClientAttachments ? (i) => handleDeleteAttachment('oldCv', i) : undefined} canEdit={canEditClientAttachments} updating={updating} label="ملف" />
          </div>

          {/* الشهادات */}
          <div className="space-y-3">
            <h4 className="font-semibold text-sm sm:text-base">الشهادات</h4>
            {canEditClientAttachments && (
              <FileUpload label="" description="ارفع ملفات الشهادات" value={certificatesUrls} onChange={setCertificatesUrls} onUpload={handleCertificatesUpload} multiple accept=".pdf,.doc,.docx,image/*" showPreview={false} />
            )}
            <FileGrid urls={certificatesUrls} onPreview={handlePreviewFile} onDelete={canEditClientAttachments ? (i) => handleDeleteAttachment('certificates', i) : undefined} canEdit={canEditClientAttachments} updating={updating} label="شهادة" />
          </div>

          {/* الصور */}
          <div className="space-y-3">
            <h4 className="font-semibold text-sm sm:text-base">الصور</h4>
            {canEditClientAttachments && (
              <FileUpload label="" description="ارفع صور العميل" value={imagesUrls} onChange={setImagesUrls} onUpload={handleImagesUpload} multiple accept="image/*" showPreview={false} />
            )}
            <ImageGrid urls={imagesUrls} onPreview={handlePreviewFile} onDelete={canEditClientAttachments ? (i) => handleDeleteAttachment('images', i) : undefined} canEdit={canEditClientAttachments} updating={updating} />
          </div>

          {/* إيصال الدفعة الأولى */}
          <div className="space-y-3">
            <h4 className="font-semibold text-sm sm:text-base">إيصال الدفعة الأولى</h4>
            {canEditClientAttachments && (
              <FileUpload label="" description="ارفع إيصال الدفعة الأولى" value={payment1Urls} onChange={setPayment1Urls} onUpload={handlePayment1Upload} multiple accept="image/*,.pdf" showPreview={false} />
            )}
            <FileGrid urls={payment1Urls} onPreview={handlePreviewFile} onDelete={canEditClientAttachments ? (i) => handleDeleteAttachment('payment1', i) : undefined} canEdit={canEditClientAttachments} updating={updating} label="إيصال" />
          </div>

          {/* إيصال الدفعة الثانية */}
          <div className="space-y-3">
            <h4 className="font-semibold text-sm sm:text-base">إيصال الدفعة الثانية</h4>
            {canEditClientAttachments && (
              <FileUpload label="" description="ارفع إيصال الدفعة الثانية" value={payment2Urls} onChange={setPayment2Urls} onUpload={handlePayment2Upload} multiple accept="image/*,.pdf" showPreview={false} />
            )}
            <FileGrid urls={payment2Urls} onPreview={handlePreviewFile} onDelete={canEditClientAttachments ? (i) => handleDeleteAttachment('payment2', i) : undefined} canEdit={canEditClientAttachments} updating={updating} label="إيصال" />
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
