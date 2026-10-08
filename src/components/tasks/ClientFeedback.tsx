'use client';

import { useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/hooks/use-toast';
import { useFirestore } from '@/firebase';
import { doc, updateDoc, serverTimestamp } from 'firebase/firestore';
import { Star, Copy, Check, ExternalLink, MessageSquare } from 'lucide-react';
import { cn } from '@/lib/utils';

interface ClientFeedbackProps {
  task: any;
  onFeedbackSaved?: (feedback: { rating: number; comment?: string }) => void;
}

export function ClientFeedback({ task, onFeedbackSaved }: ClientFeedbackProps) {
  const { toast } = useToast();
  const firestore = useFirestore();
  const [rating, setRating] = useState<number>(task?.clientFeedback?.rating || 0);
  const [hover, setHover] = useState(0);
  const [comment, setComment] = useState(task?.clientFeedback?.comment || '');
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);

  const hasFeedback = !!task?.clientFeedback?.rating;
  const isDone = task?.status === 'done';

  // WhatsApp message
  const clientName = task?.clientName || 'العميل';
  const clientPhone = (task?.clientPhone || task?.clientWhatsapp || '').replace(/[^0-9]/g, '');

  const waMessage =
    `مرحباً ${clientName} 👋\n` +
    `تم الانتهاء من خدمتك بنجاح ✅\n` +
    `نتمنى أن تكون راضي/ة عن العمل.\n\n` +
    `نقدّر لو تقيّم تجربتك معنا (من 1 لـ 5 ⭐):\n` +
    `1️⃣ 2️⃣ 3️⃣ 4️⃣ 5️⃣\n\n` +
    `وأي ملاحظات تانية نحب نسمعها 🙏\n` +
    `شكراً لاختيارك Cveeez! 💜`;

  const waLink = clientPhone
    ? `https://wa.me/${clientPhone}?text=${encodeURIComponent(waMessage)}`
    : '';

  const handleCopy = async () => {
    await navigator.clipboard.writeText(waMessage);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
    toast({ title: 'تم النسخ', description: 'تم نسخ رسالة الواتساب للحافظة.' });
  };

  const handleSave = async () => {
    if (!rating || !task?.id) return;
    setSaving(true);
    try {
      await updateDoc(doc(firestore, 'tasks', task.id), {
        clientFeedback: {
          rating,
          comment: comment || null,
          createdAt: serverTimestamp(),
        },
        updatedAt: serverTimestamp(),
      });
      onFeedbackSaved?.({ rating, comment });
      toast({ title: '✅ تم حفظ التقييم', description: `تقييم العميل: ${rating}/5 نجوم` });
    } catch (error: any) {
      toast({ variant: 'destructive', title: 'خطأ', description: error.message });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* رسالة واتساب جاهزة */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <MessageSquare className="h-5 w-5 text-green-600" />
            رسالة واتساب للعميل
          </CardTitle>
          <CardDescription>انسخ الرسالة أو افتح واتساب مباشرة</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="p-3 bg-green-50 dark:bg-green-950/30 border border-green-200 dark:border-green-800 rounded-lg text-sm whitespace-pre-line leading-relaxed">
            {waMessage}
          </div>
          <div className="flex gap-2 flex-wrap">
            <Button variant="outline" size="sm" onClick={handleCopy} className="gap-2">
              {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
              {copied ? 'تم النسخ' : 'نسخ الرسالة'}
            </Button>
            {waLink && (
              <Button
                variant="outline"
                size="sm"
                className="gap-2 text-green-700 border-green-300 hover:bg-green-50"
                asChild
              >
                <a href={waLink} target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="h-4 w-4" />
                  فتح واتساب
                </a>
              </Button>
            )}
            {!clientPhone && (
              <p className="text-xs text-muted-foreground">⚠️ لم يتوفر رقم واتساب للعميل</p>
            )}
          </div>
        </CardContent>
      </Card>

      {/* تسجيل التقييم */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Star className="h-5 w-5 text-yellow-500" />
            تقييم العميل
            {hasFeedback && (
              <Badge variant="default" className="bg-green-600 text-xs">تم التقييم</Badge>
            )}
          </CardTitle>
          <CardDescription>
            {isDone ? 'سجّل تقييم العميل بعد التواصل معه' : 'التقييم متاح بعد إتمام المهمة'}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Stars */}
          <div className="flex items-center gap-1">
            {[1, 2, 3, 4, 5].map((star) => (
              <button
                key={star}
                type="button"
                disabled={!isDone}
                onClick={() => setRating(star)}
                onMouseEnter={() => setHover(star)}
                onMouseLeave={() => setHover(0)}
                className="focus:outline-none disabled:opacity-50"
              >
                <Star
                  className={cn(
                    'h-8 w-8 transition-colors',
                    (hover || rating) >= star
                      ? 'fill-yellow-400 text-yellow-400'
                      : 'text-gray-300 dark:text-gray-600',
                  )}
                />
              </button>
            ))}
            {rating > 0 && (
              <span className="text-sm text-muted-foreground mr-2">{rating}/5</span>
            )}
          </div>

          {/* Comment */}
          <Textarea
            placeholder="ملاحظات العميل (اختياري)..."
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            rows={3}
            disabled={!isDone}
          />

          <Button
            onClick={handleSave}
            disabled={!rating || !isDone || saving}
            className="gap-2"
          >
            {saving ? 'جاري الحفظ...' : hasFeedback ? 'تحديث التقييم' : 'حفظ التقييم'}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
