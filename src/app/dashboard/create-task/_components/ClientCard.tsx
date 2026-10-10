'use client';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { X, Plus, Linkedin, Globe, CalendarDays } from 'lucide-react';
import { WHATSAPP_SOURCES } from '@/lib/constants';
import { ClientSelector } from '@/components/clients/ClientSelector';
import type { Experience, Client } from '@/lib/types';

const MONTHS = [
  '01', '02', '03', '04', '05', '06',
  '07', '08', '09', '10', '11', '12',
];

const YEARS = Array.from({ length: 111 }, (_, i) => (1990 + i).toString());

interface ClientCardProps {
  selectedClient: Client | null;
  handleClientSelected: (client: Client | null) => void;
  clientName: string;
  setClientName: (v: string) => void;
  whatsappSource: string;
  setWhatsappSource: (v: string) => void;
  clientJobTitle: string;
  setClientJobTitle: (v: string) => void;
  clientPhone: string;
  setClientPhone: (v: string) => void;
  clientEmail: string;
  setClientEmail: (v: string) => void;
  clientWhatsapp: string;
  setClientWhatsapp: (v: string) => void;
  clientAddress: string;
  setClientAddress: (v: string) => void;
  clientLinkedIn: string;
  setClientLinkedIn: (v: string) => void;
  clientCountry: string;
  setClientCountry: (v: string) => void;
  clientBirthYear: string;
  setClientBirthYear: (v: string) => void;
  clientEducation: string;
  setClientEducation: (v: string) => void;
  clientSkills: string;
  setClientSkills: (v: string) => void;
  clientSkillsList: string[];
  addSkill: () => void;
  removeSkill: (index: number) => void;
  clientExperience: string;
  setClientExperience: (v: string) => void;
  clientExperienceList: Experience[];
  addExperience: () => void;
  updateExperience: (index: number, field: keyof Experience, value: any) => void;
  removeExperience: (index: number) => void;
  taskDate: string;
  setTaskDate: (v: string) => void;
  loading: boolean;
}

export function ClientCard({
  selectedClient,
  handleClientSelected,
  clientName,
  setClientName,
  whatsappSource,
  setWhatsappSource,
  clientJobTitle,
  setClientJobTitle,
  clientPhone,
  setClientPhone,
  clientEmail,
  setClientEmail,
  clientWhatsapp,
  setClientWhatsapp,
  clientAddress,
  setClientAddress,
  clientLinkedIn,
  setClientLinkedIn,
  clientCountry,
  setClientCountry,
  clientBirthYear,
  setClientBirthYear,
  clientEducation,
  setClientEducation,
  clientSkills,
  setClientSkills,
  clientSkillsList,
  addSkill,
  removeSkill,
  clientExperience,
  setClientExperience,
  clientExperienceList,
  addExperience,
  updateExperience,
  removeExperience,
  taskDate,
  setTaskDate,
  loading,
}: ClientCardProps) {
  return (
    <Card className="border-border bg-surface text-text border shadow-sm rounded-2xl overflow-hidden">
      <CardHeader className="border-b border-info/30 bg-surface">
        <CardTitle className="text-xl sm:text-2xl font-bold text-text flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-primary text-primary-foreground flex items-center justify-center font-bold text-sm">
            <span className="text-primary-foreground text-sm">1️⃣</span>
          </div>
          بيانات العميل
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* بحث العميل */}
        <ClientSelector
          onClientSelected={handleClientSelected}
          selectedClient={selectedClient}
          disabled={loading}
        />

        {/* صف 1 */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 sm:gap-4">
          <div>
            <Label htmlFor="clientName">الاسم الكامل *</Label>
            <Input className="bg-surface border-border text-text"
              id="clientName"
              value={clientName}
              onChange={(e) => setClientName(e.target.value)}
              placeholder="مثال: أحمد محمد"
              required
            />
          </div>
          <div>
            <Label htmlFor="whatsappSource">مصدر واتساب</Label>
            <Select value={whatsappSource} onValueChange={setWhatsappSource}>
              <SelectTrigger className="bg-surface border-border text-text">
                <SelectValue placeholder="اختر المصدر..." />
              </SelectTrigger>
              <SelectContent>
                {WHATSAPP_SOURCES.map((source) => (
                  <SelectItem key={source} value={source}>
                    {source}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {/* صف 2 */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 sm:gap-4">
          <div>
            <Label htmlFor="clientJobTitle">المسمى الوظيفي</Label>
            <Input className="bg-surface border-border text-text"
              id="clientJobTitle"
              value={clientJobTitle}
              onChange={(e) => setClientJobTitle(e.target.value)}
              placeholder="مثال: مهندس برمجيات"
            />
          </div>
          <div>
            <Label htmlFor="clientPhone">رقم التليفون *</Label>
            <Input className="bg-surface border-border text-text"
              id="clientPhone"
              value={clientPhone}
              onChange={(e) => setClientPhone(e.target.value)}
              placeholder="01XXXXXXXXX"
              required
            />
          </div>
        </div>

        {/* صف 3 */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 sm:gap-4">
          <div>
            <Label htmlFor="clientEmail">البريد الإلكتروني</Label>
            <Input className="bg-surface border-border text-text"
              id="clientEmail"
              type="email"
              value={clientEmail}
              onChange={(e) => setClientEmail(e.target.value)}
              placeholder="example@domain.com"
            />
          </div>
          <div>
            <Label htmlFor="clientWhatsapp">رقم الواتساب</Label>
            <Input className="bg-surface border-border text-text"
              id="clientWhatsapp"
              value={clientWhatsapp}
              onChange={(e) => setClientWhatsapp(e.target.value)}
              placeholder="01XXXXXXXXX"
            />
          </div>
        </div>

        {/* صف 4 */}
        <div>
          <Label htmlFor="clientAddress">العنوان</Label>
          <Input className="bg-surface border-border text-text"
            id="clientAddress"
            value={clientAddress}
            onChange={(e) => setClientAddress(e.target.value)}
            placeholder="المدينة، الحي..."
          />
        </div>

        {/* صف جديد: حقول إضافية للعميل */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 sm:gap-4">
          <div>
            <Label htmlFor="clientLinkedIn" className="flex items-center gap-2">
              <Linkedin className="h-4 w-4 text-info" />
              رابط LinkedIn
            </Label>
            <Input className="bg-surface border-border text-text"
              id="clientLinkedIn"
              value={clientLinkedIn}
              onChange={(e) => setClientLinkedIn(e.target.value)}
              placeholder="https://linkedin.com/in/..."
            />
          </div>
          <div>
            <Label htmlFor="clientCountry" className="flex items-center gap-2">
              <Globe className="h-4 w-4 text-success" />
              البلد
            </Label>
            <Input className="bg-surface border-border text-text"
              id="clientCountry"
              value={clientCountry}
              onChange={(e) => setClientCountry(e.target.value)}
              placeholder="مثال: مصر، السعودية..."
            />
          </div>
          <div>
            <Label htmlFor="clientBirthYear" className="flex items-center gap-2">
              <CalendarDays className="h-4 w-4 text-warning" />
              سنة الميلاد
            </Label>
            <Input className="bg-surface border-border text-text"
              id="clientBirthYear"
              type="number"
              value={clientBirthYear}
              onChange={(e) => setClientBirthYear(e.target.value)}
              placeholder="مثال: 1990"
              min="1950"
              max="2010"
            />
          </div>
        </div>

        {/* صف 5 */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 sm:gap-4">
          <div>
            <Label htmlFor="clientEducation">التعليم</Label>
            <Input className="bg-surface border-border text-text"
              id="clientEducation"
              value={clientEducation}
              onChange={(e) => setClientEducation(e.target.value)}
              placeholder="مثال: بكالوريوس هندسة"
            />
          </div>
          <div>
            <Label htmlFor="clientSkills">المهارات (نص حر)</Label>
            <Input className="bg-surface border-border text-text"
              id="clientSkills"
              value={clientSkills}
              onChange={(e) => setClientSkills(e.target.value)}
              placeholder="Python, React, etc..."
            />
          </div>
        </div>

        {/* المهارات المنظمة */}
        <div>
          <div className="flex items-center justify-between mb-2">
            <Label>المهارات المنظمة</Label>
            <Button type="button" variant="outline" size="sm" onClick={addSkill}>
              <Plus className="h-4 w-4 me-1" />
              إضافة مهارة
            </Button>
          </div>
          <div className="flex flex-wrap gap-2">
            {clientSkillsList.map((skill, index) => (
              <Badge key={index} variant="secondary" className="gap-1">
                {skill}
                <X
                  className="h-3 w-3 cursor-pointer hover:text-danger"
                  onClick={() => removeSkill(index)}
                />
              </Badge>
            ))}
          </div>
        </div>

        {/* الخبرات (نص حر) */}
        <div>
          <Label htmlFor="clientExperience">الخبرات (نص حر)</Label>
          <Textarea className="bg-surface border-border text-text"
            id="clientExperience"
            value={clientExperience}
            onChange={(e) => setClientExperience(e.target.value)}
            placeholder="اكتب ملخص الخبرات..."
            rows={3}
          />
        </div>

        {/* الخبرات التفصيلية */}
        <div>
          <div className="flex items-center justify-between mb-3">
            <Label>الخبرات التفصيلية</Label>
            <Button type="button" variant="outline" size="sm" onClick={addExperience}>
              <Plus className="h-4 w-4 me-1" />
              إضافة خبرة
            </Button>
          </div>
          <div className="space-y-4">
            {clientExperienceList.map((exp, index) => (
              <Card key={index} className="border-border bg-surface text-text relative">
                <button
                  type="button"
                  onClick={() => removeExperience(index)}
                  className="absolute top-2 end-2 text-danger hover:bg-danger/10 rounded-full p-1"
                >
                  <X className="h-4 w-4" />
                </button>
                <CardContent className="pt-6 space-y-3">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <Input className="bg-surface border-border text-text"
                      placeholder="اسم الشركة"
                      value={exp.companyName}
                      onChange={(e) =>
                        updateExperience(index, 'companyName', e.target.value)
                      }
                    />
                    <Input className="bg-surface border-border text-text"
                      placeholder="المسمى الوظيفي"
                      value={exp.jobTitle}
                      onChange={(e) => updateExperience(index, 'jobTitle', e.target.value)}
                    />
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-2 md:grid-cols-4 gap-2 sm:gap-3">
                    <Select
                      value={exp.startMonth}
                      onValueChange={(v) => updateExperience(index, 'startMonth', v)}
                    >
                      <SelectTrigger className="bg-surface border-border text-text">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {MONTHS.map((m) => (
                          <SelectItem key={m} value={m}>
                            {m}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Select
                      value={exp.startYear}
                      onValueChange={(v) => updateExperience(index, 'startYear', v)}
                    >
                      <SelectTrigger className="bg-surface border-border text-text">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {YEARS.map((y) => (
                          <SelectItem key={y} value={y}>
                            {y}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <div className="flex items-center gap-2 col-span-2">
                      <input
                        type="checkbox"
                        id={`current-${index}`}
                        checked={exp.isCurrent}
                        onChange={(e) =>
                          updateExperience(index, 'isCurrent', e.target.checked)
                        }
                        className="rounded"
                      />
                      <label htmlFor={`current-${index}`} className="text-sm">
                        حالياً
                      </label>
                    </div>
                  </div>
                  {!exp.isCurrent && (
                    <div className="grid grid-cols-2 gap-2">
                      <Select
                        value={exp.endMonth || '01'}
                        onValueChange={(v) => updateExperience(index, 'endMonth', v)}
                      >
                        <SelectTrigger className="bg-surface border-border text-text">
                          <SelectValue placeholder="شهر النهاية" />
                        </SelectTrigger>
                        <SelectContent>
                          {MONTHS.map((m) => (
                            <SelectItem key={m} value={m}>
                              {m}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Select
                        value={exp.endYear || '2024'}
                        onValueChange={(v) => updateExperience(index, 'endYear', v)}
                      >
                        <SelectTrigger className="bg-surface border-border text-text">
                          <SelectValue placeholder="سنة النهاية" />
                        </SelectTrigger>
                        <SelectContent>
                          {YEARS.map((y) => (
                            <SelectItem key={y} value={y}>
                              {y}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                  <Textarea className="bg-surface border-border text-text"
                    placeholder="ملاحظات"
                    value={exp.notes}
                    onChange={(e) => updateExperience(index, 'notes', e.target.value)}
                    rows={2}
                  />
                </CardContent>
              </Card>
            ))}
          </div>
        </div>

        {/* تاريخ المهمة */}
        <div>
          <Label htmlFor="taskDate">تاريخ المهمة</Label>
          <Input className="bg-surface border-border text-text"
            id="taskDate"
            type="date"
            value={taskDate}
            onChange={(e) => setTaskDate(e.target.value)}
          />
        </div>
      </CardContent>
    </Card>
  );
}
