'use client';

import { useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { apiFetch } from '@/lib/api-client';
import { Sparkles, Loader2, CheckCircle } from 'lucide-react';

interface AIConversationDialogProps {
  onDataExtracted: (data: any) => void;
}

export function AIConversationDialog({ onDataExtracted }: AIConversationDialogProps) {
  const [open, setOpen] = useState(false);
  const [conversation, setConversation] = useState('');
  const [analyzing, setAnalyzing] = useState(false);
  const { toast } = useToast();

  const handleAnalyze = async () => {
    if (!conversation.trim()) {
      toast({
        variant: 'destructive',
        title: 'خطأ',
        description: 'يرجى إدخال المحادثة أولاً',
      });
      return;
    }

    setAnalyzing(true);

    try {
      // apiFetch, not fetch: the route now requires a staff identity, and
      // apiFetch is what attaches the Firebase ID token.
      const response = await apiFetch('/api/analyze-conversation', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ conversation }),
      });

      const result = await response.json();

      if (!response.ok) {
        throw new Error(result.error || 'فشل تحليل المحادثة');
      }

      if (result.success && result.data) {
        // تمرير البيانات المستخرجة للمكون الأب
        onDataExtracted({
          ...result.data,
          conversation, // حفظ المحادثة الأصلية
        });

        // إغلاق الـ Dialog
        setOpen(false);
        setConversation('');
      }
    } catch (error: any) {
      console.error('Analysis error:', error);
      toast({
        variant: 'destructive',
        title: 'فشل التحليل',
        description: error.message || 'حدث خطأ أثناء تحليل المحادثة',
      });
    } finally {
      setAnalyzing(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          className="border-purple-500 text-purple-600 hover:bg-purple-50 dark:hover:bg-purple-950 w-full sm:w-auto"
        >
          <Sparkles className="mr-2 h-4 w-4" />
          <span className="hidden sm:inline">تحليل محادثة بالذكاء الاصطناعي</span>
          <span className="sm:hidden">تحليل بالذكاء الاصطناعي</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-[95vw] sm:max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-purple-600" />
            تحليل المحادثة بالذكاء الاصطناعي
          </DialogTitle>
          <DialogDescription>
            الصق المحادثة بينك وبين العميل، وسيقوم الذكاء الاصطناعي باستخراج جميع البيانات
            المهمة وملء الحقول تلقائياً
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 mt-4">
          <div className="space-y-2">
            <Label htmlFor="conversation">المحادثة</Label>
            <Textarea
              id="conversation"
              placeholder="الصق المحادثة هنا...&#10;&#10;مثال:&#10;أنا: السلام عليكم&#10;العميل: وعليكم السلام، أريد تصميم شعار&#10;أنا: تمام، ما اسمك؟&#10;العميل: أحمد محمد، رقمي 01234567890&#10;أنا: والميزانية؟&#10;العميل: حوالي 500 جنيه&#10;..."
              value={conversation}
              onChange={(e) => setConversation(e.target.value)}
              rows={10}
              className="font-mono text-sm sm:min-h-[360px]"
              disabled={analyzing}
            />
            <p className="text-xs text-muted-foreground">
              💡 نصيحة: الصق المحادثة كما هي من WhatsApp أو أي تطبيق آخر
            </p>
          </div>

          <div className="bg-blue-50 dark:bg-blue-950 border border-blue-200 dark:border-blue-800 rounded-lg p-4">
            <h4 className="text-sm font-medium text-blue-900 dark:text-blue-100 mb-2">
              ماذا سيستخرج الذكاء الاصطناعي؟
            </h4>
            <ul className="text-sm text-blue-800 dark:text-blue-200 space-y-1">
              <li>✓ اسم العميل ورقم الهاتف والبريد الإلكتروني</li>
              <li>✓ الخدمات المطلوبة مع التفاصيل</li>
              <li>✓ المبلغ المتفق عليه والعملة</li>
              <li>✓ موعد التسليم</li>
              <li>✓ أي ملاحظات أو تفاصيل إضافية</li>
            </ul>
          </div>

          <div className="flex flex-col sm:flex-row gap-3 justify-end">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setOpen(false);
                setConversation('');
              }}
              disabled={analyzing}
              className="w-full sm:w-auto order-2 sm:order-1"
            >
              إلغاء
            </Button>
            <Button
              type="button"
              onClick={handleAnalyze}
              disabled={analyzing || !conversation.trim()}
              className="bg-purple-600 hover:bg-purple-700 w-full sm:w-auto order-1 sm:order-2"
            >
              {analyzing ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  <span className="hidden sm:inline">جارٍ التحليل...</span>
                  <span className="sm:hidden">جارٍ التحليل...</span>
                </>
              ) : (
                <>
                  <Sparkles className="mr-2 h-4 w-4" />
                  <span className="hidden sm:inline">تحليل وملء الحقول</span>
                  <span className="sm:hidden">تحليل</span>
                </>
              )}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
