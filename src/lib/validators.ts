// CV Data Validators and Formatters

/**
 * Validates email format
 */
export function validateEmail(email: string): boolean {
  if (!email) return true; // Optional field
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return emailRegex.test(email);
}

/**
 * Validates phone number (international format)
 * Accepts: +1234567890, +12 345 678 90, +1-234-567-890, etc.
 */
export function validatePhone(phone: string): boolean {
  if (!phone) return true; // Optional field
  const phoneRegex = /^\+?[\d\s\-()]+$/;
  return phoneRegex.test(phone) && phone.replace(/\D/g, '').length >= 8;
}

/**
 * Validates URL format
 */
export function validateUrl(url: string): boolean {
  if (!url) return true; // Optional field
  try {
    new URL(url);
    return true;
  } catch {
    return false;
  }
}

/**
 * Formats phone number for display
 * Cleans and formats international phone numbers
 */
export function formatPhone(phone: string, locale: 'ar' | 'en' = 'en'): string {
  if (!phone) return '';

  // Remove all non-digit characters except +
  const cleaned = phone.replace(/[^\d+]/g, '');

  // If it starts with +, keep it
  if (cleaned.startsWith('+')) {
    return cleaned;
  }

  // Otherwise, add + prefix if it looks international
  if (cleaned.length > 10) {
    return `+${cleaned}`;
  }

  return cleaned;
}

/**
 * Formats date for display based on locale
 */
export function formatDate(
  date: string,
  locale: 'ar' | 'en' = 'en',
  format: 'short' | 'long' = 'short'
): string {
  if (!date) return '';

  try {
    const dateObj = new Date(date);
    const localeCode = locale === 'ar' ? 'ar-EG' : 'en-US';

    if (format === 'short') {
      return dateObj.toLocaleDateString(localeCode, {
        year: 'numeric',
        month: 'short',
      });
    }

    return dateObj.toLocaleDateString(localeCode, {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
  } catch {
    return date;
  }
}

/**
 * Formats month-year date (for education/experience)
 */
export function formatMonthYear(
  month: string,
  year: string,
  locale: 'ar' | 'en' = 'en'
): string {
  if (!month || !year) return year || '';

  const monthNames: { [key: string]: { en: string; ar: string } } = {
    '01': { en: 'Jan', ar: 'يناير' },
    '02': { en: 'Feb', ar: 'فبراير' },
    '03': { en: 'Mar', ar: 'مارس' },
    '04': { en: 'Apr', ar: 'أبريل' },
    '05': { en: 'May', ar: 'مايو' },
    '06': { en: 'Jun', ar: 'يونيو' },
    '07': { en: 'Jul', ar: 'يوليو' },
    '08': { en: 'Aug', ar: 'أغسطس' },
    '09': { en: 'Sep', ar: 'سبتمبر' },
    '10': { en: 'Oct', ar: 'أكتوبر' },
    '11': { en: 'Nov', ar: 'نوفمبر' },
    '12': { en: 'Dec', ar: 'ديسمبر' },
  };

  const monthName = monthNames[month]?.[locale] || month;
  return locale === 'ar' ? `${monthName} ${year}` : `${monthName} ${year}`;
}

/**
 * Validates required CV fields
 */
export function validateCvData(cvData: any): {
  isValid: boolean;
  errors: string[];
} {
  const errors: string[] = [];

  // Required fields
  if (!cvData.fullName || cvData.fullName.trim().length < 2) {
    errors.push('Full name is required (minimum 2 characters)');
  }

  if (!cvData.jobTitle || cvData.jobTitle.trim().length < 2) {
    errors.push('Job title is required (minimum 2 characters)');
  }

  // Email validation
  if (cvData.contactInfo?.email && !validateEmail(cvData.contactInfo.email)) {
    errors.push('Invalid email format');
  }

  // Phone validation
  if (cvData.contactInfo?.phone && !validatePhone(cvData.contactInfo.phone)) {
    errors.push('Invalid phone number format');
  }

  // URL validations
  if (cvData.contactInfo?.linkedin && !validateUrl(cvData.contactInfo.linkedin)) {
    errors.push('Invalid LinkedIn URL');
  }

  if (cvData.contactInfo?.github && !validateUrl(cvData.contactInfo.github)) {
    errors.push('Invalid GitHub URL');
  }

  if (cvData.contactInfo?.website && !validateUrl(cvData.contactInfo.website)) {
    errors.push('Invalid website URL');
  }

  return {
    isValid: errors.length === 0,
    errors,
  };
}

/**
 * Sanitizes HTML content (basic XSS protection)
 */
export function sanitizeHtml(html: string): string {
  if (!html) return '';

  // Allow only safe HTML tags
  const allowedTags = ['p', 'br', 'strong', 'b', 'em', 'i', 'u', 'ul', 'ol', 'li', 'a', 'span'];
  const tagRegex = /<\/?([a-z][a-z0-9]*)\b[^>]*>/gi;

  // Strip dangerous event handler attributes
  const stripEventHandlers = (tag: string): string => {
    return tag.replace(/\s+on\w+\s*=\s*(["'][^"']*["']|\S+)/gi, '');
  };

  return html.replace(tagRegex, (match, tag) => {
    if (allowedTags.includes(tag.toLowerCase())) {
      let sanitized = stripEventHandlers(match);
      // For links, ensure they don't have javascript: protocol
      if (tag.toLowerCase() === 'a') {
        sanitized = sanitized.replace(/href\s*=\s*["']\s*javascript:/gi, 'href="');
      }
      return sanitized;
    }
    return '';
  });
}
