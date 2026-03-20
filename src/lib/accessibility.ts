// Accessibility Utilities for CV Builder

/**
 * Generates accessible label for form inputs
 */
export function getAriaLabel(field: string, locale: 'ar' | 'en' = 'en'): string {
  const labels: { [key: string]: { en: string; ar: string } } = {
    fullName: { en: 'Full name', ar: 'الاسم الكامل' },
    jobTitle: { en: 'Job title', ar: 'المسمى الوظيفي' },
    email: { en: 'Email address', ar: 'البريد الإلكتروني' },
    phone: { en: 'Phone number', ar: 'رقم الهاتف' },
    location: { en: 'Location', ar: 'الموقع' },
    summary: { en: 'Professional summary', ar: 'الملخص المهني' },
    company: { en: 'Company name', ar: 'اسم الشركة' },
    degree: { en: 'Degree', ar: 'الدرجة العلمية' },
    institution: { en: 'Institution', ar: 'المؤسسة التعليمية' },
    skill: { en: 'Skill', ar: 'المهارة' },
    language: { en: 'Language', ar: 'اللغة' },
    proficiency: { en: 'Proficiency level', ar: 'مستوى الإتقان' },
    certificate: { en: 'Certificate name', ar: 'اسم الشهادة' },
    issuer: { en: 'Issuer', ar: 'الجهة المانحة' },
    project: { en: 'Project name', ar: 'اسم المشروع' },
    description: { en: 'Description', ar: 'الوصف' },
  };

  return labels[field]?.[locale] || field;
}

/**
 * Generates ARIA description for sections
 */
export function getSectionAriaDescription(
  section: string,
  locale: 'ar' | 'en' = 'en'
): string {
  const descriptions: { [key: string]: { en: string; ar: string } } = {
    personal: {
      en: 'Personal information and contact details',
      ar: 'المعلومات الشخصية وبيانات الاتصال',
    },
    summary: {
      en: 'Professional summary and career objectives',
      ar: 'الملخص المهني والأهداف الوظيفية',
    },
    experience: {
      en: 'Work experience and employment history',
      ar: 'الخبرات العملية والتوظيف السابق',
    },
    education: {
      en: 'Educational background and qualifications',
      ar: 'الخلفية التعليمية والمؤهلات',
    },
    skills: {
      en: 'Professional skills and competencies',
      ar: 'المهارات والكفاءات المهنية',
    },
    languages: {
      en: 'Language proficiency',
      ar: 'إتقان اللغات',
    },
    certificates: {
      en: 'Professional certifications and licenses',
      ar: 'الشهادات المهنية والتراخيص',
    },
    projects: {
      en: 'Projects and portfolio work',
      ar: 'المشاريع وأعمال سابقة',
    },
  };

  return descriptions[section]?.[locale] || '';
}

/**
 * Keyboard navigation handler for form inputs
 * Returns true if navigation should be handled
 */
export function handleKeyboardNavigation(
  event: React.KeyboardEvent,
  direction: 'next' | 'previous' | 'both' = 'both'
): boolean {
  const key = event.key;

  // Tab navigation
  if (key === 'Tab') {
    if (direction === 'next' && !event.shiftKey) return true;
    if (direction === 'previous' && event.shiftKey) return true;
    if (direction === 'both') return true;
  }

  // Arrow key navigation
  if (key === 'ArrowDown' && direction !== 'previous') {
    event.preventDefault();
    return true;
  }

  if (key === 'ArrowUp' && direction !== 'next') {
    event.preventDefault();
    return true;
  }

  return false;
}

/**
 * Focus management utilities
 */
export const focusUtils = {
  /**
   * Trap focus within a modal or dialog
   */
  trapFocus: (containerRef: HTMLElement | null) => {
    if (!containerRef) return () => {};

    const focusableElements = containerRef.querySelectorAll<HTMLElement>(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
    );

    const firstElement = focusableElements[0];
    const lastElement = focusableElements[focusableElements.length - 1];

    const handleTabKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;

      if (e.shiftKey) {
        // Shift + Tab
        if (document.activeElement === firstElement) {
          e.preventDefault();
          lastElement?.focus();
        }
      } else {
        // Tab
        if (document.activeElement === lastElement) {
          e.preventDefault();
          firstElement?.focus();
        }
      }
    };

    containerRef.addEventListener('keydown', handleTabKey);

    // Return cleanup function
    return () => {
      containerRef.removeEventListener('keydown', handleTabKey);
    };
  },

  /**
   * Focus first invalid field in a form
   */
  focusFirstInvalid: (formRef: HTMLElement | null) => {
    if (!formRef) return;

    const invalidElement = formRef.querySelector<HTMLElement>(
      '[aria-invalid="true"], .error, .is-invalid'
    );

    invalidElement?.focus();
  },

  /**
   * Announce message to screen readers
   */
  announce: (message: string, priority: 'polite' | 'assertive' = 'polite') => {
    const announcement = document.createElement('div');
    announcement.setAttribute('role', 'status');
    announcement.setAttribute('aria-live', priority);
    announcement.setAttribute('aria-atomic', 'true');
    announcement.className = 'sr-only';
    announcement.textContent = message;

    document.body.appendChild(announcement);

    // Remove after announcement
    setTimeout(() => {
      document.body.removeChild(announcement);
    }, 1000);
  },
};

/**
 * Screen reader only class (add to global CSS)
 */
export const SR_ONLY_CLASS = 'sr-only';

/**
 * Get contrast ratio between two colors (for WCAG compliance)
 * Returns ratio between 1 and 21
 */
export function getContrastRatio(color1: string, color2: string): number {
  const getLuminance = (hex: string): number => {
    const rgb = parseInt(hex.slice(1), 16);
    const r = (rgb >> 16) & 0xff;
    const g = (rgb >> 8) & 0xff;
    const b = (rgb >> 0) & 0xff;

    const [rs, gs, bs] = [r, g, b].map((c) => {
      const sRGB = c / 255;
      return sRGB <= 0.03928 ? sRGB / 12.92 : Math.pow((sRGB + 0.055) / 1.055, 2.4);
    });

    return 0.2126 * rs + 0.7152 * gs + 0.0722 * bs;
  };

  const lum1 = getLuminance(color1);
  const lum2 = getLuminance(color2);

  const lighter = Math.max(lum1, lum2);
  const darker = Math.min(lum1, lum2);

  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Check if color combination meets WCAG AA standards
 */
export function meetsWCAG(
  color1: string,
  color2: string,
  level: 'AA' | 'AAA' = 'AA',
  largeText: boolean = false
): boolean {
  const ratio = getContrastRatio(color1, color2);

  if (level === 'AAA') {
    return largeText ? ratio >= 4.5 : ratio >= 7;
  }

  // AA standard
  return largeText ? ratio >= 3 : ratio >= 4.5;
}
