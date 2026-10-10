'use client';

import { useState, useEffect, useCallback } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Sparkles, AlertTriangle, Clock, Zap, ShieldAlert, BarChart3, ChevronDown, ChevronUp } from 'lucide-react';
import { useFirestore, useUser } from '@/firebase';
import { collection, query, where, getDocs } from 'firebase/firestore';
import { cn } from '@/lib/utils';
import { calculateSmartAssignment } from '@/lib/task-assignment';
import type { DesignerScore } from '@/lib/task-assignment';
import type { ServiceType } from '@/lib/types';

interface SmartAssignmentProps {
  selectedDesignerId: string;
  selectedModeratorId: string;
  onDesignerChange: (designerId: string) => void;
  onModeratorChange: (moderatorId: string) => void;
  serviceType?: ServiceType;
  disabled?: boolean;
  /**
   * التاسك ده محتاج مصمم خارجي أصلاً؟ (قرار المالك، أغسطس 2026)
   *
   * السيرة الذاتية والبورتفوليو المودريتور بينفّذهم بنفسه، فاختيار المصمم بيتخفي
   * بالكامل. غير موجود = true عشان أي منادي قديم يفضل شغّال زي ما هو.
   */
  needsDesigner?: boolean;
}

export function SmartAssignment({
  selectedDesignerId,
  selectedModeratorId,
  onDesignerChange,
  onModeratorChange,
  serviceType,
  disabled = false,
  needsDesigner = true,
}: SmartAssignmentProps) {
  const firestore = useFirestore();
  const { user } = useUser();
  const [designers, setDesigners] = useState<DesignerScore[]>([]);
  const [recommended, setRecommended] = useState<DesignerScore | null>(null);
  const [moderators, setModerators] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [showDetails, setShowDetails] = useState(false);

  const loadAssignment = useCallback(async () => {
    // تاسك من غير مصمم = مفيش داعي للحسبة أصلاً.
    // `calculateSmartAssignment` بيقرا **كل** التاسكات النشطة + المكتملة في 30 يوم
    // + كل حالات الرفض عشان يحسب الدرجات. ده آلاف القراءات على فورم السيرة
    // الذاتية اللي أصلاً مش هيعرض مصمم — وهي أكتر خدمة بتتعمل.
    if (!needsDesigner) {
      setDesigners([]);
      setRecommended(null);
      // المودريتور بينفّذ السيرة الذاتية/البورتفوليو بنفسه (سبتمبر 2026): المنفّذ
      // الافتراضي هو اللي بيعمل التاسك لو كان مودريتور، عشان يتحسب في إحصائياته
      // كمنفّذ — ويقدر يغيّره من القايمة. لو مش مودريتور بنسيبها فاضية (كانت بتتمسح
      // قبل كده عشان الفورم ما يحطّش مصمم عشوائي محدش شافه).
      const self = user?.role === 'moderator' ? user.uid : '';
      if (!selectedDesignerId && self) onDesignerChange(self);
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      const result = await calculateSmartAssignment(firestore, serviceType);
      setDesigners(result.designers);
      setRecommended(result.recommended);

      // Auto-select recommended designer if none selected
      if (!selectedDesignerId && result.recommended) {
        onDesignerChange(result.recommended.uid);
      }
    } catch (error) {
      console.error('Error calculating smart assignment:', error);
    } finally {
      setLoading(false);
    }
  }, [firestore, serviceType, selectedDesignerId, onDesignerChange, needsDesigner, user?.uid, user?.role]);

  const loadModerators = useCallback(async () => {
    try {
      const moderatorsQuery = query(
        collection(firestore, 'users'),
        where('role', '==', 'moderator'),
        where('isActive', '==', true),
      );
      const moderatorsSnap = await getDocs(moderatorsQuery);
      setModerators(
        moderatorsSnap.docs.map((doc) => ({
          id: doc.id,
          uid: doc.data().uid,
          name: doc.data().name,
        })),
      );
    } catch (error) {
      console.error('Error loading moderators:', error);
    }
  }, [firestore]);

  useEffect(() => {
    loadAssignment();
    loadModerators();
  }, [loadAssignment, loadModerators]);

  const getScoreColor = (score: number, blocked: boolean) => {
    if (blocked) return 'text-danger bg-danger/10';
    if (score >= 100) return 'text-success bg-success/10';
    if (score >= 60) return 'text-warning bg-warning/10';
    return 'text-orange-600 dark:text-orange-400 bg-orange-500/10';
  };

  const selectedDesigner = designers.find((d) => d.uid === selectedDesignerId);

  return (
    <div className="space-y-4">
      <div className={cn('grid grid-cols-1 gap-4', needsDesigner && 'md:grid-cols-2')}>
        {/* Designer Selection with Smart Scoring — hidden entirely for
            moderator-only services (CV / portfolio). */}
        {!needsDesigner && (
          <div className="space-y-2">
            <Label htmlFor="executorId">المنفّذ</Label>
            <Select
              value={selectedDesignerId || '__none__'}
              onValueChange={(v) => onDesignerChange(v === '__none__' ? '' : v)}
              disabled={disabled}
            >
              <SelectTrigger className="bg-surface border-border text-text" id="executorId"><SelectValue placeholder="مين هينفّذها؟" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__none__">— بدون منفّذ —</SelectItem>
                {moderators.map((m) => (
                  <SelectItem key={m.id} value={m.uid}>{m.uid === user?.uid ? 'أنا — أنفّذها بنفسي' : m.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-text-muted">الخدمة دي المودريتور بينفّذها بنفسه — بتتحسب في إحصائياته كمنفّذ، ومن غير عمولة مصمم إضافية.</p>
          </div>
        )}
        <div className={cn('space-y-2', !needsDesigner && 'hidden')}>
          <div className="flex items-center justify-between">
            <Label htmlFor="designerId">
              المصمم *
              {selectedDesigner && !selectedDesigner.blocked && selectedDesigner.uid === recommended?.uid && (
                <Badge variant="outline" className="me-2 gap-1 text-success border-success/30">
                  <Sparkles className="h-3 w-3" />
                  الأفضل
                </Badge>
              )}
            </Label>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setShowDetails(!showDetails)}
              className="gap-1"
            >
              <BarChart3 className="h-3.5 w-3.5" />
              {showDetails ? 'إخفاء' : 'عرض'} الدرجات
              {showDetails ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </Button>
          </div>

          <Select
            value={selectedDesignerId}
            onValueChange={onDesignerChange}
            disabled={disabled || loading}
          >
            <SelectTrigger className="bg-surface border-border text-text">
              <SelectValue placeholder={loading ? 'جاري التحليل...' : 'اختر مصمم...'} />
            </SelectTrigger>
            <SelectContent>
              {designers.map((d) => (
                <SelectItem
                  key={d.uid}
                  value={d.uid}
                  disabled={d.blocked}
                >
                  <div className="flex items-center gap-2 w-full">
                    <span className={d.blocked ? 'line-through text-text-muted' : ''}>
                      {d.name}
                    </span>
                    {d.uid === recommended?.uid && !d.blocked && (
                      <Sparkles className="h-3 w-3 text-success" />
                    )}
                    {d.blocked && (
                      <ShieldAlert className="h-3 w-3 text-danger" />
                    )}
                    <Badge variant="outline" className={cn('text-xs px-1.5', getScoreColor(d.score, d.blocked))}>
                      {d.score}
                    </Badge>
                    <span className="text-xs text-text-muted">
                      ({d.currentLoad} نشطة)
                    </span>
                  </div>
                </SelectItem>
              ))}
              {moderators.length > 0 && (
                <>
                  <SelectSeparator />
                  <SelectGroup>
                    <SelectLabel>مودريتورز (ينفّذوا بنفسهم)</SelectLabel>
                    {moderators.map((m) => (
                      <SelectItem key={`mod-${m.id}`} value={m.uid}>{m.uid === user?.uid ? 'أنا — أنفّذها بنفسي' : m.name}</SelectItem>
                    ))}
                  </SelectGroup>
                </>
              )}
            </SelectContent>
          </Select>

          {/* Selected Designer Summary */}
          {selectedDesigner && (
            <Card className={cn('bg-surface border-border text-text bg-surface border-border text-text p-3', selectedDesigner.blocked ? 'bg-danger/10 border-danger/30' : 'bg-surface/50')}>
              {selectedDesigner.blocked ? (
                <div className="flex items-center gap-2 text-danger">
                  <AlertTriangle className="h-4 w-4" />
                  <span className="text-sm font-medium">{selectedDesigner.blockReason}</span>
                </div>
              ) : (
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div className="flex items-center gap-3">
                    <Badge className={cn('gap-1', getScoreColor(selectedDesigner.score, false))}>
                      درجة: {selectedDesigner.score}
                    </Badge>
                    <span className="text-xs text-text-muted">
                      {selectedDesigner.currentLoad} نشطة • {selectedDesigner.todayTasks}/{selectedDesigner.maxDailyTasks} اليوم
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-xs text-text-muted">
                    {selectedDesigner.isTrainee && (
                      <Badge variant="outline" className="text-xs">متدرب</Badge>
                    )}
                    {selectedDesigner.avgDeliveryHours < 12 && (
                      <Badge variant="outline" className="text-xs gap-1 text-info border-info/30">
                        <Zap className="h-3 w-3" /> سريع
                      </Badge>
                    )}
                    <span>رفض: {selectedDesigner.rejectionRate.toFixed(0)}%</span>
                  </div>
                </div>
              )}
            </Card>
          )}
        </div>

        {/* Moderator Selection */}
        <div>
          <Label htmlFor="moderatorId">المشرف *</Label>
          <Select
            value={selectedModeratorId}
            onValueChange={onModeratorChange}
            disabled={disabled}
          >
            <SelectTrigger className="bg-surface border-border text-text">
              <SelectValue placeholder="اختر مشرف..." />
            </SelectTrigger>
            <SelectContent>
              {moderators.map((moderator) => (
                <SelectItem key={moderator.id} value={moderator.uid}>
                  {moderator.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* Detailed Scores View */}
      {showDetails && (
        <Card className="border-border bg-surface text-text">
          <CardContent className="pt-6 space-y-3">
            <h4 className="font-semibold text-sm mb-3 flex items-center gap-2">
              <BarChart3 className="h-4 w-4" />
              تحليل الدرجات — جميع المصممين
              {serviceType && (
                <Badge variant="outline" className="text-xs font-normal">
                  الخدمة: {serviceType}
                </Badge>
              )}
            </h4>
            <div className="space-y-2">
              {designers.map((d) => (
                <div
                  key={d.uid}
                  onClick={() => !d.blocked && onDesignerChange(d.uid)}
                  className={cn(
                    'p-3 rounded-lg border transition-colors cursor-pointer',
                    d.uid === selectedDesignerId
                      ? 'border-primary bg-primary/5'
                      : d.blocked
                        ? 'border-danger/30 bg-danger/10 opacity-60 cursor-not-allowed'
                        : 'border-border hover:bg-surface/50',
                  )}
                >
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-medium">{d.name}</span>
                      {d.uid === recommended?.uid && !d.blocked && (
                        <Badge variant="outline" className="gap-1 text-xs text-success border-success/30">
                          <Sparkles className="h-3 w-3" />
                          الأفضل
                        </Badge>
                      )}
                      {d.isTrainee && (
                        <Badge variant="outline" className="text-xs">متدرب</Badge>
                      )}
                      {d.blocked && (
                        <Badge variant="destructive" className="bg-danger/10 text-danger border-danger/30 text-xs gap-1">
                          <ShieldAlert className="h-3 w-3" />
                          {d.blockReason}
                        </Badge>
                      )}
                    </div>
                    <Badge className={cn('text-sm font-bold', getScoreColor(d.score, d.blocked))}>
                      {d.score}
                    </Badge>
                  </div>

                  {/* Score Breakdown */}
                  <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2 text-xs text-text-muted">
                    <span>أساس: {d.breakdown.baseScore}</span>
                    {d.breakdown.expertiseBonus !== 0 && (
                      <span className="text-success">تخصص: +{d.breakdown.expertiseBonus}</span>
                    )}
                    {d.breakdown.rejectionPenalty !== 0 && (
                      <span className="text-danger">رفض: {d.breakdown.rejectionPenalty}</span>
                    )}
                    <span className={d.breakdown.loadPenalty < -30 ? 'text-danger' : ''}>
                      حمل: {d.breakdown.loadPenalty}
                    </span>
                    {d.breakdown.speedBonus !== 0 && (
                      <span className="text-info">سرعة: +{d.breakdown.speedBonus}</span>
                    )}
                    {d.breakdown.priorityBonus !== 0 && (
                      <span className="text-primary">أولوية: +{d.breakdown.priorityBonus}</span>
                    )}
                    <span className="border-r pe-3 me-1">
                      <Clock className="h-3 w-3 inline ms-0.5" />
                      {d.currentLoad} نشطة
                    </span>
                    <span>{d.todayTasks}/{d.maxDailyTasks} اليوم</span>
                    <span>رفض: {d.rejectionRate.toFixed(0)}%</span>
                    <span>
                      <Zap className="h-3 w-3 inline ms-0.5" />
                      {d.avgDeliveryHours.toFixed(1)}h
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
