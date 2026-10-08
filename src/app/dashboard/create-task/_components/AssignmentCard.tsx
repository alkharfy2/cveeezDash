'use client';

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

interface AssignmentCardProps {
  designerId: string;
  setDesignerId: (v: string) => void;
  moderatorId: string;
  setModeratorId: (v: string) => void;
  priority: 'low' | 'medium' | 'high';
  setPriority: (v: 'low' | 'medium' | 'high') => void;
  designers: any[];
  moderators: any[];
}

export function AssignmentCard({
  designerId,
  setDesignerId,
  moderatorId,
  setModeratorId,
  priority,
  setPriority,
  designers,
  moderators,
}: AssignmentCardProps) {
  return (
    <Card className="border-2 border-slate-200 dark:border-slate-800 shadow-xl rounded-2xl overflow-hidden">
      <CardHeader className="bg-gradient-to-r from-purple-50 to-pink-50 dark:from-purple-950/30 dark:to-pink-950/30 border-b-2 border-purple-200 dark:border-purple-900">
        <CardTitle className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-slate-100 flex items-center gap-3">
          <div className="p-2 bg-gradient-to-br from-purple-500 to-purple-600 rounded-xl shadow-lg">
            <span className="text-white text-lg">3️⃣</span>
          </div>
          التعيين والأولوية
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3 sm:gap-4">
          <div>
            <Label htmlFor="designerId">المصمم *</Label>
            <Select value={designerId} onValueChange={setDesignerId}>
              <SelectTrigger>
                <SelectValue placeholder="اختر مصمم..." />
              </SelectTrigger>
              <SelectContent>
                {designers.map((designer) => (
                  <SelectItem key={designer.id} value={designer.uid}>
                    {designer.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label htmlFor="moderatorId">المشرف *</Label>
            <Select value={moderatorId} onValueChange={setModeratorId}>
              <SelectTrigger>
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
          <div>
            <Label htmlFor="priority">الأولوية *</Label>
            <Select value={priority} onValueChange={(v: any) => setPriority(v)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="low">
                  <span className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-blue-500"></span>
                    منخفضة
                  </span>
                </SelectItem>
                <SelectItem value="medium">
                  <span className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-yellow-500"></span>
                    متوسطة
                  </span>
                </SelectItem>
                <SelectItem value="high">
                  <span className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-red-500"></span>
                    عالية
                  </span>
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
