'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ExternalLink, Loader2 } from 'lucide-react';

interface CtaUrlButtonProps {
  onSend: (data: { text: string; buttonText: string; url: string; header?: string; footer?: string }) => Promise<void>;
  disabled?: boolean;
}

export function CtaUrlButton({ onSend, disabled }: CtaUrlButtonProps) {
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [body, setBody] = useState('');
  const [buttonText, setButtonText] = useState('');
  const [url, setUrl] = useState('');

  const isValid = body.trim() && buttonText.trim() && url.trim() &&
    buttonText.length <= 20 && body.length <= 1024;

  const handleSend = async () => {
    if (!isValid) return;
    setSending(true);
    try {
      await onSend({ text: body, buttonText, url });
      setOpen(false);
      setBody('');
      setButtonText('');
      setUrl('');
    } catch { /* ignore */ }
    setSending(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="shrink-0 h-8 w-8 rounded-full text-indigo-500 hover:text-indigo-600 hover:bg-indigo-100 dark:hover:bg-indigo-900/30"
          disabled={disabled}
          title="إرسال رابط بزر"
        >
          <ExternalLink className="h-4 w-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[min(90vw,288px)] p-3" align="start" side="top">
        <p className="text-xs font-medium mb-2">🔗 إرسال رابط بزر CTA</p>
        <div className="space-y-2">
          <div>
            <Label className="text-[10px]">نص الرسالة — {body.length}/1024</Label>
            <Textarea value={body} onChange={e => setBody(e.target.value)} maxLength={1024} rows={2} placeholder="شوف نماذج أعمالنا..." className="text-xs" />
          </div>
          <div>
            <Label className="text-[10px]">نص الزر — {buttonText.length}/20</Label>
            <Input value={buttonText} onChange={e => setButtonText(e.target.value)} maxLength={20} placeholder="فتح الموقع" className="h-7 text-xs" />
          </div>
          <div>
            <Label className="text-[10px]">الرابط (URL)</Label>
            <Input value={url} onChange={e => setUrl(e.target.value)} placeholder="https://cveeez.com/..." className="h-7 text-xs" dir="ltr" />
          </div>
          <Button size="sm" className="w-full" onClick={handleSend} disabled={!isValid || sending}>
            {sending ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : null}
            إرسال
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
