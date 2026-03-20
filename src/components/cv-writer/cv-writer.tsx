'use client';

import { useState, useEffect, useCallback } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import { useToast } from '@/hooks/use-toast';
import { useFirestore } from '@/firebase';
import { doc, updateDoc, getDoc, serverTimestamp } from 'firebase/firestore';
import { Loader2, Sparkles, Save, Copy, Check, AlertTriangle, ShieldAlert, ShieldCheck, Info, FileCheck } from 'lucide-react';
import { checkDataCompleteness, formatMissingFieldsMessage } from '@/lib/data-completeness';
import type { CvWriterOutput } from '@/ai/flows/unified-cv-writer';
import type { AutoQCIssue } from '@/lib/types';

interface CvWriterProps {
  task: any;
  onCvGenerated?: (cv: CvWriterOutput) => void;
  onAutoQcComplete?: (result: { passed: boolean; score: number; issues: AutoQCIssue[] }) => void;
}

export function CvWriter({ task, onCvGenerated, onAutoQcComplete }: CvWriterProps) {
  const { toast } = useToast();
  const firestore = useFirestore();
  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [runningQc, setRunningQc] = useState(false);
  const [qcResult, setQcResult] = useState<{ passed: boolean; score: number; issues: AutoQCIssue[] } | null>(
    task?.autoQcResult ? { passed: task.autoQcResult.passed, score: task.autoQcResult.score, issues: task.autoQcResult.issues } : null
  );

  // Editable CV sections (designer can edit text only)
  const [professionalSummary, setProfessionalSummary] = useState('');
  const [experienceSection, setExperienceSection] = useState('');
  const [educationSection, setEducationSection] = useState('');
  const [skillsSection, setSkillsSection] = useState('');
  const [additionalSections, setAdditionalSections] = useState('');
  const [fullCvText, setFullCvText] = useState('');
  const [hasGenerated, setHasGenerated] = useState(false);
  const [selectedTemplate, setSelectedTemplate] = useState(task?.templateUsed || 'ats');
  const [approvedTemplates, setApprovedTemplates] = useState<string[]>([]);

  // Available CV templates
  const CV_TEMPLATE_OPTIONS = [
    { id: 'ats', name: 'ATS', icon: '📄' },
    { id: 'standard', name: 'قياسي', icon: '📋' },
    { id: 'modern', name: 'حديث', icon: '🎨' },
    { id: 'executive', name: 'تنفيذي', icon: '👔' },
    { id: 'tech', name: 'تقني', icon: '💻' },
  ];

  // Load approved templates
  useEffect(() => {
    const loadApprovals = async () => {
      try {
        const snap = await getDoc(doc(firestore, 'cv-templates', 'approvals'));
        if (snap.exists()) {
          const data = snap.data();
          const approved = Object.entries(data.approved || {})
            .filter(([, v]) => v === true)
            .map(([k]) => k);
          setApprovedTemplates(approved.length > 0 ? approved : CV_TEMPLATE_OPTIONS.map((t) => t.id));
        } else {
          setApprovedTemplates(CV_TEMPLATE_OPTIONS.map((t) => t.id));
        }
      } catch {
        setApprovedTemplates(CV_TEMPLATE_OPTIONS.map((t) => t.id));
      }
    };
    loadApprovals();
  }, [firestore]);

  // Fallback to first approved template if selected one isn't approved
  useEffect(() => {
    if (approvedTemplates.length > 0 && !approvedTemplates.includes(selectedTemplate)) {
      setSelectedTemplate(approvedTemplates[0]);
    }
  }, [approvedTemplates, selectedTemplate]);

  // Data completeness check
  const completeness = checkDataCompleteness(task?.services || [], {
    clientName: task?.clientName,
    clientEmail: task?.clientEmail,
    clientPhone: task?.clientPhone,
    clientJobTitle: task?.clientJobTitle,
    clientExperience: (task?.clientExperience?.trim() || (task?.clientExperienceList && task.clientExperienceList.length > 0)) ? 'filled' : undefined,
    clientEducation: task?.clientEducation,
    clientSkills: (task?.clientSkills?.trim() || (task?.clientSkillsList && task.clientSkillsList.length > 0)) ? 'filled' : undefined,
    clientLinkedIn: task?.clientLinkedIn,
    clientCountry: task?.clientCountry,
  });

  // Load existing generated CV if available
  useEffect(() => {
    if (task?.generatedCV) {
      setProfessionalSummary(task.generatedCV.professionalSummary || '');
      setExperienceSection(task.generatedCV.experienceSection || '');
      setEducationSection(task.generatedCV.educationSection || '');
      setSkillsSection(task.generatedCV.skillsSection || '');
      setAdditionalSections(task.generatedCV.additionalSections || '');
      setFullCvText(task.generatedCV.fullCvText || '');
      setHasGenerated(true);
    }
  }, [task?.generatedCV]);

  const handleGenerate = useCallback(async () => {
    if (!task) return;

    setGenerating(true);
    try {
      const primaryService = task.services?.[0];
      const response = await fetch('/api/generate-cv', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientName: task.clientName,
          clientJobTitle: task.clientJobTitle || '',
          clientEmail: task.clientEmail || '',
          clientPhone: task.clientPhone || '',
          clientAddress: task.clientAddress || '',
          clientEducation: task.clientEducation || '',
          clientExperience: task.clientExperience || '',
          clientSkills: task.clientSkills || '',
          clientLinkedIn: task.clientLinkedIn || '',
          clientCountry: task.clientCountry || '',
          clientBirthYear: task.clientBirthYear || undefined,
          language: primaryService?.language || 'عربي',
          serviceType: primaryService?.type || 'سيرة ذاتية (ATS)',
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'فشل في توليد السيرة الذاتية');
      }

      const result: CvWriterOutput = data.result;
      setProfessionalSummary(result.professionalSummary);
      setExperienceSection(result.experienceSection);
      setEducationSection(result.educationSection);
      setSkillsSection(result.skillsSection);
      setAdditionalSections(result.additionalSections || '');
      setFullCvText(result.fullCvText);
      setHasGenerated(true);

      onCvGenerated?.(result);

      toast({
        title: '✨ تم توليد السيرة الذاتية',
        description: 'يمكنك الآن تعديل النص حسب الحاجة ثم حفظه.',
      });
    } catch (error: any) {
      toast({
        variant: 'destructive',
        title: 'خطأ في التوليد',
        description: error.message,
      });
    } finally {
      setGenerating(false);
    }
  }, [task, toast, onCvGenerated]);

  const handleSave = useCallback(async () => {
    if (!task?.id) return;

    setSaving(true);
    try {
      const generatedCV = {
        professionalSummary,
        experienceSection,
        educationSection,
        skillsSection,
        additionalSections,
        fullCvText,
        generatedAt: new Date().toISOString(),
        lastEditedAt: new Date().toISOString(),
      };

      await updateDoc(doc(firestore, 'tasks', task.id), {
        generatedCV,
        templateUsed: selectedTemplate,
        updatedAt: serverTimestamp(),
      });

      onCvGenerated?.(generatedCV as any);

      toast({
        title: '✅ تم الحفظ',
        description: 'تم حفظ السيرة الذاتية. جاري فحص الجودة التلقائي...',
      });

      // Trigger Auto-QC automatically after save
      triggerAutoQc();
    } catch (error: any) {
      toast({
        variant: 'destructive',
        title: 'فشل الحفظ',
        description: error.message,
      });
    } finally {
      setSaving(false);
    }
  }, [task?.id, firestore, professionalSummary, experienceSection, educationSection, skillsSection, additionalSections, fullCvText, toast, onCvGenerated]);

  const triggerAutoQc = useCallback(async () => {
    if (!task?.id) return;

    setRunningQc(true);
    try {
      const response = await fetch('/api/auto-qc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientName: task.clientName || '',
          clientJobTitle: task.clientJobTitle || '',
          clientEmail: task.clientEmail || '',
          clientPhone: task.clientPhone || '',
          clientEducation: task.clientEducation || '',
          clientExperience: task.clientExperience || '',
          clientSkills: task.clientSkills || '',
          generatedProfessionalSummary: professionalSummary,
          generatedExperience: experienceSection,
          generatedEducation: educationSection,
          generatedSkills: skillsSection,
          generatedFullText: fullCvText,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'فشل فحص الجودة التلقائي');
      }

      const result = data.result as { passed: boolean; score: number; issues: AutoQCIssue[] };
      setQcResult(result);

      // Save Auto-QC result to task document
      await updateDoc(doc(firestore, 'tasks', task.id), {
        autoQcResult: {
          passed: result.passed,
          score: result.score,
          issues: result.issues,
          checkedAt: serverTimestamp(),
        },
        updatedAt: serverTimestamp(),
      });

      onAutoQcComplete?.(result);

      const criticalCount = result.issues.filter((i) => i.severity === 'critical').length;
      toast({
        variant: criticalCount > 0 ? 'destructive' : 'default',
        title: criticalCount > 0 ? '⚠️ فحص الجودة وجد مشاكل' : '✅ فحص الجودة مكتمل',
        description: `النتيجة: ${result.score}/100 — ${result.issues.length} ملاحظة${criticalCount > 0 ? ` (${criticalCount} حرجة)` : ''}`,
      });
    } catch (error: any) {
      console.error('Auto-QC error:', error);
      toast({
        variant: 'destructive',
        title: 'خطأ في فحص الجودة',
        description: error.message,
      });
    } finally {
      setRunningQc(false);
    }
  }, [task, professionalSummary, experienceSection, educationSection, skillsSection, fullCvText, firestore, toast, onAutoQcComplete]);

  const handleCopyAll = useCallback(async () => {
    const allText = [
      professionalSummary,
      experienceSection,
      educationSection,
      skillsSection,
      additionalSections,
    ]
      .filter(Boolean)
      .join('\n\n---\n\n');

    await navigator.clipboard.writeText(allText || fullCvText);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
    toast({ title: 'تم النسخ', description: 'تم نسخ النص للحافظة.' });
  }, [professionalSummary, experienceSection, educationSection, skillsSection, additionalSections, fullCvText, toast]);

  const isDisabled = !completeness.isComplete;

  return (
    <div className="space-y-6">
      {/* Header with Generate + Data Status */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between flex-wrap gap-3">
            <div>
              <CardTitle className="text-lg flex items-center gap-2">
                <Sparkles className="h-5 w-5 text-purple-500" />
                كاتب السيرة الذاتية بالذكاء الاصطناعي
              </CardTitle>
              <CardDescription className="mt-1">
                يسحب بيانات العميل أوتوماتيك ويكتب سيرة ذاتية احترافية
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Badge variant={completeness.isComplete ? 'default' : 'destructive'}>
                اكتمال البيانات: {completeness.score}%
              </Badge>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {/* Data completeness warning */}
          {isDisabled && (
            <div className="mb-4 p-3 bg-amber-50 dark:bg-amber-950 border border-amber-200 dark:border-amber-800 rounded-lg flex items-start gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-500 mt-0.5 shrink-0" />
              <div className="text-sm text-amber-700 dark:text-amber-300">
                <p className="font-medium mb-1">بيانات العميل ناقصة</p>
                <p>{formatMissingFieldsMessage(completeness.missingFields)}</p>
              </div>
            </div>
          )}

          {/* Template selector — only approved templates */}
          <div className="mb-4">
            <p className="text-sm font-medium mb-2 flex items-center gap-1.5">
              <FileCheck className="h-4 w-4 text-blue-500" />
              اختر القالب
            </p>
            <div className="flex gap-2 flex-wrap">
              {CV_TEMPLATE_OPTIONS.filter((t) => approvedTemplates.includes(t.id)).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setSelectedTemplate(t.id)}
                  className={`px-3 py-1.5 rounded-lg text-sm border transition-all ${
                    selectedTemplate === t.id
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-background hover:bg-muted border-border'
                  }`}
                >
                  {t.icon} {t.name}
                </button>
              ))}
            </div>
          </div>

          <div className="flex gap-2 flex-wrap">
            <Button
              onClick={handleGenerate}
              disabled={isDisabled || generating}
              className="gap-2"
            >
              {generating ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              {generating ? 'جاري التوليد...' : hasGenerated ? 'إعادة التوليد' : 'Generate CV'}
            </Button>

            {hasGenerated && (
              <>
                <Button onClick={handleSave} disabled={saving} variant="outline" className="gap-2">
                  {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                  حفظ في التاسك
                </Button>
                <Button onClick={handleCopyAll} variant="outline" className="gap-2">
                  {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                  {copied ? 'تم النسخ' : 'نسخ الكل'}
                </Button>
              </>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Generated CV Sections - Editable */}
      {hasGenerated && (
        <div className="space-y-4">
          <CvSection
            title="الملخص المهني"
            subtitle="Professional Summary"
            value={professionalSummary}
            onChange={setProfessionalSummary}
            rows={4}
          />
          <CvSection
            title="الخبرات العملية"
            subtitle="Work Experience"
            value={experienceSection}
            onChange={setExperienceSection}
            rows={10}
          />
          <CvSection
            title="التعليم"
            subtitle="Education"
            value={educationSection}
            onChange={setEducationSection}
            rows={5}
          />
          <CvSection
            title="المهارات"
            subtitle="Skills"
            value={skillsSection}
            onChange={setSkillsSection}
            rows={5}
          />
          {additionalSections && (
            <CvSection
              title="أقسام إضافية"
              subtitle="Additional Sections"
              value={additionalSections}
              onChange={setAdditionalSections}
              rows={5}
            />
          )}

          <Separator />

          {/* Auto-QC Results — INFORMATIONAL */}
          {runningQc && (
            <Card className="border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950">
              <CardContent className="py-4 flex items-center gap-3">
                <Loader2 className="h-5 w-5 animate-spin text-blue-500" />
                <span className="text-sm text-blue-700 dark:text-blue-300">جاري فحص الجودة التلقائي...</span>
              </CardContent>
            </Card>
          )}

          {qcResult && !runningQc && (
            <AutoQcResultCard result={qcResult} />
          )}

          {/* Full CV Text (combined view) */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">النص الكامل للسيرة الذاتية</CardTitle>
              <CardDescription>نسخة كاملة من السيرة الذاتية يمكن نسخها مباشرة</CardDescription>
            </CardHeader>
            <CardContent>
              <Textarea
                value={fullCvText}
                onChange={(e) => setFullCvText(e.target.value)}
                rows={10}
                className="font-mono text-sm leading-relaxed sm:rows-[15]"
                dir="auto"
              />
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}

// Sub-component for individual CV sections
function CvSection({
  title,
  subtitle,
  value,
  onChange,
  rows = 5,
}: {
  title: string;
  subtitle: string;
  value: string;
  onChange: (v: string) => void;
  rows?: number;
}) {
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">{title}</CardTitle>
        <CardDescription>{subtitle}</CardDescription>
      </CardHeader>
      <CardContent>
        <Textarea
          value={value}
          onChange={(e) => onChange(e.target.value)}
          rows={rows}
          className="leading-relaxed"
          dir="auto"
        />
      </CardContent>
    </Card>
  );
}

// Auto-QC Result display card — INFORMATIONAL ONLY
function AutoQcResultCard({ result }: { result: { passed: boolean; score: number; issues: AutoQCIssue[] } }) {
  const criticalIssues = result.issues.filter((i) => i.severity === 'critical');
  const warningIssues = result.issues.filter((i) => i.severity === 'warning');
  const infoIssues = result.issues.filter((i) => i.severity === 'info');

  return (
    <Card className={`border-2 ${result.passed ? 'border-emerald-200 dark:border-emerald-800' : 'border-amber-200 dark:border-amber-800'}`}>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <CardTitle className="text-base flex items-center gap-2">
            {result.passed ? (
              <ShieldCheck className="h-5 w-5 text-emerald-500" />
            ) : (
              <ShieldAlert className="h-5 w-5 text-amber-500" />
            )}
            فحص الجودة التلقائي (Auto-QC)
          </CardTitle>
          <div className="flex items-center gap-2">
            <Badge variant={result.passed ? 'default' : 'destructive'}>
              {result.score}/100
            </Badge>
            <Badge variant="outline" className="text-xs">
              {result.issues.length} ملاحظة
            </Badge>
          </div>
        </div>
        <p className="text-xs text-muted-foreground mt-1 flex items-center gap-1">
          <Info className="h-3 w-3" />
          تحذيرات الجودة — للمراجعة وليس إلزامي حالياً
        </p>
      </CardHeader>

      {result.issues.length > 0 && (
        <CardContent className="space-y-2">
          {criticalIssues.map((issue, i) => (
            <QcIssueRow key={`c-${i}`} issue={issue} />
          ))}
          {warningIssues.map((issue, i) => (
            <QcIssueRow key={`w-${i}`} issue={issue} />
          ))}
          {infoIssues.map((issue, i) => (
            <QcIssueRow key={`i-${i}`} issue={issue} />
          ))}
        </CardContent>
      )}

      {result.issues.length === 0 && (
        <CardContent>
          <p className="text-sm text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
            <ShieldCheck className="h-4 w-4" />
            لا توجد مشاكل — السيرة الذاتية مطابقة لبيانات العميل
          </p>
        </CardContent>
      )}
    </Card>
  );
}

// Individual QC issue row
function QcIssueRow({ issue }: { issue: AutoQCIssue }) {
  const severityConfig = {
    critical: { bg: 'bg-red-50 dark:bg-red-950 border-red-200 dark:border-red-800', icon: '⚠️', label: 'حرج', textColor: 'text-red-700 dark:text-red-300' },
    warning: { bg: 'bg-amber-50 dark:bg-amber-950 border-amber-200 dark:border-amber-800', icon: '⚡', label: 'تحذير', textColor: 'text-amber-700 dark:text-amber-300' },
    info: { bg: 'bg-blue-50 dark:bg-blue-950 border-blue-200 dark:border-blue-800', icon: 'ℹ️', label: 'ملاحظة', textColor: 'text-blue-700 dark:text-blue-300' },
  };

  const config = severityConfig[issue.severity];

  return (
    <div className={`p-3 rounded-lg border ${config.bg} text-sm`}>
      <div className="flex items-start gap-2">
        <span className="shrink-0">{config.icon}</span>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-1 flex-wrap">
            <span className={`font-medium ${config.textColor}`}>{issue.field}</span>
            <Badge variant="outline" className="text-[10px] px-1.5 py-0">{config.label}</Badge>
          </div>
          <p className={`${config.textColor} leading-relaxed`}>{issue.description}</p>
          {(issue.originalValue || issue.cvValue) && (
            <div className="mt-2 text-xs space-y-1 opacity-80">
              {issue.originalValue && <p>الأصلي: {issue.originalValue}</p>}
              {issue.cvValue && <p>في السيرة: {issue.cvValue}</p>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
