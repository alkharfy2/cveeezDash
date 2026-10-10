'use client';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Upload, Download, CheckCircle2, Loader2, Sparkles } from 'lucide-react';
import { FileUpload } from '@/components/ui/file-upload';

interface DeliveryTabProps {
  task: any;
  canUploadDelivery: boolean;
  updating: boolean;
  deliveryUrls: string[];
  setDeliveryUrls: (v: string[]) => void;
  handleDeliveryUpload: (files: File[]) => Promise<string[]>;
  handleSaveDelivery: () => void;
  handlePreviewFile: (files: string[], index: number) => void;
  t: (key: string) => string;
}

export function DeliveryTab({
  task, canUploadDelivery, updating,
  deliveryUrls, setDeliveryUrls,
  handleDeliveryUpload, handleSaveDelivery, handlePreviewFile, t,
}: DeliveryTabProps) {
  return (
    <div className="space-y-6">
      {canUploadDelivery && (
        <Card className="border-border bg-surface text-text">
          <CardHeader>
            <CardTitle>رفع ملفات التسليم</CardTitle>
            <p className="text-sm text-text-muted">ارفع الملفات النهائية المصممة للعميل</p>
          </CardHeader>
          <CardContent className="space-y-4">
            <FileUpload
              label="ملفات التسليم"
              description="ارفع الملفات النهائية المصممة"
              value={deliveryUrls}
              onChange={setDeliveryUrls}
              onUpload={handleDeliveryUpload}
              accept=""
              multiple
            />
            <Button onClick={handleSaveDelivery} disabled={updating || deliveryUrls.length === 0} className="w-full">
              {updating ? (
                <><Loader2 className="h-4 w-4 animate-spin me-2" />جاري الحفظ...</>
              ) : (
                <><Upload className="h-4 w-4 me-2" />حفظ ملفات التسليم</>
              )}
            </Button>
          </CardContent>
        </Card>
      )}

      {task.deliveryUrls && task.deliveryUrls.length > 0 && (
        <Card className="border-border bg-surface text-text">
          <CardHeader><CardTitle>الملفات المرفوعة</CardTitle></CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2 sm:gap-3">
              {task.deliveryUrls.map((url: string, index: number) => (
                <button key={index} onClick={() => handlePreviewFile(task.deliveryUrls, index)} className="p-3 sm:p-4 border rounded-lg hover:bg-surface transition-colors text-center min-h-[44px]">
                  <CheckCircle2 className="h-6 w-6 mx-auto mb-2 text-success" />
                  <p className="text-xs truncate">ملف {index + 1}</p>
                </button>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {task.deliveryLink && (
        <Card className="border-border bg-surface text-text">
          <CardHeader><CardTitle>رابط التسليم</CardTitle></CardHeader>
          <CardContent>
            <a href={task.deliveryLink} target="_blank" rel="noopener noreferrer" className="text-info hover:underline break-all">
              {task.deliveryLink}
            </a>
          </CardContent>
        </Card>
      )}

      {task.cvUrls && task.cvUrls.length > 0 && (
        <Card className="border-border bg-surface text-text border-info/30">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-info">
              <Sparkles className="h-5 w-5" />
              {t('task.cv_files')}
            </CardTitle>
            {task.cvGeneratedAt && (
              <p className="text-xs text-text-muted">
                تم الإنشاء: {new Date(task.cvGeneratedAt.toDate()).toLocaleString('ar-EG-u-nu-latn')}
              </p>
            )}
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2 sm:gap-3">
              {task.cvUrls.map((url: string, index: number) => (
                <a key={index} href={url} target="_blank" rel="noopener noreferrer" className="p-3 sm:p-4 border border-info/30 rounded-lg hover:bg-info/10 transition-colors text-center min-h-[44px] flex flex-col items-center justify-center gap-2">
                  <Sparkles className="h-6 w-6 text-info" />
                  <p className="text-xs truncate">سيرة ذاتية {index + 1}</p>
                  <Download className="h-4 w-4 text-info" />
                </a>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {(!task.cvUrls || task.cvUrls.length === 0) && (
        <Card className="border-border bg-surface text-text border-dashed border-info/30">
          <CardContent className="py-8">
            <div className="text-center text-text-muted">
              <Sparkles className="h-12 w-12 mx-auto mb-3 text-info opacity-50" />
              <p>{t('task.no_cv_yet')}</p>
              <p className="text-xs mt-2">استخدم زر &quot;إنشاء السيرة الذاتية&quot; أعلاه لبدء الإنشاء</p>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
