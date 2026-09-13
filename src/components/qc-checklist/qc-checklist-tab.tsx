'use client';

import { useState, useMemo } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import {
  Loader2, ShieldCheck, AlertTriangle, CheckCircle2, Info, ShieldAlert,
  ChevronLeft, ChevronRight, FileText, ImageIcon, Download, Monitor,
  Smartphone, ExternalLink, ZoomIn, ZoomOut, RotateCw, Bot, Sparkles,
  Eye, Type, Search, Save, MessageSquare,
} from 'lucide-react';
import { useQCChecklist, QC_CHECKLIST_ITEMS } from '@/hooks/use-qc-checklist';
import { useIsMobile } from '@/hooks/use-mobile';
import { useToast } from '@/hooks/use-toast';
import { useFirestore } from '@/firebase';
import { doc, updateDoc, serverTimestamp, Timestamp } from 'firebase/firestore';
import type { TaskQCChecklist, AutoQCIssue, VisualQcResult } from '@/lib/types';
import { apiFetch } from '@/lib/api-client';

interface QCChecklistTabProps {
  task: any;
  user: any;
  onChecklistUpdate: (checklist: TaskQCChecklist) => void;
  onVisualQcResultsUpdate?: (results: { [fileName: string]: VisualQcResult }) => void;
}

const CATEGORY_INFO: Record<string, { label: string; icon: React.ReactNode; color: string }> = {
  data: { label: 'مطابقة البيانات', icon: <ShieldCheck className="h-4 w-4" />, color: 'text-blue-600 dark:text-blue-400' },
  ai: { label: 'مراجعة الـ AI', icon: <AlertTriangle className="h-4 w-4" />, color: 'text-amber-600 dark:text-amber-400' },
  design: { label: 'التصميم والتنسيق', icon: <CheckCircle2 className="h-4 w-4" />, color: 'text-emerald-600 dark:text-emerald-400' },
  ats: { label: 'توافق ATS', icon: <Info className="h-4 w-4" />, color: 'text-purple-600 dark:text-purple-400' },
};

function getFileType(url: string): 'pdf' | 'image' {
  const lower = url.toLowerCase();
  if (lower.includes('.pdf') || lower.includes('pdf')) return 'pdf';
  return 'image';
}

export function QCChecklistTab({ task, user, onChecklistUpdate, onVisualQcResultsUpdate }: QCChecklistTabProps) {
  const isMobile = useIsMobile();
  const { toast } = useToast();
  const firestore = useFirestore();
  const [activeFileIndex, setActiveFileIndex] = useState(0);
  const [zoom, setZoom] = useState(100);
  const [rotation, setRotation] = useState(0);
  const [visualQcLoading, setVisualQcLoading] = useState(false);

  // Per-file QC results map (with backward compat for old single result)
  const [visualQcResults, setVisualQcResults] = useState<{ [fileName: string]: VisualQcResult }>(() => {
    if (task.visualQcResults) return task.visualQcResults;
    // Migrate old single result
    if (task.visualQcResult?.analyzedFileName) {
      return { [task.visualQcResult.analyzedFileName]: task.visualQcResult };
    }
    if (task.visualQcResult) {
      return { 'ملف التسليم 1': task.visualQcResult };
    }
    return {};
  });
  const [qcNotes, setQcNotes] = useState('');
  const [savingNotes, setSavingNotes] = useState(false);

  // الأدوار اللي تقدر تعمل فحص AI
  const canRunQc = ['admin', 'team_leader', 'designer_manager', 'moderator_manager', 'designer', 'moderator'].includes(user?.role || '');

  const qcChecklist: TaskQCChecklist | undefined = task.qcChecklist;
  const { canEdit, saving, toggleItem } = useQCChecklist({
    taskId: task.id,
    userId: user?.uid || '',
    userRole: user?.role || '',
    taskDesignerId: task.designerId,
  });

  // جمع كل ملفات التسليم (delivery + CV files)
  const deliveryFiles = useMemo(() => {
    const files: { url: string; name: string; type: 'pdf' | 'image' }[] = [];
    if (task.deliveryUrls?.length) {
      task.deliveryUrls.forEach((url: string, i: number) => {
        files.push({ url, name: `ملف التسليم ${i + 1}`, type: getFileType(url) });
      });
    }
    if (task.cvUrls?.length) {
      task.cvUrls.forEach((url: string, i: number) => {
        files.push({ url, name: `سيرة ذاتية AI ${i + 1}`, type: getFileType(url) });
      });
    }
    return files;
  }, [task.deliveryUrls, task.cvUrls]);

  const currentFile = deliveryFiles[activeFileIndex];
  // Get the QC result for the currently selected file
  const currentFileName = currentFile?.name || '';
  const currentFileResult = visualQcResults[currentFileName] || null;

  // Sync qcNotes when file changes
  const handleFileChange = (index: number) => {
    setActiveFileIndex(index);
    setZoom(100);
    setRotation(0);
    const fileName = deliveryFiles[index]?.name || '';
    setQcNotes(visualQcResults[fileName]?.qcNotes || '');
  };

  // Count how many files have been checked
  const checkedFilesCount = Object.keys(visualQcResults).length;

  const checkedCount = qcChecklist?.items
    ? Object.values(qcChecklist.items).filter((i) => i.checked).length
    : 0;
  const progress = Math.round((checkedCount / QC_CHECKLIST_ITEMS.length) * 100);

  const handleToggle = async (itemId: string) => {
    const updated = await toggleItem(itemId, qcChecklist);
    onChecklistUpdate(updated);
  };

  const groupedItems = QC_CHECKLIST_ITEMS.reduce(
    (acc, item) => {
      if (!acc[item.category]) acc[item.category] = [];
      acc[item.category].push(item);
      return acc;
    },
    {} as Record<string, typeof QC_CHECKLIST_ITEMS[number][]>
  );

  // Run Visual QC via AI
  const handleVisualQc = async () => {
    if (!deliveryFiles.length) {
      toast({ title: 'لا توجد ملفات تسليم', description: 'يجب رفع ملف تسليم أولاً قبل الفحص', variant: 'destructive' });
      return;
    }

    setVisualQcLoading(true);
    try {
      const file = deliveryFiles[activeFileIndex]; // Analyze the currently selected file
      const res = await apiFetch('/api/visual-qc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileUrl: file.url,
          fileType: file.type,
          clientName: task.clientName || task.name || '',
          clientJobTitle: task.clientJobTitle || task.jobTitle || '',
          clientEmail: task.clientEmail || task.email || '',
          clientPhone: task.clientPhone || task.phone || '',
        }),
      });

      const data = await res.json();

      if (data.error) {
        throw new Error(data.error);
      }

      // Save to Firestore — per file
      const resultWithMeta: VisualQcResult = {
        ...data.result,
        checkedAt: Timestamp.now(),
        checkedBy: user?.uid || '',
        analyzedFileName: file.name,
        qcNotes: '',
      };

      const updatedResults = { ...visualQcResults, [file.name]: resultWithMeta };

      await updateDoc(doc(firestore, 'tasks', task.id), {
        visualQcResults: updatedResults,
        updatedAt: serverTimestamp(),
      });

      setVisualQcResults(updatedResults);
      onVisualQcResultsUpdate?.(updatedResults);
      toast({ title: `تم فحص "${file.name}" وحفظه ✅`, description: `النتيجة: ${data.result.overallScore}/100` });
    } catch (err) {
      console.error('Visual QC error:', err);
      toast({ title: 'خطأ في فحص الجودة', description: err instanceof Error ? err.message : 'حدث خطأ غير متوقع', variant: 'destructive' });
    } finally {
      setVisualQcLoading(false);
    }
  };

  // Save QC notes to Firestore — per file
  const handleSaveNotes = async () => {
    if (!currentFileResult || !currentFileName) return;
    setSavingNotes(true);
    try {
      const updatedResults = {
        ...visualQcResults,
        [currentFileName]: { ...currentFileResult, qcNotes },
      };
      await updateDoc(doc(firestore, 'tasks', task.id), {
        [`visualQcResults.${currentFileName}.qcNotes`]: qcNotes,
        updatedAt: serverTimestamp(),
      });
      setVisualQcResults(updatedResults);
      onVisualQcResultsUpdate?.(updatedResults);
      toast({ title: 'تم حفظ الملاحظات ✅' });
    } catch (err) {
      toast({ title: 'خطأ في حفظ الملاحظات', variant: 'destructive' });
    } finally {
      setSavingNotes(false);
    }
  };

  // Mobile: show restriction message
  if (isMobile) {
    return (
      <div className="flex flex-col items-center justify-center py-16 px-4 text-center">
        <div className="w-20 h-20 rounded-full bg-slate-100 dark:bg-slate-800 flex items-center justify-center mb-6">
          <Monitor className="h-10 w-10 text-slate-400" />
        </div>
        <h3 className="text-lg font-semibold text-slate-700 dark:text-slate-300 mb-2">
          غير متاح على الموبايل
        </h3>
        <p className="text-sm text-slate-500 dark:text-slate-400 max-w-sm">
          صفحة فحص الجودة تحتاج شاشة كبيرة لعرض الملفات والتشيك ليست بجانب بعض.
          يرجى فتح هذه الصفحة من الكمبيوتر.
        </p>
        <div className="mt-6 flex items-center gap-2 text-xs text-slate-400">
          <Smartphone className="h-4 w-4" />
          <span>←</span>
          <Monitor className="h-4 w-4" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Auto-QC Result Banner */}
      {task.autoQcResult && (
        <AutoQcBanner autoQcResult={task.autoQcResult} />
      )}

      {/* Split View: File Preview (right) + Checklist (left) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4" style={{ minHeight: '75vh' }}>

        {/* Right Panel — File Preview */}
        <div className="lg:col-span-7 flex flex-col">
          <Card className="flex-1 bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 shadow-lg flex flex-col overflow-hidden">
            {/* File Navigation Header */}
            <CardHeader className="pb-2 border-b border-slate-200 dark:border-slate-700 shrink-0">
              <div className="flex items-center justify-between">
                <CardTitle className="text-sm flex items-center gap-2">
                  <FileText className="h-4 w-4 text-teal-600" />
                  الملفات المُسلَّمة
                  {deliveryFiles.length > 0 && (
                    <Badge variant="secondary" className="text-xs">
                      {activeFileIndex + 1}/{deliveryFiles.length}
                    </Badge>
                  )}
                </CardTitle>
                {currentFile && (
                  <div className="flex items-center gap-1">
                    {/* Zoom Controls */}
                    <Button
                      variant="ghost" size="icon" className="h-7 w-7"
                      onClick={() => setZoom(z => Math.max(50, z - 25))}
                      title="تصغير"
                    >
                      <ZoomOut className="h-3.5 w-3.5" />
                    </Button>
                    <span className="text-xs text-slate-500 min-w-[35px] text-center">{zoom}%</span>
                    <Button
                      variant="ghost" size="icon" className="h-7 w-7"
                      onClick={() => setZoom(z => Math.min(200, z + 25))}
                      title="تكبير"
                    >
                      <ZoomIn className="h-3.5 w-3.5" />
                    </Button>
                    {currentFile.type === 'image' && (
                      <Button
                        variant="ghost" size="icon" className="h-7 w-7"
                        onClick={() => setRotation(r => (r + 90) % 360)}
                        title="تدوير"
                      >
                        <RotateCw className="h-3.5 w-3.5" />
                      </Button>
                    )}
                    <div className="w-px h-5 bg-slate-200 dark:bg-slate-700 mx-1" />
                    <a
                      href={currentFile.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center justify-center h-7 w-7 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                      title="فتح في نافذة جديدة"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                    <a
                      href={currentFile.url}
                      download
                      className="inline-flex items-center justify-center h-7 w-7 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                      title="تحميل"
                    >
                      <Download className="h-3.5 w-3.5" />
                    </a>
                  </div>
                )}
              </div>

              {/* File tabs */}
              {deliveryFiles.length > 1 && (
                <div className="flex items-center gap-1.5 mt-2 overflow-x-auto pb-1">
                  {deliveryFiles.map((file, i) => {
                    const hasResult = !!visualQcResults[file.name];
                    const filePassed = visualQcResults[file.name]?.passed;
                    return (
                      <button
                        key={i}
                        onClick={() => { handleFileChange(i); setZoom(100); setRotation(0); }}
                        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs whitespace-nowrap transition-all border ${
                          i === activeFileIndex
                            ? 'bg-teal-50 dark:bg-teal-900/30 border-teal-300 dark:border-teal-700 text-teal-700 dark:text-teal-300 font-medium'
                            : 'bg-slate-50 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        {file.type === 'pdf' ? <FileText className="h-3 w-3" /> : <ImageIcon className="h-3 w-3" />}
                        {file.name}
                        {hasResult && (
                          <span className={`inline-block w-2 h-2 rounded-full ${filePassed ? 'bg-emerald-500' : 'bg-red-500'}`} />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </CardHeader>

            {/* File Content */}
            <CardContent className="flex-1 p-0 relative overflow-hidden">
              {deliveryFiles.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-full py-16 text-center">
                  <div className="w-16 h-16 rounded-full bg-slate-100 dark:bg-slate-800 flex items-center justify-center mb-4">
                    <FileText className="h-8 w-8 text-slate-400" />
                  </div>
                  <p className="text-sm text-slate-500 dark:text-slate-400">
                    لا توجد ملفات مُسلَّمة بعد
                  </p>
                  <p className="text-xs text-slate-400 dark:text-slate-500 mt-1">
                    سيتم عرض الملفات هنا عند تسليمها من المصمم
                  </p>
                </div>
              ) : currentFile ? (
                <div className="w-full h-full" style={{ minHeight: '60vh' }}>
                  {currentFile.type === 'pdf' ? (
                    <iframe
                      src={`https://docs.google.com/viewer?url=${encodeURIComponent(currentFile.url)}&embedded=true`}
                      className="w-full h-full border-0"
                      style={{ minHeight: '60vh', transform: `scale(${zoom / 100})`, transformOrigin: 'top center' }}
                      title={currentFile.name}
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center bg-slate-50 dark:bg-slate-950 overflow-auto p-4">
                      <img
                        src={currentFile.url}
                        alt={currentFile.name}
                        className="max-w-full object-contain transition-transform duration-200"
                        style={{
                          transform: `scale(${zoom / 100}) rotate(${rotation}deg)`,
                          maxHeight: '70vh',
                        }}
                      />
                    </div>
                  )}
                </div>
              ) : null}

              {/* Navigation arrows */}
              {deliveryFiles.length > 1 && (
                <>
                  <button
                    onClick={() => { setActiveFileIndex(i => i > 0 ? i - 1 : deliveryFiles.length - 1); setZoom(100); setRotation(0); }}
                    className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-black/40 hover:bg-black/60 text-white flex items-center justify-center transition-colors"
                    title="السابق"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                  <button
                    onClick={() => { setActiveFileIndex(i => i < deliveryFiles.length - 1 ? i + 1 : 0); setZoom(100); setRotation(0); }}
                    className="absolute left-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-black/40 hover:bg-black/60 text-white flex items-center justify-center transition-colors"
                    title="التالي"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                </>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Left Panel — QC Checklist */}
        <div className="lg:col-span-5 flex flex-col">
          <div className="flex-1 overflow-y-auto space-y-4 pl-1" style={{ maxHeight: '75vh' }}>
            {/* Progress Card */}
            <Card className="bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 shadow-lg">
              <CardHeader className="pb-2 pt-4">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-base flex items-center gap-2">
                    <ShieldCheck className="h-5 w-5 text-emerald-600" />
                    فحص الجودة
                  </CardTitle>
                  <Badge
                    className={`px-2.5 py-0.5 text-xs ${
                      qcChecklist?.isComplete
                        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400'
                        : 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400'
                    }`}
                  >
                    {checkedCount}/{QC_CHECKLIST_ITEMS.length}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="pb-3">
                <div className="space-y-1.5">
                  <div className="flex justify-between text-xs text-slate-500 dark:text-slate-400">
                    <span>التقدم</span>
                    <span>{progress}%</span>
                  </div>
                  <Progress value={progress} className="h-2" />
                  {!canEdit && (
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                      ⚠️ فحص الجودة مسموح فقط للمدير والتيم ليدر ومدير المصممين ومدير المودريتور
                    </p>
                  )}
                  {qcChecklist?.isComplete && (
                    <p className="text-xs text-emerald-600 dark:text-emerald-400 mt-1 flex items-center gap-1">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      فحص الجودة مكتمل — يمكن تحويل التاسك لحالة &quot;مكتمل&quot;
                    </p>
                  )}
                </div>
              </CardContent>
            </Card>

            {/* AI Visual QC Button & Results */}
            <Card className="bg-gradient-to-br from-violet-50 to-indigo-50 dark:from-violet-950/30 dark:to-indigo-950/30 border-violet-200 dark:border-violet-800 shadow-lg">
              <CardContent className="py-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="h-8 w-8 rounded-lg bg-violet-100 dark:bg-violet-900/50 flex items-center justify-center shrink-0">
                      <Bot className="h-4.5 w-4.5 text-violet-600 dark:text-violet-400" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-violet-800 dark:text-violet-300">فحص AI بصري</p>
                      <p className="text-[10px] text-violet-600/70 dark:text-violet-400/60 truncate">
                        {currentFileResult?.analyzedFileName ? `آخر فحص: ${currentFileResult.analyzedFileName}` : 'تحليل تلقائي للتصميم والبيانات والـ ATS'}
                      </p>
                    </div>
                  </div>
                  {canRunQc ? (
                    <Button
                      size="sm"
                      onClick={handleVisualQc}
                      disabled={visualQcLoading || !deliveryFiles.length}
                      className="bg-violet-600 hover:bg-violet-700 text-white shrink-0 gap-1.5 text-xs"
                    >
                      {visualQcLoading ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          جاري الفحص...
                        </>
                      ) : currentFileResult ? (
                        <>
                          <Sparkles className="h-3.5 w-3.5" />
                          إعادة الفحص
                        </>
                      ) : (
                        <>
                          <Sparkles className="h-3.5 w-3.5" />
                          ابدأ الفحص
                        </>
                      )}
                    </Button>
                  ) : currentFileResult ? (
                    <Badge className="bg-violet-100 text-violet-700 dark:bg-violet-900/30 dark:text-violet-400 text-xs">
                      تم الفحص
                    </Badge>
                  ) : (
                    <Badge variant="outline" className="text-xs text-slate-500">
                      لم يتم الفحص بعد
                    </Badge>
                  )}
                </div>
              </CardContent>
            </Card>

            {/* Visual QC Results */}
            {currentFileResult && (
              <VisualQcBanner result={currentFileResult} />
            )}

            {/* QC Notes — editable by admins, visible to all */}
            {currentFileResult && (
              <Card className="bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 shadow-lg">
                <CardHeader className="pb-2 pt-3">
                  <CardTitle className="text-sm flex items-center gap-2 text-slate-700 dark:text-slate-300">
                    <MessageSquare className="h-4 w-4 text-violet-500" />
                    ملاحظات فحص الجودة
                  </CardTitle>
                </CardHeader>
                <CardContent className="pb-3">
                  {canRunQc ? (
                    <div className="space-y-2">
                      <Textarea
                        value={qcNotes}
                        onChange={(e) => setQcNotes(e.target.value)}
                        placeholder="أضف ملاحظات أو تعليقات على نتيجة الفحص..."
                        className="text-xs min-h-[60px] resize-none"
                        dir="rtl"
                      />
                      <Button
                        size="sm"
                        onClick={handleSaveNotes}
                        disabled={savingNotes || qcNotes === (currentFileResult?.qcNotes || '')}
                        variant="outline"
                        className="gap-1.5 text-xs"
                      >
                        {savingNotes ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
                        حفظ الملاحظات
                      </Button>
                    </div>
                  ) : qcNotes ? (
                    <p className="text-xs text-slate-600 dark:text-slate-400 whitespace-pre-wrap" dir="rtl">{qcNotes}</p>
                  ) : (
                    <p className="text-xs text-slate-400 dark:text-slate-500">لا توجد ملاحظات</p>
                  )}
                </CardContent>
              </Card>
            )}

            {/* Checklist Items grouped by category */}
            {Object.entries(groupedItems).map(([category, items]) => {
              const catInfo = CATEGORY_INFO[category];
              return (
                <Card
                  key={category}
                  className="bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 shadow-lg"
                >
                  <CardHeader className="pb-2 pt-3">
                    <CardTitle className={`text-sm flex items-center gap-2 ${catInfo?.color || ''}`}>
                      {catInfo?.icon}
                      {catInfo?.label || category}
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-2 pb-3">
                    {items.map((item) => {
                      const isChecked = qcChecklist?.items?.[item.id]?.checked || false;
                      return (
                        <div
                          key={item.id}
                          className={`flex items-start gap-2.5 p-2.5 rounded-lg border transition-all ${
                            isChecked
                              ? 'bg-emerald-50 dark:bg-emerald-900/10 border-emerald-200 dark:border-emerald-800'
                              : 'bg-slate-50 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700'
                          }`}
                        >
                          <Checkbox
                            id={item.id}
                            checked={isChecked}
                            disabled={!canEdit || saving}
                            onCheckedChange={() => handleToggle(item.id)}
                            className="mt-0.5"
                          />
                          <label
                            htmlFor={item.id}
                            className={`text-xs leading-relaxed cursor-pointer select-none flex-1 ${
                              isChecked
                                ? 'text-emerald-700 dark:text-emerald-300 line-through opacity-80'
                                : 'text-slate-700 dark:text-slate-300'
                            }`}
                          >
                            {item.label}
                          </label>
                          {saving && (
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-400 shrink-0" />
                          )}
                        </div>
                      );
                    })}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

// Auto-QC Summary Banner — INFORMATIONAL ONLY
function AutoQcBanner({ autoQcResult }: { autoQcResult: { passed: boolean; score: number; issues: AutoQCIssue[]; checkedAt?: any } }) {
  const criticalCount = autoQcResult.issues.filter((i) => i.severity === 'critical').length;
  const warningCount = autoQcResult.issues.filter((i) => i.severity === 'warning').length;
  const infoCount = autoQcResult.issues.filter((i) => i.severity === 'info').length;

  const hasCritical = criticalCount > 0;
  const borderColor = hasCritical
    ? 'border-red-300 dark:border-red-700'
    : autoQcResult.passed
    ? 'border-emerald-300 dark:border-emerald-700'
    : 'border-amber-300 dark:border-amber-700';

  const bgColor = hasCritical
    ? 'bg-red-50 dark:bg-red-950'
    : autoQcResult.passed
    ? 'bg-emerald-50 dark:bg-emerald-950'
    : 'bg-amber-50 dark:bg-amber-950';

  return (
    <Card className={`border-2 ${borderColor} ${bgColor}`}>
      <CardContent className="py-4">
        <div className="flex items-start gap-3">
          {hasCritical ? (
            <ShieldAlert className="h-6 w-6 text-red-500 shrink-0 mt-0.5" />
          ) : autoQcResult.passed ? (
            <ShieldCheck className="h-6 w-6 text-emerald-500 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="h-6 w-6 text-amber-500 shrink-0 mt-0.5" />
          )}
          <div className="flex-1">
            <div className="flex items-center gap-2 flex-wrap mb-1">
              <span className="font-semibold text-sm">
                فحص الجودة التلقائي (Auto-QC): {autoQcResult.score}/100
              </span>
              <Badge variant={autoQcResult.passed ? 'default' : 'destructive'} className="text-xs">
                {autoQcResult.passed ? 'ناجح' : 'يحتاج مراجعة'}
              </Badge>
            </div>

            <p className="text-xs text-muted-foreground flex items-center gap-1 mb-2">
              <Info className="h-3 w-3" />
              تحذيرات الجودة — للمراجعة وليس إلزامي حالياً
            </p>

            {autoQcResult.issues.length > 0 ? (
              <div className="flex gap-3 text-xs flex-wrap">
                {criticalCount > 0 && (
                  <span className="text-red-600 dark:text-red-400">⚠️ {criticalCount} حرج</span>
                )}
                {warningCount > 0 && (
                  <span className="text-amber-600 dark:text-amber-400">⚡ {warningCount} تحذير</span>
                )}
                {infoCount > 0 && (
                  <span className="text-blue-600 dark:text-blue-400">ℹ️ {infoCount} ملاحظة</span>
                )}
              </div>
            ) : (
              <p className="text-xs text-emerald-600 dark:text-emerald-400">
                لا توجد مشاكل — السيرة الذاتية مطابقة لبيانات العميل ✓
              </p>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

// Visual QC Results Banner — shows AI analysis of the PDF/image
function VisualQcBanner({ result }: { result: VisualQcResult }) {
  const [expanded, setExpanded] = useState(false);

  const checks = [
    { key: 'design', label: 'التصميم والتنسيق', icon: <Eye className="h-3.5 w-3.5" />, data: result.designCheck },
    { key: 'data', label: 'مطابقة البيانات', icon: <Type className="h-3.5 w-3.5" />, data: result.dataCheck },
    { key: 'ats', label: 'توافق ATS', icon: <Search className="h-3.5 w-3.5" />, data: result.atsCheck },
    { key: 'content', label: 'جودة المحتوى واللغة', icon: <Sparkles className="h-3.5 w-3.5" />, data: result.contentCheck || { score: 0, passed: true, issues: [] } },
  ];

  const getScoreColor = (score: number) => {
    if (score >= 80) return 'text-emerald-600 dark:text-emerald-400';
    if (score >= 60) return 'text-amber-600 dark:text-amber-400';
    return 'text-red-600 dark:text-red-400';
  };

  const getScoreBg = (score: number) => {
    if (score >= 80) return 'bg-emerald-100 dark:bg-emerald-900/30';
    if (score >= 60) return 'bg-amber-100 dark:bg-amber-900/30';
    return 'bg-red-100 dark:bg-red-900/30';
  };

  return (
    <Card className="border-violet-200 dark:border-violet-800 bg-white dark:bg-slate-900 shadow-lg overflow-hidden">
      {/* Header with overall score */}
      <button
        onClick={() => setExpanded(!expanded)}
        className="w-full text-right"
      >
        <CardContent className="py-3">
          <div className="flex items-center gap-3">
            <div className={`h-10 w-10 rounded-xl ${getScoreBg(result.overallScore)} flex items-center justify-center shrink-0`}>
              <span className={`text-sm font-bold ${getScoreColor(result.overallScore)}`}>
                {result.overallScore}
              </span>
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 mb-0.5">
                <span className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                  نتيجة الفحص البصري AI
                </span>
                {result.analyzedFileName && (
                  <Badge variant="outline" className="text-[10px] px-1.5 py-0 border-violet-300 dark:border-violet-700 text-violet-600 dark:text-violet-400">
                    <FileText className="h-2.5 w-2.5 mr-0.5" />
                    {result.analyzedFileName}
                  </Badge>
                )}
                <Badge
                  className={`text-[10px] px-1.5 py-0 ${
                    result.passed
                      ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400'
                      : 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400'
                  }`}
                >
                  {result.passed ? 'ناجح' : 'يحتاج مراجعة'}
                </Badge>
              </div>
              {/* Mini score bars */}
              <div className="flex gap-3">
                {checks.map((check) => (
                  <div key={check.key} className="flex items-center gap-1 text-[10px] text-slate-500 dark:text-slate-400">
                    {check.icon}
                    <span className={getScoreColor(check.data.score)}>{check.data.score}</span>
                  </div>
                ))}
              </div>
            </div>
            <ChevronLeft className={`h-4 w-4 text-slate-400 transition-transform shrink-0 ${expanded ? 'rotate-90' : '-rotate-90'}`} />
          </div>
        </CardContent>
      </button>

      {/* Expanded details */}
      {expanded && (
        <div className="border-t border-slate-200 dark:border-slate-700 px-4 pb-4 space-y-3">
          {checks.map((check) => (
            <div key={check.key} className="pt-3">
              <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
                  {check.icon}
                  {check.label}
                </div>
                <span className={`text-xs font-bold ${getScoreColor(check.data.score)}`}>
                  {check.data.score}/100
                </span>
              </div>
              {check.data.issues.length > 0 ? (
                <div className="space-y-1.5">
                  {check.data.issues.map((issue, idx) => (
                    <div
                      key={idx}
                      className={`flex items-start gap-2 text-[11px] p-2 rounded-md ${
                        issue.severity === 'critical'
                          ? 'bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300'
                          : issue.severity === 'warning'
                          ? 'bg-amber-50 dark:bg-amber-950/30 text-amber-700 dark:text-amber-300'
                          : 'bg-blue-50 dark:bg-blue-950/30 text-blue-700 dark:text-blue-300'
                      }`}
                    >
                      <span className="shrink-0 mt-0.5">
                        {issue.severity === 'critical' ? '🔴' : issue.severity === 'warning' ? '🟡' : '🔵'}
                      </span>
                      <span>{issue.description}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-[11px] text-emerald-600 dark:text-emerald-400">✓ لا توجد مشاكل</p>
              )}
            </div>
          ))}

          {/* Suggestions */}
          {result.suggestions?.length > 0 && (
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800">
              <p className="text-xs font-medium text-slate-700 dark:text-slate-300 mb-2 flex items-center gap-1.5">
                <Sparkles className="h-3.5 w-3.5 text-violet-500" />
                اقتراحات التحسين
              </p>
              <div className="space-y-1">
                {result.suggestions.map((s, i) => (
                  <p key={i} className="text-[11px] text-slate-600 dark:text-slate-400 flex items-start gap-1.5">
                    <span className="text-violet-500 shrink-0">•</span>
                    {s}
                  </p>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
