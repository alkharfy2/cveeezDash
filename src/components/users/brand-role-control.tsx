'use client';
// مقفول / أساسي / مساعد + نسبة المساعد — نفس الكنترول في صفحة المستخدم ونافذة «الفريق» في البراندات.
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { BRAND_ROLE_LABELS, type BrandRole } from '@/lib/brands/brand-roles';
import { ASSISTANT_RATIO_MAX, ASSISTANT_RATIO_MIN } from '@/lib/whatsapp/brand-access';

const SELECTED: Record<BrandRole, string> = {
  off: 'bg-surface-muted text-text shadow-sm',
  primary: 'bg-success/15 text-success shadow-sm',
  assistant: 'bg-warning/15 text-warning shadow-sm',
};

export function BrandRoleControl({ role, ratio, onRole, onRatio, disabled, label }: {
  role: BrandRole;
  ratio: number;
  onRole: (role: BrandRole) => void;
  onRatio: (ratio: number) => void;
  disabled?: boolean;
  /** Who/what this row is about — for screen readers. */
  label: string;
}) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {role === 'assistant' && (
        <label className="flex items-center gap-1.5 whitespace-nowrap text-xs text-text-muted">
          1 كل
          <Input
            type="number"
            inputMode="numeric"
            min={ASSISTANT_RATIO_MIN}
            max={ASSISTANT_RATIO_MAX}
            value={ratio}
            disabled={disabled}
            onChange={(e) => onRatio(Number(e.target.value))}
            className="h-8 w-14 px-1 text-center"
            aria-label={`نسبة المساعد: ${label}`}
          />
          دورات
        </label>
      )}
      <div role="radiogroup" aria-label={`الدور: ${label}`} className="inline-flex rounded-lg border border-border bg-surface/50 p-0.5">
        {(['off', 'primary', 'assistant'] as const).map((r) => (
          <button
            key={r}
            type="button"
            role="radio"
            aria-checked={role === r}
            disabled={disabled}
            onClick={() => onRole(r)}
            className={cn(
              // h-8, not min-h-8: globals.css resets min-height on button[role=radio] (0,1,1).
              'h-8 rounded-md px-3 text-xs font-medium transition disabled:opacity-50',
              role === r ? SELECTED[r] : 'text-text-muted hover:bg-surface',
            )}
          >
            {BRAND_ROLE_LABELS[r]}
          </button>
        ))}
      </div>
    </div>
  );
}
