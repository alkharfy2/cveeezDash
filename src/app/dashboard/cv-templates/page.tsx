'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/hooks/use-toast';
import { useUser, useFirestore } from '@/firebase';
import { doc, getDoc, setDoc, serverTimestamp } from 'firebase/firestore';
import { FileCheck, ShieldCheck, ShieldX } from 'lucide-react';
import { cn } from '@/lib/utils';

// CV Templates definitions (maps to code-defined templates)
const CV_TEMPLATES = [
  {
    id: 'ats',
    name: 'سيرة ذاتية ATS',
    nameEn: 'ATS Resume',
    description: 'متوافقة مع أنظمة تتبع المتقدمين — الأكثر طلباً',
    icon: '📄',
  },
  {
    id: 'standard',
    name: 'قالب قياسي',
    nameEn: 'Standard Template',
    description: 'تصميم كلاسيكي واضح ومنظم',
    icon: '📋',
  },
  {
    id: 'modern',
    name: 'قالب حديث',
    nameEn: 'Modern Template',
    description: 'تصميم عصري بألوان وعناصر حديثة',
    icon: '🎨',
  },
  {
    id: 'executive',
    name: 'قالب تنفيذي',
    nameEn: 'Executive Template',
    description: 'مناسب للمناصب القيادية والإدارية',
    icon: '👔',
  },
  {
    id: 'tech',
    name: 'قالب تقني',
    nameEn: 'Tech Template',
    description: 'مصمم لوظائف البرمجة والتكنولوجيا',
    icon: '💻',
  },
];

interface TemplateApproval {
  approved: Record<string, boolean>;
  updatedAt?: any;
  updatedBy?: string;
}

export default function CvTemplatesPage() {
  const { user } = useUser();
  const firestore = useFirestore();
  const { toast } = useToast();
  const router = useRouter();

  const [loading, setLoading] = useState(true);
  const [approvals, setApprovals] = useState<Record<string, boolean>>({});

  const hasAccess = user?.role === 'admin' || user?.role === 'team_leader';

  useEffect(() => {
    if (user && !hasAccess) router.push('/dashboard');
  }, [user, hasAccess, router]);

  useEffect(() => {
    if (!hasAccess) return;

    const load = async () => {
      try {
        const snap = await getDoc(doc(firestore, 'cv-templates', 'approvals'));
        if (snap.exists()) {
          const data = snap.data() as TemplateApproval;
          setApprovals(data.approved || {});
        } else {
          // Default: all approved
          const defaults: Record<string, boolean> = {};
          CV_TEMPLATES.forEach((t) => { defaults[t.id] = true; });
          setApprovals(defaults);
        }
      } catch (error) {
        console.error('Error loading template approvals:', error);
      } finally {
        setLoading(false);
      }
    };

    load();
  }, [firestore, hasAccess]);

  const handleToggle = async (templateId: string, approved: boolean) => {
    const newApprovals = { ...approvals, [templateId]: approved };

    // Ensure at least one template remains approved
    const anyApproved = Object.values(newApprovals).some(Boolean);
    if (!anyApproved) {
      toast({ variant: 'destructive', title: 'خطأ', description: 'يجب أن يبقى قالب واحد على الأقل معتمد.' });
      return;
    }

    setApprovals(newApprovals);

    try {
      await setDoc(doc(firestore, 'cv-templates', 'approvals'), {
        approved: newApprovals,
        updatedAt: serverTimestamp(),
        updatedBy: user?.uid,
      });
      toast({
        title: approved ? '✅ تم اعتماد القالب' : '❌ تم إلغاء اعتماد القالب',
        description: CV_TEMPLATES.find((t) => t.id === templateId)?.name,
      });
    } catch (error: any) {
      toast({ variant: 'destructive', title: 'خطأ', description: error.message });
    }
  };

  if (!user || !hasAccess || loading) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-10 w-64" />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {[1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-32" />)}
        </div>
      </div>
    );
  }

  const approvedCount = Object.values(approvals).filter(Boolean).length;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold flex items-center gap-2">
          <FileCheck className="h-6 w-6 text-blue-600" />
          إدارة قوالب السيرة الذاتية
        </h1>
        <p className="text-muted-foreground mt-1">
          اعتمد أو ألغِ اعتماد القوالب المتاحة للمصممين — {approvedCount}/{CV_TEMPLATES.length} معتمدة
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {CV_TEMPLATES.map((template) => {
          const isApproved = approvals[template.id] !== false;

          return (
            <Card
              key={template.id}
              className={cn(
                'transition-all',
                isApproved
                  ? 'border-green-200 dark:border-green-800'
                  : 'border-red-200 dark:border-red-800 opacity-70',
              )}
            >
              <CardContent className="pt-6">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex items-start gap-3">
                    <span className="text-3xl">{template.icon}</span>
                    <div>
                      <h3 className="font-semibold flex items-center gap-2">
                        {template.name}
                        {isApproved ? (
                          <Badge variant="default" className="bg-green-600 text-xs gap-1">
                            <ShieldCheck className="h-3 w-3" /> معتمد
                          </Badge>
                        ) : (
                          <Badge variant="destructive" className="text-xs gap-1">
                            <ShieldX className="h-3 w-3" /> غير معتمد
                          </Badge>
                        )}
                      </h3>
                      <p className="text-sm text-muted-foreground mt-0.5">{template.nameEn}</p>
                      <p className="text-sm text-muted-foreground mt-1">{template.description}</p>
                    </div>
                  </div>
                  <Switch
                    checked={isApproved}
                    onCheckedChange={(v) => handleToggle(template.id, v)}
                  />
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
