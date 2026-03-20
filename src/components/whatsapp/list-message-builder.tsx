'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from '@/components/ui/dialog';
import { List, Plus, Trash2, Loader2 } from 'lucide-react';

interface Section {
  title: string;
  rows: Array<{ id: string; title: string; description: string }>;
}

const TEMPLATES: Record<string, { header: string; body: string; footer: string; buttonText: string; sections: Section[] }> = {
  services: {
    header: 'خدمات CVeeez',
    body: 'اختر الخدمة اللي محتاجها:',
    footer: 'CVeeez — خبراء السير الذاتية',
    buttonText: 'عرض الخدمات',
    sections: [
      {
        title: 'السير الذاتية',
        rows: [
          { id: 'ats_cv', title: 'سيرة ذاتية ATS', description: '150-300 جنيه' },
          { id: 'standard_cv', title: 'سيرة Standard', description: '100-250 جنيه' },
          { id: 'gulf_cv', title: 'سيرة خليجية', description: '200-400 جنيه' },
          { id: 'europass', title: 'Europass CV', description: '200-350 جنيه' },
        ],
      },
      {
        title: 'خدمات أخرى',
        rows: [
          { id: 'linkedin', title: 'تحسين لينكدإن', description: '200-400 جنيه' },
          { id: 'portfolio', title: 'بورتفوليو', description: '300-500 جنيه' },
          { id: 'apply', title: 'تقديم 1000 وظيفة', description: '400-600 جنيه' },
        ],
      },
    ],
  },
  delivery: {
    header: 'مدة التسليم',
    body: 'اختر سرعة التسليم المناسبة:',
    footer: 'CVeeez',
    buttonText: 'اختر',
    sections: [
      {
        title: 'خيارات التسليم',
        rows: [
          { id: 'normal', title: 'عادي (3-5 أيام)', description: 'بدون رسوم إضافية' },
          { id: 'express', title: 'مستعجل (24 ساعة)', description: '+50% من السعر' },
          { id: 'urgent', title: 'فوري (6 ساعات)', description: '+100% من السعر' },
        ],
      },
    ],
  },
};

interface ListMessageBuilderProps {
  onSend: (data: { header: string; body: string; footer: string; buttonText: string; sections: Section[] }) => Promise<void>;
  disabled?: boolean;
}

export function ListMessageBuilder({ onSend, disabled }: ListMessageBuilderProps) {
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [header, setHeader] = useState('');
  const [body, setBody] = useState('');
  const [footer, setFooter] = useState('');
  const [buttonText, setButtonText] = useState('');
  const [sections, setSections] = useState<Section[]>([{ title: '', rows: [{ id: '', title: '', description: '' }] }]);

  const totalRows = sections.reduce((sum, s) => sum + s.rows.length, 0);

  const loadTemplate = (key: string) => {
    const t = TEMPLATES[key];
    if (!t) return;
    setHeader(t.header);
    setBody(t.body);
    setFooter(t.footer);
    setButtonText(t.buttonText);
    setSections(JSON.parse(JSON.stringify(t.sections)));
  };

  const handleSend = async () => {
    setSending(true);
    try {
      await onSend({ header, body, footer, buttonText, sections });
      setOpen(false);
    } catch { /* ignore */ }
    setSending(false);
  };

  const isValid = header.trim() && body.trim() && buttonText.trim() &&
    buttonText.length <= 20 && header.length <= 60 && footer.length <= 60 &&
    sections.length > 0 && totalRows > 0 && totalRows <= 10 &&
    sections.every(s => s.title.trim() && s.rows.every(r => r.id.trim() && r.title.trim() && r.title.length <= 24));

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="shrink-0 h-8 w-8 rounded-full text-teal-500 hover:text-teal-600 hover:bg-teal-100 dark:hover:bg-teal-900/30"
          disabled={disabled}
          title="إرسال قائمة تفاعلية"
        >
          <List className="h-4 w-4" />
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-lg max-h-[80vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>📋 إرسال قائمة تفاعلية</DialogTitle>
        </DialogHeader>
        <div className="flex gap-2 mb-3">
          <Badge variant="outline" className="cursor-pointer hover:bg-slate-100" onClick={() => loadTemplate('services')}>قائمة الخدمات</Badge>
          <Badge variant="outline" className="cursor-pointer hover:bg-slate-100" onClick={() => loadTemplate('delivery')}>خيارات التسليم</Badge>
        </div>
        <div className="space-y-3">
          <div>
            <Label className="text-xs">العنوان (Header) — {header.length}/60</Label>
            <Input value={header} onChange={e => setHeader(e.target.value)} maxLength={60} placeholder="خدمات CVeeez" />
          </div>
          <div>
            <Label className="text-xs">المحتوى (Body)</Label>
            <Textarea value={body} onChange={e => setBody(e.target.value)} maxLength={4096} rows={2} placeholder="اختر الخدمة..." />
          </div>
          <div>
            <Label className="text-xs">الفوتر — {footer.length}/60</Label>
            <Input value={footer} onChange={e => setFooter(e.target.value)} maxLength={60} placeholder="CVeeez" />
          </div>
          <div>
            <Label className="text-xs">نص الزر — {buttonText.length}/20</Label>
            <Input value={buttonText} onChange={e => setButtonText(e.target.value)} maxLength={20} placeholder="عرض الخدمات" />
          </div>
          <div>
            <div className="flex items-center justify-between mb-1">
              <Label className="text-xs">الأقسام والصفوف ({totalRows}/10 صف)</Label>
              {sections.length < 10 && (
                <Button variant="ghost" size="sm" className="h-6 text-xs" onClick={() => setSections([...sections, { title: '', rows: [{ id: '', title: '', description: '' }] }])}>
                  <Plus className="h-3 w-3 mr-1" /> قسم
                </Button>
              )}
            </div>
            {sections.map((section, si) => (
              <div key={si} className="border rounded-md p-2 mb-2 bg-slate-50 dark:bg-slate-900">
                <div className="flex gap-2 mb-1">
                  <Input
                    value={section.title}
                    onChange={e => { const s = [...sections]; s[si] = { ...s[si], title: e.target.value }; setSections(s); }}
                    placeholder="عنوان القسم"
                    maxLength={24}
                    className="h-7 text-xs"
                  />
                  <Button variant="ghost" size="icon" className="h-7 w-7 text-red-400" onClick={() => setSections(sections.filter((_, i) => i !== si))}>
                    <Trash2 className="h-3 w-3" />
                  </Button>
                </div>
                {section.rows.map((row, ri) => (
                  <div key={ri} className="flex gap-1 mb-1 ml-3">
                    <Input value={row.id} onChange={e => { const s = [...sections]; s[si] = { ...s[si], rows: s[si].rows.map((r, i) => i === ri ? { ...r, id: e.target.value } : r) }; setSections(s); }} placeholder="ID" className="h-6 text-[10px] w-16" />
                    <Input value={row.title} onChange={e => { const s = [...sections]; s[si] = { ...s[si], rows: s[si].rows.map((r, i) => i === ri ? { ...r, title: e.target.value } : r) }; setSections(s); }} placeholder="العنوان (24 حرف)" maxLength={24} className="h-6 text-[10px]" />
                    <Input value={row.description} onChange={e => { const s = [...sections]; s[si] = { ...s[si], rows: s[si].rows.map((r, i) => i === ri ? { ...r, description: e.target.value } : r) }; setSections(s); }} placeholder="الوصف (72 حرف)" maxLength={72} className="h-6 text-[10px]" />
                    <Button variant="ghost" size="icon" className="h-6 w-6 text-red-400 shrink-0" onClick={() => { const s = [...sections]; s[si] = { ...s[si], rows: s[si].rows.filter((_, i) => i !== ri) }; setSections(s); }}>
                      <Trash2 className="h-2.5 w-2.5" />
                    </Button>
                  </div>
                ))}
                {totalRows < 10 && (
                  <Button variant="ghost" size="sm" className="h-5 text-[10px] ml-3" onClick={() => { const s = [...sections]; s[si] = { ...s[si], rows: [...s[si].rows, { id: '', title: '', description: '' }] }; setSections(s); }}>
                    + صف
                  </Button>
                )}
              </div>
            ))}
          </div>
        </div>
        <DialogFooter>
          <Button onClick={handleSend} disabled={!isValid || sending}>
            {sending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
            إرسال القائمة
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
