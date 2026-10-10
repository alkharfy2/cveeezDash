'use client';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { X, Plus } from 'lucide-react';
import type { Service, ServiceType, LanguageType, DeliveryTimeType } from '@/lib/types';
import { serviceOwner } from '@/lib/service-routing';

// مرتّبة حسب **مين ينفّذها** عشان اللي بيملا الفورم يشوف على طول هل هيحتاج
// يختار مصمم خارجي ولا لأ. التوجيه نفسه في `src/lib/service-routing.ts`.
const SERVICE_TYPES: ServiceType[] = [
  // شغل المودريتور
  'سيرة ذاتية (ATS)',
  'سيرة ذاتية (Standard)',
  'سيرة ذاتية بنمط Europass',
  'سيرة ذاتية بنمط الخليج',
  'تعديل/تحسين السيرة',
  'بورتفوليو أعمال',
  // شغل مصمم خارجي
  'تحسين بروفايل لينكدإن',
  'لاندنج بيدج',
  'تنسيق وتجهيز 10 مواقع توظيف',
  // باقة مركّبة (الاتنين)
  'وظيفتك علينا',
];

/** بادچ صغير جنب كل نوع يقول مين ينفّذه — بيمنع اختيار المصمم الغلط. */
const OWNER_LABEL: Record<ReturnType<typeof serviceOwner>, string> = {
  moderator: 'المودريتور',
  designer: 'مصمم خارجي',
  both: 'مودريتور + مصمم',
};

const LANGUAGES: LanguageType[] = [
  'عربي',
  'إنجليزي',
  'ثنائي (ع+E)',
  'فرنسي',
  'ألماني',
  'صيني',
  'ياباني',
  'روسي',
  'برتغالي',
];

const DELIVERY_TIMES: DeliveryTimeType[] = [
  '3 ساعات',
  '6 ساعات',
  '12 ساعة',
  '24 ساعة',
  '48 ساعة',
  '72 ساعة',
];

interface ServicesCardProps {
  services: Service[];
  addService: () => void;
  removeService: (index: number) => void;
  updateService: (index: number, field: keyof Service, value: any) => void;
}

export function ServicesCard({ services, addService, removeService, updateService }: ServicesCardProps) {
  return (
    <Card className="border-border bg-surface text-text border shadow-sm rounded-2xl overflow-hidden">
      <CardHeader className="border-b border-success/30 bg-surface">
        <CardTitle className="text-xl sm:text-2xl font-bold text-text flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-primary text-primary-foreground flex items-center justify-center font-bold text-sm">
            <span className="text-primary-foreground text-sm">2️⃣</span>
          </div>
          الخدمات المطلوبة
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex justify-end">
          <Button type="button" variant="outline" onClick={addService}>
            <Plus className="h-4 w-4 me-1" />
            إضافة خدمة
          </Button>
        </div>

        {services.length === 0 && (
          <div className="text-center py-8 text-text-muted">
            لم تتم إضافة خدمات بعد
          </div>
        )}

        <div className="space-y-4">
          {services.map((service, index) => (
            <Card key={index} className="border-border bg-surface text-text relative">
              <button
                type="button"
                onClick={() => removeService(index)}
                className="absolute top-2 end-2 text-danger hover:bg-danger/10 rounded-full p-1"
              >
                <X className="h-4 w-4" />
              </button>
              <CardContent className="pt-6 space-y-3">
                <div>
                  <Label>نوع الخدمة</Label>
                  <Select
                    value={service.type}
                    onValueChange={(v) => updateService(index, 'type', v as ServiceType)}
                  >
                    <SelectTrigger className="bg-surface border-border text-text">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {SERVICE_TYPES.map((type) => (
                        <SelectItem key={type} value={type}>
                          <span className="flex items-center gap-2">
                            {type}
                            <span className="text-[10px] text-text-muted">
                              · {OWNER_LABEL[serviceOwner(type)]}
                            </span>
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <Label>اللغة</Label>
                    <Select
                      value={service.language}
                      onValueChange={(v) => updateService(index, 'language', v as LanguageType)}
                    >
                      <SelectTrigger className="bg-surface border-border text-text">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {LANGUAGES.map((lang) => (
                          <SelectItem key={lang} value={lang}>
                            {lang}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label>وقت التسليم</Label>
                    <Select
                      value={service.deliveryTime}
                      onValueChange={(v) =>
                        updateService(index, 'deliveryTime', v as DeliveryTimeType)
                      }
                    >
                      <SelectTrigger className="bg-surface border-border text-text">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {DELIVERY_TIMES.map((time) => (
                          <SelectItem key={time} value={time}>
                            {time}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div>
                  <Label>ملاحظات (اختياري)</Label>
                  <Textarea className="bg-surface border-border text-text"
                    value={service.notes}
                    onChange={(e) => updateService(index, 'notes', e.target.value)}
                    rows={2}
                    placeholder="أي ملاحظات خاصة بالخدمة..."
                  />
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
