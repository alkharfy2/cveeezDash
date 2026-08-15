/**
 * Beautiful Date Picker Component
 * Modern date selection with calendar UI
 */

'use client';

import * as React from 'react';
import { format } from 'date-fns';
import { ar } from 'date-fns/locale';
import { Calendar as CalendarIcon, ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';



interface DatePickerProps {
  value?: Date | string;
  onChange: (date: Date | undefined) => void;
  placeholder?: string;
  disabled?: boolean;
  language?: 'en' | 'ar';
  fromYear?: number;
  toYear?: number;
}

export function DatePicker({
  value,
  onChange,
  placeholder = 'Pick a date',
  disabled = false,
  language = 'en',
  fromYear = 1950,
  toYear = new Date().getFullYear() + 10,
}: DatePickerProps) {
  const [open, setOpen] = React.useState(false);
  const isRTL = language === 'ar';
  
  // Convert string to Date if needed
  const dateValue = React.useMemo(() => {
    if (!value) return undefined;
    if (typeof value === 'string') {
      return new Date(value);
    }
    return value;
  }, [value]);

  const handleSelect = (date: Date | undefined) => {
    onChange(date);
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          disabled={disabled}
          className={cn(
            'w-full justify-start text-left font-normal',
            !dateValue && 'text-muted-foreground',
            isRTL && 'flex-row-reverse'
          )}
        >
          <CalendarIcon className={cn('mr-2 h-4 w-4', isRTL && 'ml-2 mr-0')} />
          {dateValue ? (
            format(dateValue, 'PPP', { locale: isRTL ? ar : undefined })
          ) : (
            <span>{placeholder}</span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start">
        <Calendar
          mode="single"
          selected={dateValue}
          onSelect={handleSelect}
          disabled={disabled}
          initialFocus
          fromYear={fromYear}
          toYear={toYear}
          locale={isRTL ? ar : undefined}
          dir={isRTL ? 'rtl' : 'ltr'}
          captionLayout="dropdown"
          classNames={{
            caption_label: "hidden",
            // The site is on a react-day-picker major that exposes a separate
            // `dropdowns` container slot; this repo's version does not, so the
            // container styles are dropped and only the <select> styling
            // survives. The two dropdowns still lay out — they inherit the
            // caption row's flex — so this loses a gap, not the control.
            dropdown: "bg-background border border-input rounded-md px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-ring h-8",
            dropdown_month: "flex-1",
            dropdown_year: "flex-1",
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

/**
 * Birth Date Picker - Easy to use date picker for birth dates
 * Uses native HTML select for reliable positioning
 */
interface BirthDatePickerProps {
  value?: Date | string;
  onChange: (date: Date | undefined) => void;
  placeholder?: string;
  disabled?: boolean;
  language?: 'en' | 'ar';
  minYear?: number;
  maxYear?: number;
}

export function BirthDatePicker({
  value,
  onChange,
  placeholder: _placeholder,
  disabled = false,
  language = 'en',
  minYear = 1940,
  maxYear = new Date().getFullYear() - 10,
}: BirthDatePickerProps) {
  const isRTL = language === 'ar';
  
  // Arabic and English month names
  const monthNames = isRTL
    ? ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر']
    : ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  // Parse existing value
  const parsedDate = React.useMemo(() => {
    if (!value) return { day: '', month: '', year: '' };
    const date = typeof value === 'string' ? new Date(value) : value;
    if (isNaN(date.getTime())) return { day: '', month: '', year: '' };
    return {
      day: String(date.getDate()),
      month: String(date.getMonth() + 1),
      year: String(date.getFullYear()),
    };
  }, [value]);

  const [selectedDay, setSelectedDay] = React.useState(parsedDate.day);
  const [selectedMonth, setSelectedMonth] = React.useState(parsedDate.month);
  const [selectedYear, setSelectedYear] = React.useState(parsedDate.year);

  // Update local state when value changes
  React.useEffect(() => {
    setSelectedDay(parsedDate.day);
    setSelectedMonth(parsedDate.month);
    setSelectedYear(parsedDate.year);
  }, [parsedDate.day, parsedDate.month, parsedDate.year]);

  // Generate years array (descending - most recent first for birth dates)
  const years = React.useMemo(() => {
    const yearsArray: number[] = [];
    for (let y = maxYear; y >= minYear; y--) {
      yearsArray.push(y);
    }
    return yearsArray;
  }, [minYear, maxYear]);

  // Generate days based on selected month and year
  const days = React.useMemo(() => {
    const daysInMonth = selectedMonth && selectedYear
      ? new Date(parseInt(selectedYear), parseInt(selectedMonth), 0).getDate()
      : 31;
    return Array.from({ length: daysInMonth }, (_, i) => i + 1);
  }, [selectedMonth, selectedYear]);

  // Handle date change
  const handleDateChange = (day: string, month: string, year: string) => {
    if (day && month && year) {
      const newDate = new Date(parseInt(year), parseInt(month) - 1, parseInt(day));
      if (!isNaN(newDate.getTime())) {
        onChange(newDate);
      }
    } else if (!day && !month && !year) {
      onChange(undefined);
    }
  };

  const handleDayChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const day = e.target.value;
    setSelectedDay(day);
    handleDateChange(day, selectedMonth, selectedYear);
  };

  const handleMonthChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const month = e.target.value;
    setSelectedMonth(month);
    // Adjust day if it exceeds days in the new month
    const daysInNewMonth = new Date(parseInt(selectedYear) || 2000, parseInt(month), 0).getDate();
    const newDay = parseInt(selectedDay) > daysInNewMonth ? String(daysInNewMonth) : selectedDay;
    if (newDay !== selectedDay) setSelectedDay(newDay);
    handleDateChange(newDay, month, selectedYear);
  };

  const handleYearChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const year = e.target.value;
    setSelectedYear(year);
    // Adjust day for February in leap years
    if (selectedMonth === '2') {
      const daysInFeb = new Date(parseInt(year), 2, 0).getDate();
      const newDay = parseInt(selectedDay) > daysInFeb ? String(daysInFeb) : selectedDay;
      if (newDay !== selectedDay) setSelectedDay(newDay);
      handleDateChange(newDay, selectedMonth, year);
    } else {
      handleDateChange(selectedDay, selectedMonth, year);
    }
  };

  const selectClassName = cn(
    "h-10 px-3 py-2 rounded-md border border-gray-700 bg-gray-800/50 text-white text-sm",
    "focus:outline-hidden focus:ring-2 focus:ring-primary focus:border-transparent",
    "appearance-none cursor-pointer",
    disabled && "opacity-50 cursor-not-allowed"
  );

  return (
    <div className={cn(
      "flex gap-2 w-full",
      isRTL && "flex-row-reverse"
    )}>
      {/* Day Select */}
      <div className="relative w-[90px]">
        <select
          value={selectedDay}
          onChange={handleDayChange}
          disabled={disabled}
          className={selectClassName}
          style={{ width: '100%' }}
        >
          <option value="">{isRTL ? "اليوم" : "Day"}</option>
          {days.map((day) => (
            <option key={day} value={String(day)}>
              {day}
            </option>
          ))}
        </select>
        <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 pointer-events-none" />
      </div>

      {/* Month Select */}
      <div className="relative flex-1 min-w-[120px]">
        <select
          value={selectedMonth}
          onChange={handleMonthChange}
          disabled={disabled}
          className={selectClassName}
          style={{ width: '100%' }}
        >
          <option value="">{isRTL ? "الشهر" : "Month"}</option>
          {monthNames.map((month, index) => (
            <option key={index} value={String(index + 1)}>
              {month}
            </option>
          ))}
        </select>
        <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 pointer-events-none" />
      </div>

      {/* Year Select */}
      <div className="relative w-[110px]">
        <select
          value={selectedYear}
          onChange={handleYearChange}
          disabled={disabled}
          className={selectClassName}
          style={{ width: '100%' }}
        >
          <option value="">{isRTL ? "السنة" : "Year"}</option>
          {years.map((year) => (
            <option key={year} value={String(year)}>
              {year}
            </option>
          ))}
        </select>
        <ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 pointer-events-none" />
      </div>
    </div>
  );
}
/**
 * Month-Year Picker for experience/education dates
 */
interface MonthYearPickerProps {
  value?: string; // Format: "YYYY-MM"
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  language?: 'en' | 'ar';
  minYear?: number;
  maxYear?: number;
}

export function MonthYearPicker({
  value,
  onChange,
  placeholder = 'Select month & year',
  disabled = false,
  language = 'en',
  minYear = 1950,
  maxYear = new Date().getFullYear() + 10,
}: MonthYearPickerProps) {
  const [open, setOpen] = React.useState(false);
  const isRTL = language === 'ar';
  // Year list scroller — must START at the top (years are listed newest-first)
  // every time the popover opens, so the most recent years are visible.
  const yearListRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (open) yearListRef.current?.scrollTo({ top: 0 });
  }, [open]);
  
  const months = isRTL
    ? ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر']
    : ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  
  // Strict 'YYYY-MM' parse. Returns null for empty / bare-year / free-text
  // values (e.g. a PDF import that kept startDate as "Jan 2020" or "2018").
  const parseYm = (v: string | undefined): { y: number; m: number } | null => {
    if (v && /^\d{4}-\d{1,2}$/.test(v)) {
      const [y, m] = v.split('-');
      return { y: parseInt(y, 10), m: parseInt(m, 10) - 1 };
    }
    return null;
  };
  // Pull a 4-digit year out of any value so a bare-year / free-text date at
  // least preserves the year when the user then picks a month.
  const yearFromValue = (v: string | undefined): number => {
    const m = v?.match(/\d{4}/);
    return m ? parseInt(m[0], 10) : new Date().getFullYear();
  };

  const [selectedYear, setSelectedYear] = React.useState<number>(
    () => parseYm(value)?.y ?? yearFromValue(value),
  );
  const [selectedMonth, setSelectedMonth] = React.useState<number>(
    () => parseYm(value)?.m ?? new Date().getMonth(),
  );

  // Sync internal state when `value` changes externally (Undo/redo, preset
  // switch, programmatic set). Without this, after an Undo the grid keeps the
  // OLD year and picking only a month emits the wrong year — silently corrupting
  // the date. (Mirrors BirthDatePicker.) A non-'YYYY-MM' value (imported free
  // text) never sets NaN — we keep a valid fallback year instead.
  React.useEffect(() => {
    const parsed = parseYm(value);
    if (parsed) {
      setSelectedYear(parsed.y);
      setSelectedMonth(parsed.m);
    } else if (value) {
      setSelectedYear(yearFromValue(value));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const years = React.useMemo(() => {
    const yearsArray = [];
    for (let year = maxYear; year >= minYear; year--) {
      yearsArray.push(year);
    }
    return yearsArray;
  }, [minYear, maxYear]);

  const handleMonthSelect = (monthIndex: number) => {
    setSelectedMonth(monthIndex);
    // Clamp the year so a stray non-numeric state can never emit "NaN-MM".
    const safeYear = Number.isFinite(selectedYear) ? selectedYear : new Date().getFullYear();
    const formattedDate = `${safeYear}-${String(monthIndex + 1).padStart(2, '0')}`;
    onChange(formattedDate);
    setOpen(false);
  };

  const displayValue = (() => {
    const parsed = parseYm(value);
    if (parsed) return `${months[parsed.m]} ${parsed.y}`;
    // Free-text / bare-year value (e.g. from a PDF import) — show it verbatim
    // instead of rendering "undefined <text>".
    return value || placeholder;
  })();

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          disabled={disabled}
          className={cn(
            'w-full justify-start text-left font-normal',
            !value && 'text-muted-foreground',
            isRTL && 'flex-row-reverse'
          )}
        >
          <CalendarIcon className={cn('mr-2 h-4 w-4', isRTL && 'ml-2 mr-0')} />
          <span>{displayValue}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="w-auto overflow-y-auto p-4"
        align="start"
        avoidCollisions
        collisionPadding={12}
        // Hard viewport constraint: when the popover flips upward near the
        // bottom of the screen its TOP (the recent years 2023+…) used to
        // render above the viewport, unreachable. Radix exposes the space
        // actually available on the chosen side — cap the content to it and
        // scroll internally instead of overflowing off-screen.
        style={{
          maxHeight: 'min(var(--radix-popover-content-available-height, 70vh), 480px)',
        }}
      >
        <div className="space-y-4">
          {/* Year Selector */}
          <div>
            <label className={cn('text-sm font-medium mb-2 block', isRTL && 'text-right')}>
              {isRTL ? 'السنة' : 'Year'}
            </label>
            <div ref={yearListRef} className="grid grid-cols-4 gap-2 max-h-48 overflow-y-auto p-1">
              {years.map((year) => (
                <Button
                  key={year}
                  variant={selectedYear === year ? 'default' : 'outline'}
                  size="sm"
                  className="h-8"
                  onClick={() => setSelectedYear(year)}
                >
                  {year}
                </Button>
              ))}
            </div>
          </div>
          
          {/* Month Selector */}
          <div>
            <label className={cn('text-sm font-medium mb-2 block', isRTL && 'text-right')}>
              {isRTL ? 'الشهر' : 'Month'}
            </label>
            <div className="grid grid-cols-3 gap-2">
              {months.map((month, index) => (
                <Button
                  key={index}
                  variant={selectedMonth === index ? 'default' : 'outline'}
                  size="sm"
                  className="h-9"
                  onClick={() => handleMonthSelect(index)}
                >
                  {month}
                </Button>
              ))}
            </div>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
