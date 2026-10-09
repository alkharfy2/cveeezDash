'use client';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Loader2, UserPlus } from 'lucide-react';

type Props = {
  showAssignDialog: boolean;
  setShowAssignDialog: (open: boolean) => void;
  selectedCount: number;
  selectedDesigner: string;
  setSelectedDesigner: (id: string) => void;
  designers: { id: string; name: string }[];
  isBusy: boolean;
  isProcessing: boolean;
  handleAssignDesigner: () => Promise<void>;
};
export default function BulkAssignDialog({ showAssignDialog, setShowAssignDialog, selectedCount, selectedDesigner, setSelectedDesigner, designers, isBusy, isProcessing, handleAssignDesigner }: Props) {
  return (
    <Dialog open={showAssignDialog} onOpenChange={setShowAssignDialog}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>تعيين مصمم</DialogTitle>
          <DialogDescription>
            اختر المصمم لتعيين {selectedCount} مهمة له
          </DialogDescription>
        </DialogHeader>
        <Select value={selectedDesigner} onValueChange={setSelectedDesigner}>
          <SelectTrigger>
            <SelectValue placeholder="اختر مصمم..." />
          </SelectTrigger>
          <SelectContent>
            {designers.map(designer => (
              <SelectItem key={designer.id} value={designer.id}>
                {designer.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => setShowAssignDialog(false)}>
            إلغاء
          </Button>
          <Button
            onClick={handleAssignDesigner}
            disabled={isBusy || !selectedDesigner}
          >
            {isProcessing ? (
              <Loader2 className="h-4 w-4 animate-spin ml-1" />
            ) : (
              <UserPlus className="h-4 w-4 ml-1" />
            )}
            تعيين
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
