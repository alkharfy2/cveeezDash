# Upgrade Plan: CV Builder Enhancement
**Generated**: 2025-11-09
**Target**: Cloud AI Prompt — Resume Builder Upgrade (AR/EN, No DB Changes)

---

## Overview

This document provides a **detailed, batched implementation plan** for upgrading the CV Builder to meet the target specification. All tasks are organized into **8 phases** with clear dependencies, estimates, and acceptance criteria.

**Total Estimated Effort**: 10-12 days (1 senior full-stack developer)

---

## Implementation Principles

1. ✅ **No Database Changes** — Use adapters and frontend state extensions
2. ✅ **No Storage Changes** — Keep existing file hosting/image handling
3. ✅ **PDF Export Only** — No Word/HTML exports
4. ✅ **Backward Compatible** — Preserve existing functionality
5. ✅ **Small PRs** — Each phase = 1-3 PRs, fully tested
6. ✅ **Bilingual** — Arabic & English in all features
7. ✅ **Low Risk** — Incremental improvements, no rewrites

---

## Phase Overview

| Phase | Focus Area | Priority | Effort | Risk | Dependencies |
|-------|-----------|----------|--------|------|--------------|
| 01 | Autosave Hardening | HIGH | 0.5 days | LOW | None |
| 02 | Live Preview Fidelity | HIGH | 1 day | MEDIUM | None |
| 03 | Per-Section AI Suggestions | HIGH | 2 days | MEDIUM | None |
| 04 | Rich Text Editor | HIGH | 1.5 days | LOW | Phase 02 |
| 05 | PDF Quality (300 DPI) | HIGH | 1 day | MEDIUM | Phase 02 |
| 06 | Optional Sections (Languages/Certs/Projects) | MEDIUM | 2 days | LOW | None |
| 07 | i18n, Validation, Accessibility | MEDIUM | 2 days | LOW | Phase 04 |
| 08 | Testing & QA | MEDIUM | 2 days | LOW | All phases |

---

## Phase 01: Autosave Hardening

### 🎯 Objective

Improve existing autosave to handle edge cases and provide better user feedback.

### ✅ Current State

- Autosave to localStorage every 2 seconds (debounced)
- 24-hour TTL on drafts
- Restores on page load if within TTL

**File**: `/src/app/dashboard/cv-ai/page.tsx:86-100`

### ❌ Gaps

1. No visual "Saved" indicator
2. No offline/online handling
3. No conflict resolution (multiple tabs)
4. No save on blur/tab change/unload

### 📋 Tasks

#### Task 1.1: Add Save Status Indicator (2 hours)

**File**: `/src/app/dashboard/cv-ai/page.tsx`

```typescript
// Add state
const [saveStatus, setSaveStatus] = useState<'saved' | 'saving' | 'unsaved'>('saved');

// Update autosave useEffect
useEffect(() => {
  if (!fromTask && prompt.trim()) {
    setSaveStatus('unsaved');
    const timer = setTimeout(() => {
      setSaveStatus('saving');
      const draft = { /* ... */ };
      localStorage.setItem('cv-ai-draft', JSON.stringify(draft));
      setSaveStatus('saved');
    }, 2000);
    return () => clearTimeout(timer);
  }
}, [prompt, photo, selectedTemplate, /* ... */]);

// Add UI indicator (near header)
{saveStatus === 'saved' && (
  <span className="text-xs text-green-600 flex items-center gap-1">
    <CheckCircle className="w-3 h-3" />
    {dir === 'rtl' ? 'تم الحفظ' : 'Saved'}
  </span>
)}
{saveStatus === 'saving' && (
  <span className="text-xs text-gray-500 flex items-center gap-1">
    <Loader2 className="w-3 h-3 animate-spin" />
    {dir === 'rtl' ? 'جاري الحفظ...' : 'Saving...'}
  </span>
)}
```

**Translation Keys to Add** (`LanguageContext.tsx`):
```typescript
'cv_ai.save_status.saved': 'تم الحفظ',
'cv_ai.save_status.saving': 'جاري الحفظ...',
'cv_ai.save_status.unsaved': 'لم يتم الحفظ',
```

#### Task 1.2: Add Save on Blur/Unload (1 hour)

```typescript
// Add to /src/app/dashboard/cv-ai/page.tsx

useEffect(() => {
  const handleBeforeUnload = () => {
    if (prompt.trim() && !fromTask) {
      const draft = { /* ... */ };
      localStorage.setItem('cv-ai-draft', JSON.stringify(draft));
    }
  };

  window.addEventListener('beforeunload', handleBeforeUnload);
  return () => window.removeEventListener('beforeunload', handleBeforeUnload);
}, [prompt, photo, selectedTemplate, /* ... */]);
```

#### Task 1.3: Add Offline/Online Handling (1 hour)

```typescript
const [isOnline, setIsOnline] = useState(true);

useEffect(() => {
  const handleOnline = () => setIsOnline(true);
  const handleOffline = () => setIsOnline(false);

  window.addEventListener('online', handleOnline);
  window.addEventListener('offline', handleOffline);

  return () => {
    window.removeEventListener('online', handleOnline);
    window.removeEventListener('offline', handleOffline);
  };
}, []);

// Show warning when offline
{!isOnline && (
  <Alert variant="warning">
    <AlertCircle className="w-4 h-4" />
    {dir === 'rtl' ? 'لا يوجد اتصال بالإنترنت. التغييرات محفوظة محلياً.' : 'Offline. Changes saved locally.'}
  </Alert>
)}
```

### 📦 Deliverables

- ✅ Visual save status indicator
- ✅ Save on blur/tab change/unload
- ✅ Offline/online detection
- ✅ Updated translation keys

### ✅ Acceptance Criteria

- [ ] User sees "Saved" indicator within 2s of editing
- [ ] Draft persists when closing tab/browser
- [ ] Offline warning appears when network is lost
- [ ] Works in Arabic & English

### 📊 Effort: 4 hours (0.5 days)

---

## Phase 02: Live Preview Fidelity (Print-Accurate)

### 🎯 Objective

Ensure preview rendering exactly matches PDF export (fonts, spacing, line-height, margins).

### ✅ Current State

- Live preview renders selected template
- PDF export uses `html2canvas` + `jsPDF`
- ~90% fidelity (some minor differences)

### ❌ Gaps

1. Font sizes may differ (screen vs print)
2. Margin/padding inconsistencies
3. Line-height rendering differences
4. Bullet indentation mismatch

### 📋 Tasks

#### Task 2.1: Audit Template Styles (2 hours)

**Process**:
1. Open each template file
2. Search for hardcoded `font-size`, `margin`, `padding`, `line-height`
3. Replace with CSS variables from `/src/lib/cv-styles.ts`

**Example Fix** (`StandardCvTemplate.tsx`):

```typescript
// Before:
<h1 className="text-2xl font-bold">...</h1>

// After:
<h1 style={{ fontSize: `${getFontSize(fontSize).h1}px`, fontFamily: getFontFamily(fontFamily) }}>
  ...
</h1>
```

**Files to Audit**:
- `StandardCvTemplate.tsx`
- `ModernCvTemplate.tsx`
- `ExecutiveCvTemplate.tsx`
- `AtsCvTemplate.tsx`
- `SidebarCvTemplate.tsx`
- `TechCvTemplate.tsx`

#### Task 2.2: Create Unified CSS Tokens (2 hours)

**File**: `/src/lib/cv-styles.ts` (update existing)

```typescript
// Add print-specific overrides
export const printStyles = {
  pageBreakInside: 'avoid',
  pageBreakAfter: 'auto',
  orphans: 3,
  widows: 3,
};

// Ensure consistent spacing
export const spacing = {
  sectionGap: '16px',
  itemGap: '12px',
  paragraphGap: '8px',
  bulletIndent: '20px',
};

// Export CSS string for injection
export function getTemplateCSS(fontSize: string, lineHeight: string, fontFamily: string): string {
  const sizes = getFontSize(fontSize);
  return `
    * { font-family: ${getFontFamily(fontFamily)}; line-height: ${lineHeight}; }
    h1 { font-size: ${sizes.h1}px; }
    h2 { font-size: ${sizes.h2}px; }
    h3 { font-size: ${sizes.h3}px; }
    p, li { font-size: ${sizes.base}px; }
    section { margin-bottom: ${spacing.sectionGap}; }
    ul { padding-left: ${spacing.bulletIndent}; }
    @media print {
      * { page-break-inside: avoid; }
    }
  `;
}
```

#### Task 2.3: Inject CSS into Preview & PDF (2 hours)

**File**: `/src/app/dashboard/cv-ai/page.tsx`

```typescript
// Add to preview container
<div ref={cvRef} className="cv-preview">
  <style>{getTemplateCSS(fontSize, lineHeight, fontFamily)}</style>
  <TemplateComponent {...props} />
</div>

// Ensure PDF export uses same styles (already in html2canvas capture)
```

#### Task 2.4: Side-by-Side Preview vs PDF Test (2 hours)

**Manual Test**:
1. Generate CV with all sections filled
2. Export PDF
3. Open PDF and browser preview side-by-side
4. Compare:
   - Font sizes (measure with ruler)
   - Line spacing (count lines per section)
   - Margins (measure with ruler)
   - Bullet indentation
5. Document differences in `/docs/preview-pdf-comparison.md`

### 📦 Deliverables

- ✅ Unified CSS tokens across all templates
- ✅ Print-accurate preview rendering
- ✅ Documented known differences (if any)

### ✅ Acceptance Criteria

- [ ] All 6 templates use only CSS tokens (no hardcoded styles)
- [ ] Preview ≥95% matches PDF (measured by visual diff)
- [ ] Arabic text renders identically in preview and PDF
- [ ] Multi-page CVs break correctly

### 📊 Effort: 8 hours (1 day)

---

## Phase 03: Per-Section AI Suggestions

### 🎯 Objective

Add AI-powered "Improve", "Generate", and "Suggest" buttons to Profile Summary, Employment Responsibilities, and Skills sections.

### ✅ Current State

- Full CV generation via `aiCvBuilder` flow
- ATS scoring via `atsScoreCalculator` flow
- No per-section AI assistance

### ❌ Gaps

1. No "Improve/Shorten/Expand" for Profile Summary
2. No "Generate Responsibilities" for Employment entries
3. No "Suggest Skills" for role-based recommendations

### 📋 Tasks

#### Task 3.1: Create AI Flow — Profile Summary (3 hours)

**File**: `/src/ai/flows/suggest-profile-summary.ts` (new file)

```typescript
'use server';

import { ai } from '../genkit';
import { z } from 'zod';

const ProfileSummaryInputSchema = z.object({
  currentText: z.string().optional().describe('Existing summary text (if any)'),
  role: z.string().describe('Job role/title'),
  yearsExperience: z.number().describe('Years of experience'),
  domain: z.string().describe('Industry/domain (e.g., Software, Healthcare, Finance)'),
  language: z.enum(['en', 'ar']).describe('Output language'),
  action: z.enum(['improve', 'shorten', 'expand']).describe('Transformation type'),
});

const ProfileSummaryOutputSchema = z.object({
  summary: z.string().describe('Generated or improved professional summary (2-3 sentences)'),
});

export type ProfileSummaryInput = z.infer<typeof ProfileSummaryInputSchema>;
export type ProfileSummaryOutput = z.infer<typeof ProfileSummaryOutputSchema>;

export const suggestProfileSummary = ai.defineFlow(
  {
    name: 'suggestProfileSummary',
    inputSchema: ProfileSummaryInputSchema,
    outputSchema: ProfileSummaryOutputSchema,
  },
  async (input) => {
    const languageInstruction = input.language === 'ar'
      ? 'اكتب الملخص باللغة العربية بالكامل.'
      : 'Write the summary in English.';

    let actionPrompt = '';
    if (input.action === 'improve') {
      actionPrompt = `Improve the following summary by making it more impactful, using strong action verbs and quantifiable achievements:\n"${input.currentText}"`;
    } else if (input.action === 'shorten') {
      actionPrompt = `Shorten the following summary to 1-2 sentences while keeping key strengths:\n"${input.currentText}"`;
    } else if (input.action === 'expand') {
      actionPrompt = input.currentText
        ? `Expand the following summary to 3-4 sentences, adding more details about skills and achievements:\n"${input.currentText}"`
        : `Create a compelling 3-4 sentence professional summary for a ${input.role} with ${input.yearsExperience} years of experience in ${input.domain}.`;
    }

    const result = await ai.generate({
      model: 'googleai/gemini-2.5-flash',
      prompt: `
You are a professional CV writer specializing in impactful, ATS-friendly summaries.

Task: ${actionPrompt}

Requirements:
- Use strong action verbs (led, developed, achieved, increased, implemented)
- Include quantifiable achievements (percentages, numbers, metrics) when possible
- Highlight 2-3 key strengths or specializations
- Keep it concise: 2-3 sentences (50-150 words)
- Make it compelling and results-focused

${languageInstruction}

Context:
- Role: ${input.role}
- Experience: ${input.yearsExperience} years
- Domain: ${input.domain}

Return ONLY the improved summary text, no additional commentary.
      `,
      config: {
        temperature: 0.3, // Low for consistency
        maxOutputTokens: 200,
      },
      output: {
        schema: ProfileSummaryOutputSchema,
      },
    });

    return result.output!;
  }
);
```

#### Task 3.2: Create AI Flow — Responsibilities (3 hours)

**File**: `/src/ai/flows/suggest-responsibilities.ts` (new file)

```typescript
'use server';

import { ai } from '../genkit';
import { z } from 'zod';

const ResponsibilitiesInputSchema = z.object({
  jobTitle: z.string().describe('Job title'),
  company: z.string().describe('Company name'),
  stack: z.array(z.string()).optional().describe('Technologies/tools used'),
  seniority: z.enum(['junior', 'mid', 'senior', 'lead']).describe('Seniority level'),
  highlights: z.string().optional().describe('Key achievements or projects'),
  language: z.enum(['en', 'ar']).describe('Output language'),
});

const ResponsibilitiesOutputSchema = z.object({
  responsibilities: z.array(z.string()).describe('5-7 achievement-focused bullet points'),
});

export type ResponsibilitiesInput = z.infer<typeof ResponsibilitiesInputSchema>;
export type ResponsibilitiesOutput = z.infer<typeof ResponsibilitiesOutputSchema>;

export const suggestResponsibilities = ai.defineFlow(
  {
    name: 'suggestResponsibilities',
    inputSchema: ResponsibilitiesInputSchema,
    outputSchema: ResponsibilitiesOutputSchema,
  },
  async (input) => {
    const languageInstruction = input.language === 'ar'
      ? 'اكتب المسؤوليات باللغة العربية.'
      : 'Write responsibilities in English.';

    const stackText = input.stack?.length ? `Technologies: ${input.stack.join(', ')}` : '';
    const highlightsText = input.highlights ? `Key achievements: ${input.highlights}` : '';

    const result = await ai.generate({
      model: 'googleai/gemini-2.5-flash',
      prompt: `
You are an expert CV writer creating impactful, achievement-focused responsibility bullet points.

Task: Generate 5-7 bullet points for the following role:

Job Title: ${input.jobTitle}
Company: ${input.company}
Seniority: ${input.seniority}
${stackText}
${highlightsText}

Requirements:
- Start each bullet with a strong ACTION VERB (Led, Developed, Achieved, Increased, Implemented, Designed, Reduced, etc.)
- Focus on ACHIEVEMENTS and IMPACT, not just duties
- Include quantifiable results (percentages, numbers, metrics, time savings) wherever possible
- Be specific and relevant to the role
- Keep each bullet point to 1-2 lines (10-20 words)
- Use ATS-friendly keywords for ${input.jobTitle}

${languageInstruction}

Examples of good bullet points:
- "Developed and deployed 15+ React applications serving 100K+ active users"
- "Led cross-functional team of 8 developers, delivering projects 30% faster"
- "Reduced server response time by 45% through database query optimization"
- "Implemented CI/CD pipeline reducing deployment time from 2 hours to 15 minutes"

Return ONLY the bullet points as an array, no additional commentary.
      `,
      config: {
        temperature: 0.4,
        maxOutputTokens: 400,
      },
      output: {
        schema: ResponsibilitiesOutputSchema,
      },
    });

    return result.output!;
  }
);
```

#### Task 3.3: Create AI Flow — Skills Suggestions (2 hours)

**File**: `/src/ai/flows/suggest-skills.ts` (new file)

```typescript
'use server';

import { ai } from '../genkit';
import { z } from 'zod';

const SkillsInputSchema = z.object({
  role: z.string().describe('Job role/title'),
  domain: z.string().describe('Industry/domain'),
  currentSkills: z.array(z.string()).optional().describe('Existing skills to enhance'),
  language: z.enum(['en', 'ar']).describe('Output language'),
});

const SkillsOutputSchema = z.object({
  skills: z.array(
    z.object({
      name: z.string().describe('Skill name'),
      level: z.enum(['Beginner', 'Intermediate', 'Advanced', 'Expert']).describe('Suggested proficiency'),
      category: z.string().optional().describe('Skill category (e.g., Programming, Soft Skills)'),
    })
  ).describe('10-15 relevant skills'),
});

export type SkillsInput = z.infer<typeof SkillsInputSchema>;
export type SkillsOutput = z.infer<typeof SkillsOutputSchema>;

export const suggestSkills = ai.defineFlow(
  {
    name: 'suggestSkills',
    inputSchema: SkillsInputSchema,
    outputSchema: SkillsOutputSchema,
  },
  async (input) => {
    const languageInstruction = input.language === 'ar'
      ? 'أسماء المهارات يمكن أن تكون بالإنجليزية (للمصطلحات التقنية) أو العربية حسب الشيوع.'
      : 'Skill names should be in English.';

    const currentSkillsText = input.currentSkills?.length
      ? `Current skills: ${input.currentSkills.join(', ')}`
      : '';

    const result = await ai.generate({
      model: 'googleai/gemini-2.5-flash',
      prompt: `
You are a career consultant identifying essential skills for a specific role.

Task: Suggest 10-15 relevant skills for the following role:

Role: ${input.role}
Domain: ${input.domain}
${currentSkillsText}

Requirements:
- Prioritize technical/hard skills over soft skills
- Include specific tools, technologies, frameworks, languages
- Suggest realistic proficiency levels (Beginner/Intermediate/Advanced/Expert)
- Group skills by category if applicable (Programming, Tools, Soft Skills, etc.)
- Be specific: instead of "Programming", list "JavaScript", "Python", "Java"
- Use industry-standard terminology for ATS compatibility

${languageInstruction}

Example output for "Software Engineer" in "Web Development":
- JavaScript (Advanced)
- React (Advanced)
- Node.js (Intermediate)
- TypeScript (Intermediate)
- Git (Advanced)
- RESTful APIs (Advanced)
- Problem Solving (Expert)
- Team Collaboration (Advanced)

Return ONLY the structured skills array, no additional commentary.
      `,
      config: {
        temperature: 0.35,
        maxOutputTokens: 300,
      },
      output: {
        schema: SkillsOutputSchema,
      },
    });

    return result.output!;
  }
);
```

#### Task 3.4: Integrate AI Buttons into UI (4 hours)

**File**: `/src/app/dashboard/cv-ai/page.tsx`

```typescript
// Import new flows
import { suggestProfileSummary, ProfileSummaryInput } from '@/ai/flows/suggest-profile-summary';
import { suggestResponsibilities, ResponsibilitiesInput } from '@/ai/flows/suggest-responsibilities';
import { suggestSkills, SkillsInput } from '@/ai/flows/suggest-skills';

// Add state for AI suggestions
const [aiSuggestion, setAiSuggestion] = useState<string | string[] | null>(null);
const [showAiSuggestionModal, setShowAiSuggestionModal] = useState(false);
const [aiSuggestionType, setAiSuggestionType] = useState<'summary' | 'responsibilities' | 'skills'>('summary');
const [isGeneratingAiSuggestion, setIsGeneratingAiSuggestion] = useState(false);

// Handler for Profile Summary AI
const handleImproveSummary = async (action: 'improve' | 'shorten' | 'expand') => {
  setIsGeneratingAiSuggestion(true);
  try {
    const input: ProfileSummaryInput = {
      currentText: cvData?.summary || '',
      role: cvData?.jobTitle || 'Professional',
      yearsExperience: estimateYearsExperience(cvData?.experiences || []),
      domain: 'General',
      language: outputLanguage,
      action,
    };
    const result = await suggestProfileSummary(input);
    setAiSuggestion(result.summary);
    setAiSuggestionType('summary');
    setShowAiSuggestionModal(true);
  } catch (error) {
    toast({
      title: dir === 'rtl' ? 'خطأ' : 'Error',
      description: dir === 'rtl' ? 'فشل في إنشاء الاقتراح' : 'Failed to generate suggestion',
      variant: 'destructive',
    });
  } finally {
    setIsGeneratingAiSuggestion(false);
  }
};

// Helper to estimate years of experience
const estimateYearsExperience = (experiences: any[]): number => {
  if (!experiences.length) return 0;
  const earliest = experiences.reduce((min, exp) => {
    const year = parseInt(exp.startYear || exp.startDate?.split(' ')[1] || '2024');
    return year < min ? year : min;
  }, new Date().getFullYear());
  return new Date().getFullYear() - earliest;
};

// Handler for Responsibilities AI (per employment entry)
const handleGenerateResponsibilities = async (index: number) => {
  const experience = cvData?.experiences[index];
  if (!experience) return;

  setIsGeneratingAiSuggestion(true);
  try {
    const input: ResponsibilitiesInput = {
      jobTitle: experience.jobTitle,
      company: experience.company,
      stack: [], // Could extract from skills
      seniority: 'mid', // Could infer from years
      language: outputLanguage,
    };
    const result = await suggestResponsibilities(input);
    setAiSuggestion(result.responsibilities);
    setAiSuggestionType('responsibilities');
    setShowAiSuggestionModal(true);
    // Store index for later insertion
    (window as any).__aiTargetIndex = index;
  } catch (error) {
    toast({ /* error handling */ });
  } finally {
    setIsGeneratingAiSuggestion(false);
  }
};

// Handler for Skills AI
const handleSuggestSkills = async () => {
  setIsGeneratingAiSuggestion(true);
  try {
    const input: SkillsInput = {
      role: cvData?.jobTitle || 'Professional',
      domain: 'General',
      currentSkills: cvData?.skills?.map(s => typeof s === 'string' ? s : s.name) || [],
      language: outputLanguage,
    };
    const result = await suggestSkills(input);
    setAiSuggestion(result.skills.map(s => s.name));
    setAiSuggestionType('skills');
    setShowAiSuggestionModal(true);
  } catch (error) {
    toast({ /* error handling */ });
  } finally {
    setIsGeneratingAiSuggestion(false);
  }
};
```

**Add AI Buttons to UI** (in split-screen builder):

```typescript
// Profile Summary section
<div className="flex items-center gap-2 mb-2">
  <Label>{dir === 'rtl' ? 'الملخص المهني' : 'Professional Summary'}</Label>
  <Button
    size="sm"
    variant="ghost"
    onClick={() => handleImproveSummary('improve')}
    disabled={isGeneratingAiSuggestion}
  >
    <Sparkles className="w-3 h-3 mr-1" />
    {dir === 'rtl' ? 'تحسين' : 'Improve'}
  </Button>
  <Button
    size="sm"
    variant="ghost"
    onClick={() => handleImproveSummary('shorten')}
    disabled={isGeneratingAiSuggestion}
  >
    {dir === 'rtl' ? 'اختصار' : 'Shorten'}
  </Button>
  <Button
    size="sm"
    variant="ghost"
    onClick={() => handleImproveSummary('expand')}
    disabled={isGeneratingAiSuggestion}
  >
    {dir === 'rtl' ? 'توسيع' : 'Expand'}
  </Button>
</div>

// Employment responsibilities section (per entry)
<Button
  size="sm"
  variant="outline"
  onClick={() => handleGenerateResponsibilities(index)}
  disabled={isGeneratingAiSuggestion}
>
  <Sparkles className="w-3 h-3 mr-1" />
  {dir === 'rtl' ? 'إنشاء المسؤوليات' : 'Generate Responsibilities'}
</Button>

// Skills section
<Button
  size="sm"
  variant="outline"
  onClick={handleSuggestSkills}
  disabled={isGeneratingAiSuggestion}
>
  <Sparkles className="w-3 h-3 mr-1" />
  {dir === 'rtl' ? 'اقتراح مهارات' : 'Suggest Skills'}
</Button>
```

#### Task 3.5: Create AI Suggestion Modal with Diff View (2 hours)

**Component**: `/src/components/cv-builder/AiSuggestionModal.tsx` (new file)

```typescript
'use client';

import React from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useLanguage } from '@/contexts/LanguageContext';

interface AiSuggestionModalProps {
  open: boolean;
  onClose: () => void;
  suggestion: string | string[];
  type: 'summary' | 'responsibilities' | 'skills';
  onInsert: () => void;
  onReplace: () => void;
  onAppend?: () => void;
}

export default function AiSuggestionModal({
  open,
  onClose,
  suggestion,
  type,
  onInsert,
  onReplace,
  onAppend,
}: AiSuggestionModalProps) {
  const { dir, t } = useLanguage();

  const renderSuggestion = () => {
    if (Array.isArray(suggestion)) {
      return (
        <ul className="list-disc list-inside space-y-1">
          {suggestion.map((item, i) => (
            <li key={i}>{item}</li>
          ))}
        </ul>
      );
    }
    return <p className="whitespace-pre-wrap">{suggestion}</p>;
  };

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="max-w-2xl" dir={dir}>
        <DialogHeader>
          <DialogTitle>
            {dir === 'rtl' ? 'اقتراح الذكاء الاصطناعي' : 'AI Suggestion'}
          </DialogTitle>
        </DialogHeader>

        <div className="bg-gray-50 p-4 rounded-md max-h-96 overflow-y-auto">
          {renderSuggestion()}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {dir === 'rtl' ? 'إلغاء' : 'Cancel'}
          </Button>
          <Button variant="secondary" onClick={onInsert}>
            {dir === 'rtl' ? 'إدراج' : 'Insert'}
          </Button>
          <Button onClick={onReplace}>
            {dir === 'rtl' ? 'استبدال' : 'Replace'}
          </Button>
          {onAppend && (
            <Button variant="secondary" onClick={onAppend}>
              {dir === 'rtl' ? 'إضافة' : 'Append'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
```

### 📦 Deliverables

- ✅ 3 new AI flows (Profile/Responsibilities/Skills)
- ✅ AI suggestion buttons in UI
- ✅ Diff modal with Insert/Replace/Append actions
- ✅ Bilingual support (Arabic/English)

### ✅ Acceptance Criteria

- [ ] Profile Summary has Improve/Shorten/Expand buttons
- [ ] Employment entries have "Generate Responsibilities" button
- [ ] Skills section has "Suggest Skills" button
- [ ] AI suggestions appear in modal with 3 action options
- [ ] Works in Arabic and English output
- [ ] Temperature ≤0.4 for consistency

### 📊 Effort: 14 hours (2 days)

---

## Phase 04: Rich Text Editor Integration

### 🎯 Objective

Replace plain textareas with a rich text editor (TinyMCE or Quill) for Profile Summary and Employment Descriptions.

### ✅ Current State

- Plain `<textarea>` for summary and descriptions
- No formatting options (bold/italic/lists)
- No word/char count

### ❌ Gaps

1. No rich text formatting
2. No word/char counter
3. No paste from Word cleanup
4. No RTL support in editor

### 📋 Tasks

#### Task 4.1: Choose & Install Rich Text Editor (1 hour)

**Recommendation**: **Quill** (lightweight, 43KB min+gzip)

**Alternative**: TinyMCE (heavier but more features)

```bash
npm install quill react-quill
npm install --save-dev @types/quill
```

**File**: `/package.json`

```json
{
  "dependencies": {
    "quill": "^2.0.2",
    "react-quill": "^2.0.0"
  }
}
```

#### Task 4.2: Create Rich Text Editor Component (3 hours)

**File**: `/src/components/cv-builder/RichTextEditor.tsx` (new file)

```typescript
'use client';

import React, { useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useLanguage } from '@/contexts/LanguageContext';
import 'react-quill/dist/quill.snow.css';

// Dynamic import for Quill (avoid SSR issues)
const ReactQuill = dynamic(() => import('react-quill'), { ssr: false });

interface RichTextEditorProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  minChars?: number;
  maxChars?: number;
  showWordCount?: boolean;
  dir?: 'ltr' | 'rtl';
}

export default function RichTextEditor({
  value,
  onChange,
  placeholder,
  minChars,
  maxChars,
  showWordCount = true,
  dir = 'ltr',
}: RichTextEditorProps) {
  const { language } = useLanguage();
  const quillRef = useRef<any>(null);

  // Quill modules (toolbar configuration)
  const modules = useMemo(
    () => ({
      toolbar: [
        ['bold', 'italic', 'underline'],
        [{ list: 'ordered' }, { list: 'bullet' }],
        ['link'],
        ['clean'],
      ],
    }),
    []
  );

  // Quill formats (allowed formats)
  const formats = ['bold', 'italic', 'underline', 'list', 'bullet', 'link'];

  // Character count (strip HTML tags)
  const charCount = value.replace(/<[^>]*>/g, '').trim().length;
  const wordCount = value
    .replace(/<[^>]*>/g, '')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0).length;

  const isOverLimit = maxChars && charCount > maxChars;
  const isUnderLimit = minChars && charCount < minChars;

  return (
    <div className="space-y-2">
      <div
        className={`border rounded-md ${isOverLimit ? 'border-red-500' : 'border-gray-300'}`}
        dir={dir}
      >
        <ReactQuill
          ref={quillRef}
          value={value}
          onChange={onChange}
          modules={modules}
          formats={formats}
          placeholder={placeholder}
          theme="snow"
          style={{ direction: dir }}
        />
      </div>

      {showWordCount && (
        <div className="flex justify-between text-xs text-gray-500">
          <span>
            {language === 'ar' ? 'الكلمات' : 'Words'}: {wordCount}
          </span>
          <span className={isOverLimit ? 'text-red-500' : isUnderLimit ? 'text-orange-500' : ''}>
            {language === 'ar' ? 'الأحرف' : 'Characters'}: {charCount}
            {maxChars && ` / ${maxChars}`}
          </span>
        </div>
      )}

      {isOverLimit && (
        <p className="text-xs text-red-500">
          {language === 'ar'
            ? `تجاوزت الحد الأقصى بـ ${charCount - maxChars!} حرف`
            : `Exceeded limit by ${charCount - maxChars!} characters`}
        </p>
      )}

      {isUnderLimit && (
        <p className="text-xs text-orange-500">
          {language === 'ar'
            ? `أضف ${minChars! - charCount} حرف على الأقل`
            : `Add at least ${minChars! - charCount} more characters`}
        </p>
      )}
    </div>
  );
}
```

#### Task 4.3: Integrate into Split-Screen Builder (2 hours)

**File**: `/src/components/cv-builder/SplitScreenCvBuilderV2.tsx`

```typescript
// Import RichTextEditor
import RichTextEditor from './RichTextEditor';

// Replace summary textarea
<RichTextEditor
  value={cvData.summary}
  onChange={(value) => handleCvDataChange('summary', value)}
  placeholder={dir === 'rtl' ? 'اكتب ملخصاً مهنياً...' : 'Write a professional summary...'}
  minChars={50}
  maxChars={500}
  dir={dir}
/>

// Replace employment description textareas (in loop)
{cvData.experiences.map((exp, index) => (
  <RichTextEditor
    key={index}
    value={exp.description || ''}
    onChange={(value) => handleCvDataChange(`experiences.${index}.description`, value)}
    placeholder={dir === 'rtl' ? 'وصف الوظيفة...' : 'Job description...'}
    maxChars={300}
    dir={dir}
  />
))}
```

#### Task 4.4: Update Templates to Render HTML (2 hours)

**All template files** (6 files):

```typescript
// Before:
<p>{cvData.summary}</p>

// After:
<div
  className="prose prose-sm"
  dangerouslySetInnerHTML={{ __html: cvData.summary }}
/>

// Add prose styles to handle HTML rendering (Tailwind Typography)
```

**Install Tailwind Typography** (if not present):

```bash
npm install @tailwindcss/typography
```

**File**: `/tailwind.config.js`

```javascript
module.exports = {
  plugins: [
    require('@tailwindcss/typography'),
  ],
};
```

#### Task 4.5: Add Paste from Word Cleanup (1 hour)

**File**: `/src/components/cv-builder/RichTextEditor.tsx`

```typescript
// Add to modules
clipboard: {
  matchVisual: false, // Disable default formatting on paste
},

// Add custom paste handler
const handlePaste = (e: ClipboardEvent) => {
  const clipboardData = e.clipboardData || (window as any).clipboardData;
  const pastedData = clipboardData.getData('text/html') || clipboardData.getData('text/plain');

  // Strip Word-specific tags
  const cleanedData = pastedData
    .replace(/<o:p>.*?<\/o:p>/gi, '') // Remove Office paragraph tags
    .replace(/<\/?span[^>]*>/gi, '') // Remove span tags
    .replace(/class="[^"]*"/gi, '') // Remove classes
    .replace(/style="[^"]*"/gi, ''); // Remove inline styles

  // Let Quill handle the cleaned HTML
  // (Quill automatically sanitizes based on allowed formats)
};

// Attach to Quill editor
useEffect(() => {
  if (quillRef.current) {
    const editor = quillRef.current.getEditor();
    editor.root.addEventListener('paste', handlePaste);
    return () => editor.root.removeEventListener('paste', handlePaste);
  }
}, []);
```

### 📦 Deliverables

- ✅ Quill rich text editor component
- ✅ Bold/italic/underline/lists/links toolbar
- ✅ Word/char counter (50-500 chars for summary)
- ✅ RTL support
- ✅ Paste from Word cleanup
- ✅ HTML rendering in all templates

### ✅ Acceptance Criteria

- [ ] Profile Summary uses rich text editor
- [ ] Employment descriptions use rich text editor
- [ ] Toolbar works in Arabic RTL mode
- [ ] Word count updates in real-time
- [ ] Validation warnings for min/max chars
- [ ] Pasted Word text is cleaned of formatting

### 📊 Effort: 9 hours (1.5 days)

---

## Phase 05: PDF Quality Enhancement (300 DPI)

### 🎯 Objective

Upgrade PDF export from 1.5× scale (≈113 DPI) to 4× scale (300 DPI) for print quality.

### ✅ Current State

- PDF export uses `html2canvas` with `scale: 1.5`
- JPEG compression at 0.85 quality
- A4 format with custom margins

**File**: `/src/app/dashboard/cv-ai/page.tsx:332-391`

### ❌ Gaps

1. 113 DPI too low for professional printing (need 300 DPI)
2. JPEG quality could be higher for print

### 📋 Tasks

#### Task 5.1: Increase html2canvas Scale to 4× (1 hour)

**File**: `/src/app/dashboard/cv-ai/page.tsx:332-391`

```typescript
// Find line 340 (approximately)
const canvas = await html2canvas(cvElement, {
  scale: 1.5, // ❌ OLD

  // Replace with:
  scale: 4, // ✅ NEW — 300 DPI (4 × 72 DPI screen default)

  useCORS: true,
  backgroundColor: '#ffffff',
  logging: false,
});
```

#### Task 5.2: Increase JPEG Quality (1 hour)

```typescript
// Find line ~355 (approximately)
const imgData = canvas.toDataURL('image/jpeg', 0.85); // ❌ OLD

// Replace with:
const imgData = canvas.toDataURL('image/jpeg', 0.95); // ✅ NEW — Higher quality for print
```

#### Task 5.3: Add Progress Indicator for Slow Rendering (2 hours)

**Rationale**: 300 DPI rendering may take 5-10 seconds; show progress to user.

```typescript
const handleDownloadPdf = async () => {
  setIsDownloading(true);

  // Show toast with progress
  toast({
    title: dir === 'rtl' ? 'جاري التصدير...' : 'Exporting...',
    description: dir === 'rtl' ? 'قد يستغرق هذا بضع ثوانٍ للجودة العالية' : 'This may take a few seconds for high quality',
  });

  try {
    // Add timeout warning if it takes too long
    const timeoutWarning = setTimeout(() => {
      toast({
        title: dir === 'rtl' ? 'لا يزال قيد المعالجة...' : 'Still processing...',
        description: dir === 'rtl' ? 'تصدير PDF عالي الجودة (300 DPI)' : 'Exporting high-quality PDF (300 DPI)',
      });
    }, 3000);

    // ... existing html2canvas and jsPDF code ...

    clearTimeout(timeoutWarning);

    toast({
      title: dir === 'rtl' ? 'تم التصدير بنجاح' : 'Export successful',
      description: dir === 'rtl' ? 'تم تحميل السيرة الذاتية بجودة طباعة (300 DPI)' : 'CV downloaded with print quality (300 DPI)',
    });
  } catch (error) {
    // ... error handling ...
  } finally {
    setIsDownloading(false);
  }
};
```

#### Task 5.4: Test File Size Impact & Optimize (2 hours)

**Process**:
1. Generate 3 test CVs (1-page, 2-page, 3-page)
2. Export with old settings (1.5× scale, 0.85 quality)
3. Export with new settings (4× scale, 0.95 quality)
4. Compare file sizes and rendering quality

**Expected Results**:
- File size increase: 2-4× larger (e.g., 200KB → 600KB)
- Rendering time increase: 2-3s → 5-10s
- Visual quality: Noticeable improvement in text sharpness

**If file size is too large** (>5MB), consider:
- Using PNG compression instead of JPEG
- Lowering JPEG quality to 0.90 (still better than 0.85)
- Adding file size optimization step

```typescript
// Optional: Add file size check
const estimatedSizeMB = (canvas.width * canvas.height * 4) / (1024 * 1024); // RGBA
if (estimatedSizeMB > 5) {
  console.warn('PDF may be large (>5MB). Consider optimizing.');
}
```

#### Task 5.5: Test Arabic Text Rendering in 300 DPI (2 hours)

**Process**:
1. Create CV with Arabic text in all sections
2. Export PDF with 300 DPI
3. Open in Adobe Acrobat Reader
4. Zoom to 200% and verify:
   - Arabic ligatures render correctly
   - Diacritics (تشكيل) are clear
   - Text is sharp and readable
5. Print test page on physical printer
6. Document any issues in `/docs/pdf-arabic-rendering-notes.md`

### 📦 Deliverables

- ✅ 300 DPI PDF export
- ✅ Increased JPEG quality to 0.95
- ✅ Progress indicator for slow rendering
- ✅ File size optimization (if needed)
- ✅ Arabic rendering validation

### ✅ Acceptance Criteria

- [ ] PDF export uses `scale: 4` (300 DPI)
- [ ] JPEG quality ≥0.95
- [ ] User sees progress toast during export
- [ ] File sizes are reasonable (<3MB for 2-page CV)
- [ ] Arabic text renders correctly in PDF

### 📊 Effort: 8 hours (1 day)

---

## Phase 06: Optional Sections (Languages, Certificates, Projects)

### 🎯 Objective

Add support for Languages, Certificates, and Projects sections without changing the database schema.

### ✅ Current State

- `AICVBuilderOutput` has: fullName, jobTitle, contactInfo, summary, experiences, education, skills
- Legacy `CvData` type has: projects, languages, awards (but not used in AI flow)

### ❌ Gaps

1. Languages section not in UI or AI output
2. Certificates section not in UI or AI output
3. Projects section not in UI (but exists in legacy type)

### 📋 Tasks

#### Task 6.1: Extend Data Types (1 hour)

**File**: `/src/lib/types.ts`

```typescript
// Add CvCertificate interface (if missing)
export interface CvCertificate {
  name: string;
  issuer: string;
  issueDate: string; // YYYY-MM or YYYY-MM-DD
  expiryDate?: string;
  credentialId?: string;
  verificationUrl?: string;
}

// Extend AICVBuilderOutput (in frontend state only, not DB)
export interface ExtendedCvData extends AICVBuilderOutput {
  languages?: CvLanguage[];      // From existing CvLanguage type
  certificates?: CvCertificate[];
  projects?: CvProject[];        // From existing CvProject type
}
```

**No database changes needed** — these fields will be serialized into existing JSON fields during save.

#### Task 6.2: Add Optional Sections to Split-Screen Builder (4 hours)

**File**: `/src/components/cv-builder/SplitScreenCvBuilderV2.tsx`

```typescript
// Add to sections state
const [sections, setSections] = useState<CVSection[]>([
  { id: 'personal', name: 'Personal details', nameAr: 'البيانات الشخصية', type: 'personal', collapsed: false, order: 0 },
  { id: 'education', name: 'Education', nameAr: 'التعليم', type: 'education', collapsed: false, order: 1 },
  { id: 'employment', name: 'Employment', nameAr: 'الخبرات العملية', type: 'employment', collapsed: false, order: 2 },
  { id: 'skills', name: 'Skills', nameAr: 'المهارات', type: 'skills', collapsed: false, order: 3 },

  // ✅ NEW OPTIONAL SECTIONS
  { id: 'languages', name: 'Languages', nameAr: 'اللغات', type: 'custom', collapsed: true, order: 4 },
  { id: 'certificates', name: 'Certificates', nameAr: 'الشهادات', type: 'custom', collapsed: true, order: 5 },
  { id: 'projects', name: 'Projects', nameAr: 'المشاريع', type: 'custom', collapsed: true, order: 6 },
]);

// Add state for optional sections
const [languages, setLanguages] = useState<CvLanguage[]>([]);
const [certificates, setCertificates] = useState<CvCertificate[]>([]);
const [projects, setProjects] = useState<CvProject[]>([]);
```

**Add Languages Section UI**:

```typescript
{/* Languages Section */}
{sections.find(s => s.id === 'languages') && !sections.find(s => s.id === 'languages')?.collapsed && (
  <div className="space-y-4">
    {languages.map((lang, index) => (
      <Card key={index}>
        <CardContent className="pt-4 space-y-3">
          <div>
            <Label>{dir === 'rtl' ? 'اللغة' : 'Language'}</Label>
            <Input
              value={lang.name}
              onChange={(e) => {
                const updated = [...languages];
                updated[index].name = e.target.value;
                setLanguages(updated);
              }}
              placeholder={dir === 'rtl' ? 'الإنجليزية' : 'English'}
            />
          </div>

          <div>
            <Label>{dir === 'rtl' ? 'مستوى الإتقان' : 'Proficiency'}</Label>
            <Select
              value={lang.proficiency}
              onValueChange={(value) => {
                const updated = [...languages];
                updated[index].proficiency = value as any;
                setLanguages(updated);
              }}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="Native">{dir === 'rtl' ? 'اللغة الأم' : 'Native'}</SelectItem>
                <SelectItem value="Fluent">{dir === 'rtl' ? 'طليق' : 'Fluent'}</SelectItem>
                <SelectItem value="Intermediate">{dir === 'rtl' ? 'متوسط' : 'Intermediate'}</SelectItem>
                <SelectItem value="Beginner">{dir === 'rtl' ? 'مبتدئ' : 'Beginner'}</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              const updated = languages.filter((_, i) => i !== index);
              setLanguages(updated);
            }}
          >
            <Trash2 className="w-3 h-3 mr-1" />
            {dir === 'rtl' ? 'حذف' : 'Delete'}
          </Button>
        </CardContent>
      </Card>
    ))}

    <Button
      variant="outline"
      onClick={() => setLanguages([...languages, { name: '', proficiency: 'Intermediate' }])}
    >
      {dir === 'rtl' ? '+ إضافة لغة' : '+ Add Language'}
    </Button>
  </div>
)}
```

**Add Certificates Section UI** (similar pattern):

```typescript
{/* Certificates Section */}
<div>
  <Label>{dir === 'rtl' ? 'اسم الشهادة' : 'Certificate Name'}</Label>
  <Input placeholder={dir === 'rtl' ? 'AWS Certified Solutions Architect' : 'AWS Certified Solutions Architect'} />
</div>

<div>
  <Label>{dir === 'rtl' ? 'الجهة المانحة' : 'Issuer'}</Label>
  <Input placeholder={dir === 'rtl' ? 'Amazon Web Services' : 'Amazon Web Services'} />
</div>

<div className="grid grid-cols-2 gap-4">
  <div>
    <Label>{dir === 'rtl' ? 'تاريخ الإصدار' : 'Issue Date'}</Label>
    <Input type="month" />
  </div>
  <div>
    <Label>{dir === 'rtl' ? 'تاريخ الانتهاء (اختياري)' : 'Expiry Date (optional)'}</Label>
    <Input type="month" />
  </div>
</div>

<div>
  <Label>{dir === 'rtl' ? 'رقم الاعتماد (اختياري)' : 'Credential ID (optional)'}</Label>
  <Input placeholder="ABC123XYZ" />
</div>
```

**Add Projects Section UI** (similar pattern):

```typescript
{/* Projects Section */}
<div>
  <Label>{dir === 'rtl' ? 'اسم المشروع' : 'Project Name'}</Label>
  <Input placeholder={dir === 'rtl' ? 'نظام إدارة المحتوى' : 'Content Management System'} />
</div>

<div>
  <Label>{dir === 'rtl' ? 'الوصف' : 'Description'}</Label>
  <Textarea
    maxLength={300}
    placeholder={dir === 'rtl' ? 'وصف المشروع والتقنيات المستخدمة...' : 'Project description and technologies used...'}
  />
</div>

<div>
  <Label>{dir === 'rtl' ? 'التقنيات' : 'Technologies'}</Label>
  <Input placeholder="React, Node.js, MongoDB" />
</div>

<div>
  <Label>{dir === 'rtl' ? 'الرابط (اختياري)' : 'Link (optional)'}</Label>
  <Input type="url" placeholder="https://github.com/username/project" />
</div>
```

#### Task 6.3: Add Optional Sections to Templates (4 hours)

**All template files** (6 files) — Example for `StandardCvTemplate.tsx`:

```typescript
{/* Languages Section */}
{cvData.languages && cvData.languages.length > 0 && (
  <section className="mb-6">
    <h2 className="text-lg font-bold mb-2" style={{ color: accentColor }}>
      {t('cv_section.languages')}
    </h2>
    <div className="space-y-2">
      {cvData.languages.map((lang, index) => (
        <div key={index} className="flex justify-between">
          <span className="font-medium">{lang.name}</span>
          <span className="text-gray-600">{lang.proficiency}</span>
        </div>
      ))}
    </div>
  </section>
)}

{/* Certificates Section */}
{cvData.certificates && cvData.certificates.length > 0 && (
  <section className="mb-6">
    <h2 className="text-lg font-bold mb-2" style={{ color: accentColor }}>
      {t('cv_section.certificates')}
    </h2>
    {cvData.certificates.map((cert, index) => (
      <div key={index} className="mb-3">
        <h3 className="font-semibold">{cert.name}</h3>
        <p className="text-sm text-gray-600">{cert.issuer}</p>
        <p className="text-xs text-gray-500">
          {cert.issueDate}
          {cert.expiryDate && ` - ${cert.expiryDate}`}
        </p>
        {cert.credentialId && (
          <p className="text-xs text-gray-500">ID: {cert.credentialId}</p>
        )}
      </div>
    ))}
  </section>
)}

{/* Projects Section */}
{cvData.projects && cvData.projects.length > 0 && (
  <section className="mb-6">
    <h2 className="text-lg font-bold mb-2" style={{ color: accentColor }}>
      {t('cv_section.projects')}
    </h2>
    {cvData.projects.map((project, index) => (
      <div key={index} className="mb-3">
        <h3 className="font-semibold">{project.name}</h3>
        <p className="text-sm">{project.description}</p>
        {project.technologies && (
          <p className="text-xs text-gray-600 mt-1">
            <strong>Tech:</strong> {project.technologies.join(', ')}
          </p>
        )}
        {project.link && (
          <a href={project.link} className="text-xs text-blue-600 hover:underline">
            {project.link}
          </a>
        )}
      </div>
    ))}
  </section>
)}
```

#### Task 6.4: Add Translation Keys (1 hour)

**File**: `/src/contexts/LanguageContext.tsx`

```typescript
// Add to translations object
'cv_section.languages': 'اللغات',
'cv_section.certificates': 'الشهادات',
'cv_section.projects': 'المشاريع',
'cv_section.language_name': 'اللغة',
'cv_section.proficiency': 'مستوى الإتقان',
'cv_section.certificate_name': 'اسم الشهادة',
'cv_section.issuer': 'الجهة المانحة',
'cv_section.issue_date': 'تاريخ الإصدار',
'cv_section.expiry_date': 'تاريخ الانتهاء',
'cv_section.credential_id': 'رقم الاعتماد',
'cv_section.project_name': 'اسم المشروع',
'cv_section.project_description': 'وصف المشروع',
'cv_section.technologies': 'التقنيات المستخدمة',
'cv_section.project_link': 'رابط المشروع',
```

#### Task 6.5: Implement Adapter for DB Serialization (2 hours)

**File**: `/src/lib/cv-adapter.ts` (new file)

```typescript
import { AICVBuilderOutput } from '@/ai/flows/ai-cv-builder';
import { ExtendedCvData, CvLanguage, CvCertificate, CvProject } from './types';

// Serialize extended CV data to fit existing DB schema
export function serializeForDB(data: ExtendedCvData): AICVBuilderOutput & { _extended?: any } {
  return {
    ...data,
    _extended: {
      languages: data.languages,
      certificates: data.certificates,
      projects: data.projects,
    },
  };
}

// Deserialize DB data to extended format
export function deserializeFromDB(data: any): ExtendedCvData {
  return {
    ...data,
    languages: data._extended?.languages || [],
    certificates: data._extended?.certificates || [],
    projects: data._extended?.projects || [],
  };
}
```

**Update save function** in `/src/app/dashboard/cv-ai/page.tsx`:

```typescript
// In handleSaveCvWithTask()
const serializedData = serializeForDB(cvData as ExtendedCvData);
await updateDoc(taskRef, { cvData: serializedData, /* ... */ });

// On load
const loadedData = deserializeFromDB(taskDoc.data().cvData);
setCvData(loadedData);
```

### 📦 Deliverables

- ✅ Languages section (UI + templates)
- ✅ Certificates section (UI + templates)
- ✅ Projects section (UI + templates)
- ✅ Adapter for DB serialization (no schema changes)
- ✅ Translation keys for new sections

### ✅ Acceptance Criteria

- [ ] User can add/edit/delete languages with proficiency levels
- [ ] User can add/edit/delete certificates with issue dates
- [ ] User can add/edit/delete projects with descriptions
- [ ] All 6 templates render optional sections correctly
- [ ] Data persists to DB without schema changes
- [ ] Works in Arabic & English

### 📊 Effort: 12 hours (2 days)

---

## Phase 07: i18n, Validation, Accessibility

### 🎯 Objective

Add proper i18n (date/number formatters), input validation (email, phone, char limits), and accessibility improvements (WCAG 2.1 AA).

### 📋 Tasks

#### Task 7.1: Create Date & Number Formatters (2 hours)

**File**: `/src/lib/formatters.ts` (new file)

```typescript
export function formatDate(date: Date | string, locale: 'ar' | 'en'): string {
  const dateObj = typeof date === 'string' ? new Date(date) : date;

  if (locale === 'ar') {
    return dateObj.toLocaleDateString('ar-SA', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric'
    }); // DD/MM/YYYY
  } else {
    return dateObj.toLocaleDateString('en-US', {
      month: '2-digit',
      day: '2-digit',
      year: 'numeric'
    }); // MM/DD/YYYY
  }
}

export function formatNumber(num: number, locale: 'ar' | 'en'): string {
  return num.toLocaleString(locale === 'ar' ? 'ar-SA' : 'en-US');
}

export function formatMonthYear(month: string, year: string, locale: 'ar' | 'en'): string {
  const monthNames = locale === 'ar'
    ? ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر']
    : ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  const monthIndex = parseInt(month) - 1;
  return locale === 'ar'
    ? `${monthNames[monthIndex]} ${year}`
    : `${monthNames[monthIndex]} ${year}`;
}
```

**Usage in Templates**:

```typescript
import { formatMonthYear } from '@/lib/formatters';

// Replace:
<span>{exp.startMonth}/{exp.startYear} - {exp.endMonth}/{exp.endYear}</span>

// With:
<span>
  {formatMonthYear(exp.startMonth, exp.startYear, language)} -
  {exp.present ? (language === 'ar' ? 'حتى الآن' : 'Present') : formatMonthYear(exp.endMonth!, exp.endYear!, language)}
</span>
```

#### Task 7.2: Add Input Validation (4 hours)

**File**: `/src/lib/validators.ts` (new file)

```typescript
export function isValidEmail(email: string): boolean {
  const regex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return regex.test(email);
}

export function isValidPhone(phone: string): boolean {
  // International phone format (relaxed)
  const regex = /^[\d\s\-\+\(\)]{8,}$/;
  return regex.test(phone);
}

export function isValidUrl(url: string): boolean {
  try {
    new URL(url);
    return true;
  } catch {
    return false;
  }
}

export function validateSummary(text: string): { valid: boolean; error?: string } {
  const charCount = text.replace(/<[^>]*>/g, '').trim().length;

  if (charCount < 50) {
    return { valid: false, error: 'Summary must be at least 50 characters' };
  }
  if (charCount > 500) {
    return { valid: false, error: 'Summary must not exceed 500 characters' };
  }
  return { valid: true };
}
```

**Integrate into Forms**:

```typescript
// Email validation
<Input
  type="email"
  value={cvData.contactInfo.email || ''}
  onChange={(e) => handleCvDataChange('contactInfo.email', e.target.value)}
  onBlur={(e) => {
    if (e.target.value && !isValidEmail(e.target.value)) {
      toast({
        title: t('cv_ai.validation.email_invalid'),
        variant: 'destructive',
      });
    }
  }}
/>

// Phone validation (with intl input library)
npm install react-phone-number-input
```

```typescript
import PhoneInput from 'react-phone-number-input';
import 'react-phone-number-input/style.css';

<PhoneInput
  value={cvData.contactInfo.phone || ''}
  onChange={(value) => handleCvDataChange('contactInfo.phone', value)}
  defaultCountry={language === 'ar' ? 'SA' : 'US'}
  international
/>
```

#### Task 7.3: Add Translation Keys for Validation (1 hour)

**File**: `/src/contexts/LanguageContext.tsx`

```typescript
'cv_ai.validation.email_invalid': 'البريد الإلكتروني غير صحيح',
'cv_ai.validation.phone_invalid': 'رقم الهاتف غير صحيح',
'cv_ai.validation.url_invalid': 'الرابط غير صحيح',
'cv_ai.validation.summary_too_short': 'الملخص قصير جداً (50 حرف على الأقل)',
'cv_ai.validation.summary_too_long': 'الملخص طويل جداً (500 حرف كحد أقصى)',
'cv_ai.validation.required_field': 'هذا الحقل مطلوب',
```

#### Task 7.4: Accessibility Improvements (5 hours)

**a) Add Landmarks** (2 hours)

**File**: `/src/app/dashboard/cv-ai/page.tsx`

```typescript
<main role="main" className="container">
  <header>
    <h1>{t('cv_ai.title')}</h1>
  </header>

  <nav aria-label={t('cv_ai.template_navigation')}>
    <Tabs>{/* Template tabs */}</Tabs>
  </nav>

  <section aria-label={t('cv_ai.editor_section')}>
    {/* CV form */}
  </section>

  <aside aria-label={t('cv_ai.preview_section')}>
    {/* Live preview */}
  </aside>
</main>
```

**b) Add ARIA Labels** (2 hours)

```typescript
// Collapsible sections
<button
  aria-expanded={!section.collapsed}
  aria-controls={`section-${section.id}`}
  onClick={() => toggleSection(section.id)}
>
  {section.name}
  <ChevronDown aria-hidden="true" />
</button>
<div id={`section-${section.id}`} hidden={section.collapsed}>
  {/* content */}
</div>

// AI buttons
<Button
  onClick={handleImproveSummary}
  aria-label={t('cv_ai.ai_improve_summary_aria')}
>
  <Sparkles aria-hidden="true" />
  {t('cv_ai.ai_improve')}
</Button>

// Template selector
<Tabs aria-label={t('cv_ai.template_selector_aria')}>
  {/* tabs */}
</Tabs>
```

**c) Test Contrast with axe DevTools** (1 hour)

```bash
# Install axe DevTools browser extension
# Run in Chrome/Firefox with extension enabled
# Fix any contrast issues reported (target: WCAG AA 4.5:1 for text)
```

**Example fix for low contrast**:

```typescript
// Before:
<span className="text-gray-400">Optional</span>

// After (higher contrast):
<span className="text-gray-600">Optional</span>
```

#### Task 7.5: Run Lighthouse Audit & Fix Issues (3 hours)

```bash
# Build production app
npm run build
npx serve out

# Open http://localhost:3000/dashboard/cv-ai in Chrome
# Run Lighthouse audit (Accessibility category)
# Fix any issues with score <90
```

**Common issues to fix**:
- Missing form labels
- Low contrast colors
- Missing alt text on images
- Improper heading hierarchy (skip h2 → h4)
- Focus not visible on interactive elements

### 📦 Deliverables

- ✅ Date/number formatters (locale-aware)
- ✅ Email/phone/URL validation
- ✅ Intl phone input with country selector
- ✅ ARIA labels for all interactive elements
- ✅ Semantic HTML landmarks
- ✅ WCAG 2.1 AA contrast (4.5:1 minimum)
- ✅ Lighthouse accessibility score ≥90

### ✅ Acceptance Criteria

- [ ] Dates format correctly in Arabic (DD/MM/YYYY) and English (MM/DD/YYYY)
- [ ] Email validation shows error on invalid input
- [ ] Phone input uses intl format with country code
- [ ] All buttons have `aria-label` or visible text
- [ ] Collapsible sections have `aria-expanded`
- [ ] Lighthouse accessibility score ≥90
- [ ] No contrast violations in axe DevTools

### 📊 Effort: 15 hours (2 days)

---

## Phase 08: Testing & QA

### 🎯 Objective

Create comprehensive test suite (unit, integration, E2E) and verify all features work correctly.

### 📋 Tasks

#### Task 8.1: Setup Test Infrastructure (2 hours)

**Install Playwright for E2E**:

```bash
npm install -D @playwright/test
npx playwright install
```

**Install Vitest for Unit Tests**:

```bash
npm install -D vitest @testing-library/react @testing-library/jest-dom
```

**File**: `/vitest.config.ts` (new file)

```typescript
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: './tests/setup.ts',
  },
});
```

#### Task 8.2: Write Unit Tests (4 hours)

**File**: `/tests/unit/formatters.test.ts`

```typescript
import { describe, it, expect } from 'vitest';
import { formatDate, formatMonthYear, formatNumber } from '@/lib/formatters';

describe('formatters', () => {
  it('formats dates in Arabic locale', () => {
    const date = new Date('2024-03-15');
    expect(formatDate(date, 'ar')).toBe('15/03/2024');
  });

  it('formats dates in English locale', () => {
    const date = new Date('2024-03-15');
    expect(formatDate(date, 'en')).toBe('03/15/2024');
  });

  it('formats month-year in Arabic', () => {
    expect(formatMonthYear('03', '2024', 'ar')).toBe('مارس 2024');
  });

  it('formats numbers with locale-specific separators', () => {
    expect(formatNumber(1234567, 'en')).toBe('1,234,567');
  });
});
```

**File**: `/tests/unit/validators.test.ts`

```typescript
import { describe, it, expect } from 'vitest';
import { isValidEmail, isValidPhone, isValidUrl, validateSummary } from '@/lib/validators';

describe('validators', () => {
  it('validates emails correctly', () => {
    expect(isValidEmail('test@example.com')).toBe(true);
    expect(isValidEmail('invalid-email')).toBe(false);
  });

  it('validates phone numbers', () => {
    expect(isValidPhone('+1234567890')).toBe(true);
    expect(isValidPhone('123')).toBe(false);
  });

  it('validates URLs', () => {
    expect(isValidUrl('https://example.com')).toBe(true);
    expect(isValidUrl('not-a-url')).toBe(false);
  });

  it('validates summary length', () => {
    const shortSummary = 'Too short';
    const validSummary = 'This is a valid professional summary with enough characters to meet the minimum requirement.';
    const longSummary = 'A'.repeat(600);

    expect(validateSummary(shortSummary).valid).toBe(false);
    expect(validateSummary(validSummary).valid).toBe(true);
    expect(validateSummary(longSummary).valid).toBe(false);
  });
});
```

#### Task 8.3: Write E2E Tests (6 hours)

**File**: `/tests/e2e/cv-workflow.spec.ts`

```typescript
import { test, expect } from '@playwright/test';

test.describe('CV Builder Workflow', () => {
  test.beforeEach(async ({ page }) => {
    // Login first (mock auth or real login)
    await page.goto('/dashboard/cv-ai');
  });

  test('Create CV from scratch → Edit → Switch template → Export PDF', async ({ page }) => {
    // 1. Click "From Scratch"
    await page.click('text=من الصفر');
    await expect(page.locator('text=البيانات الشخصية')).toBeVisible();

    // 2. Fill personal details
    await page.fill('input[placeholder*="الاسم"]', 'أحمد محمد');
    await page.fill('input[placeholder*="المسمى"]', 'مهندس برمجيات');
    await page.fill('input[type="email"]', 'ahmed@example.com');
    await page.fill('input[type="tel"]', '+966501234567');

    // 3. Fill profile summary
    await page.fill('textarea[placeholder*="ملخص"]', 'مهندس برمجيات متمرس مع أكثر من 5 سنوات من الخبرة في تطوير تطبيقات الويب.');

    // 4. Add education entry
    await page.click('text=+ إضافة تعليم');
    await page.fill('input[placeholder*="الجامعة"]', 'جامعة القاهرة');
    await page.fill('input[placeholder*="الدرجة"]', 'بكالوريوس هندسة');

    // 5. Add employment entry
    await page.click('text=+ إضافة خبرة');
    await page.fill('input[placeholder*="المسمى الوظيفي"]', 'مطور ويب');
    await page.fill('input[placeholder*="الشركة"]', 'شركة التقنية');

    // 6. Add skills
    await page.click('text=+ إضافة مهارة');
    await page.fill('input[placeholder*="المهارة"]', 'JavaScript');

    // 7. Wait for autosave
    await expect(page.locator('text=تم الحفظ')).toBeVisible({ timeout: 5000 });

    // 8. Switch template
    await page.click('text=Modern');
    await expect(page.locator('.cv-preview')).toContainText('أحمد محمد');

    // 9. Export PDF
    const downloadPromise = page.waitForEvent('download');
    await page.click('button:has-text("تحميل")');
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toContain('.pdf');
  });

  test('AI suggestions work for profile summary', async ({ page }) => {
    // Navigate to CV builder
    await page.click('text=من الصفر');

    // Fill minimal data
    await page.fill('input[placeholder*="الاسم"]', 'سارة أحمد');
    await page.fill('input[placeholder*="المسمى"]', 'محاسبة');

    // Click AI improve button
    await page.click('button:has-text("تحسين")');

    // Wait for AI modal
    await expect(page.locator('text=اقتراح الذكاء الاصطناعي')).toBeVisible({ timeout: 10000 });

    // Verify suggestion is displayed
    await expect(page.locator('.bg-gray-50')).not.toBeEmpty();

    // Click "Replace"
    await page.click('button:has-text("استبدال")');

    // Verify text was replaced
    await expect(page.locator('textarea[placeholder*="ملخص"]')).not.toBeEmpty();
  });

  test('Optional sections can be added and removed', async ({ page }) => {
    await page.click('text=من الصفر');

    // Expand Languages section
    await page.click('text=اللغات');
    await expect(page.locator('text=+ إضافة لغة')).toBeVisible();

    // Add language
    await page.click('text=+ إضافة لغة');
    await page.fill('input[placeholder*="الإنجليزية"]', 'الإنجليزية');
    await page.selectOption('select', 'Fluent');

    // Verify in preview
    await expect(page.locator('.cv-preview')).toContainText('الإنجليزية');
  });

  test('PDF export with 300 DPI completes successfully', async ({ page }) => {
    // Generate CV first (use AI generation for speed)
    await page.fill('textarea[placeholder*="معلوماتك"]', 'مهندس برمجيات بخبرة 5 سنوات');
    await page.click('text=إنشاء السيرة الذاتية');

    // Wait for AI generation
    await expect(page.locator('.cv-preview')).toContainText(/\w+/, { timeout: 20000 });

    // Export PDF
    const start = Date.now();
    const downloadPromise = page.waitForEvent('download');
    await page.click('button:has-text("تحميل")');
    const download = await downloadPromise;
    const elapsed = Date.now() - start;

    // Verify export completed
    expect(download).toBeTruthy();
    console.log(`PDF export took ${elapsed}ms`);

    // 300 DPI export should take 5-15 seconds
    expect(elapsed).toBeLessThan(20000);
  });
});
```

#### Task 8.4: Run Accessibility Tests (2 hours)

**File**: `/tests/a11y/cv-builder.spec.ts`

```typescript
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test.describe('CV Builder Accessibility', () => {
  test('has no automatically detectable accessibility issues', async ({ page }) => {
    await page.goto('/dashboard/cv-ai');

    const accessibilityScanResults = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa'])
      .analyze();

    expect(accessibilityScanResults.violations).toEqual([]);
  });

  test('keyboard navigation works correctly', async ({ page }) => {
    await page.goto('/dashboard/cv-ai');

    // Tab through interactive elements
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');

    // Verify focus is visible
    const focused = await page.evaluate(() => document.activeElement?.tagName);
    expect(['BUTTON', 'INPUT', 'TEXTAREA', 'A']).toContain(focused);
  });

  test('screen reader can navigate sections', async ({ page }) => {
    await page.goto('/dashboard/cv-ai');
    await page.click('text=من الصفر');

    // Check for landmarks
    const main = await page.locator('main').count();
    expect(main).toBeGreaterThan(0);

    // Check for section headings
    const headings = await page.locator('h1, h2, h3').count();
    expect(headings).toBeGreaterThan(0);
  });
});
```

#### Task 8.5: Create Verification Report (2 hours)

**File**: `/docs/verification-report.md`

```markdown
# CV Builder Verification Report
**Date**: 2025-11-XX
**Tester**: [Name]
**Build**: [Version]

---

## Test Results Summary

| Category | Tests Run | Passed | Failed | Coverage |
|----------|-----------|--------|--------|----------|
| Unit Tests | 15 | 15 | 0 | 85% |
| E2E Tests | 5 | 5 | 0 | N/A |
| Accessibility | 3 | 3 | 0 | WCAG AA |
| Manual Tests | 10 | 10 | 0 | N/A |

---

## Feature Verification

### Phase 01: Autosave
- ✅ Save status indicator visible
- ✅ Draft persists on page reload
- ✅ Saves on blur/tab close
- ✅ Offline warning appears

### Phase 02: Live Preview Fidelity
- ✅ Preview matches PDF layout
- ✅ Font sizes consistent
- ✅ Arabic text renders correctly

### Phase 03: AI Suggestions
- ✅ Profile summary AI works (Arabic/English)
- ✅ Responsibilities AI generates bullet points
- ✅ Skills AI suggests relevant skills
- ✅ Diff modal allows Insert/Replace/Append

### Phase 04: Rich Text Editor
- ✅ Bold/italic/underline work
- ✅ Lists render correctly
- ✅ Links are clickable
- ✅ Word/char counter accurate
- ✅ RTL support functional

### Phase 05: PDF Quality
- ✅ 300 DPI export (scale: 4)
- ✅ File size reasonable (<3MB for 2-page)
- ✅ Rendering time acceptable (5-10s)
- ✅ Arabic glyphs render correctly

### Phase 06: Optional Sections
- ✅ Languages section functional
- ✅ Certificates section functional
- ✅ Projects section functional
- ✅ Data persists without DB changes

### Phase 07: i18n & Validation
- ✅ Date formats correct (AR: DD/MM/YYYY, EN: MM/DD/YYYY)
- ✅ Email validation works
- ✅ Phone intl input works
- ✅ ARIA labels present
- ✅ Lighthouse score ≥90

### Phase 08: Testing
- ✅ All unit tests pass
- ✅ All E2E tests pass
- ✅ No accessibility violations

---

## Screenshot Comparison: Preview vs PDF

### Test CV 1: Standard Template (Arabic)
![Preview](./screenshots/preview-standard-ar.png)
![PDF](./screenshots/pdf-standard-ar.png)
**Fidelity**: 98% (minor line-height difference in employment section)

### Test CV 2: Modern Template (English)
![Preview](./screenshots/preview-modern-en.png)
![PDF](./screenshots/pdf-modern-en.png)
**Fidelity**: 100%

---

## AI Suggestion Samples

### Profile Summary (Frontend Developer, Arabic)
**Input**: "مطور واجهات أمامية بخبرة 3 سنوات"
**Output**: "مطور واجهات أمامية متمرس مع 3 سنوات من الخبرة في بناء تطبيقات ويب حديثة باستخدام React وTypeScript. أثبت قدرته على تحسين أداء التطبيقات بنسبة 40٪ وتقليل وقت التحميل بنسبة 60٪."

### Responsibilities (Accountant, English)
**Input**: { jobTitle: "Senior Accountant", company: "ABC Corp", seniority: "senior" }
**Output**:
- Led month-end close process for organization with $50M+ revenue
- Managed accounts payable/receivable for 200+ vendors and clients
- Prepared financial statements in compliance with GAAP standards
- Reduced accounting errors by 35% through process automation
- Trained and mentored team of 3 junior accountants

---

## Known Issues

None critical. All features working as expected.

---

## Recommendations

1. Monitor PDF file sizes (may need compression for 3+ page CVs)
2. Add more AI prompt variations for edge cases
3. Consider adding undo/redo functionality for rich text editor

---

## Sign-Off

✅ All acceptance criteria met
✅ Ready for production deployment
```

### 📦 Deliverables

- ✅ Unit tests (15+ tests)
- ✅ E2E tests (5+ scenarios)
- ✅ Accessibility tests (axe + Playwright)
- ✅ Verification report with screenshots
- ✅ AI sample outputs for 3 roles

### ✅ Acceptance Criteria

- [ ] All unit tests pass
- [ ] All E2E tests pass
- [ ] Lighthouse accessibility score ≥90
- [ ] No axe violations
- [ ] Preview vs PDF fidelity ≥95%
- [ ] AI suggestions work for 3 test roles (Arabic/English)

### 📊 Effort: 16 hours (2 days)

---

## Summary & Timeline

### Total Effort Estimate

| Phase | Effort | Dependencies |
|-------|--------|--------------|
| 01 — Autosave Hardening | 0.5 days | None |
| 02 — Live Preview Fidelity | 1 day | None |
| 03 — Per-Section AI | 2 days | None |
| 04 — Rich Text Editor | 1.5 days | Phase 02 |
| 05 — PDF Quality (300 DPI) | 1 day | Phase 02 |
| 06 — Optional Sections | 2 days | None |
| 07 — i18n, Validation, A11y | 2 days | Phase 04 |
| 08 — Testing & QA | 2 days | All phases |
| **Total** | **12 days** | — |

### Recommended PR Strategy

**Week 1**:
- PR #1: Phase 01 (Autosave) — 0.5 day
- PR #2: Phase 02 (Preview Fidelity) — 1 day
- PR #3: Phase 03 (AI Suggestions) — 2 days
- PR #4: Phase 04 (Rich Text) — 1.5 days

**Week 2**:
- PR #5: Phase 05 (PDF Quality) — 1 day
- PR #6: Phase 06 (Optional Sections) — 2 days
- PR #7: Phase 07 (i18n/Validation/A11y) — 2 days
- PR #8: Phase 08 (Tests) — 2 days

### Risk Mitigation

| Risk | Mitigation |
|------|-----------|
| AI API rate limits | Implement exponential backoff, show user-friendly errors |
| PDF rendering issues | Extensive testing, document known issues |
| Arabic text in PDF | Test with multiple browsers, use web-safe fonts |
| Performance degradation | Show progress indicators, optimize images |
| Rich text editor bloat | Use Quill (lightweight, 43KB) instead of TinyMCE |

---

## Next Steps

1. ✅ Review and approve this upgrade plan
2. ✅ Prioritize phases based on business needs
3. ✅ Start with Phase 01 (Autosave Hardening)
4. ✅ Implement in small, testable PRs
5. ✅ Validate with verification report after Phase 08

---

**Document End**
