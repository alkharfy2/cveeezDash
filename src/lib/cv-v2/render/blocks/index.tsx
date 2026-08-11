/**
 * Block renderer dispatcher — maps Block.type → React component.
 *
 * Every block in a Document goes through renderBlock(). Adding a new block type:
 *   1. Add to BlockTypeSchema in schema/block.ts
 *   2. Add metadata in blocks/registry.ts (for the editor's block library)
 *   3. Create the .tsx component here in render/blocks/
 *   4. Add a case to the switch below
 */

import React from 'react';
import type { Profile, Block } from '../../schema';
import { scaleThemeFonts, type ResolvedTheme } from '../../tokens';
import { HeaderBlock } from './HeaderBlock';
import { SummaryBlock } from './SummaryBlock';
import { ExperienceBlock } from './ExperienceBlock';
import { EducationBlock } from './EducationBlock';
import { SkillsBlock } from './SkillsBlock';
import { LanguagesBlock } from './LanguagesBlock';
import { CertificationsBlock } from './CertificationsBlock';
import { ProjectsBlock } from './ProjectsBlock';
import { AwardsBlock } from './AwardsBlock';
import { VolunteerBlock } from './VolunteerBlock';
import { InterestsBlock } from './InterestsBlock';
import { ReferencesBlock } from './ReferencesBlock';
import { StrengthsBlock } from './StrengthsBlock';
import { GCCInfoBlock } from './GCCInfoBlock';
import { PortfolioLinkBlock } from './PortfolioLinkBlock';
import { PublicationsBlock } from './PublicationsBlock';
import { CoursesBlock } from './CoursesBlock';
import { SocialLinksBlock } from './SocialLinksBlock';
import { CustomTextBlock, SpacerBlock, DividerBlock } from './LayoutBlocks';
import { QrCodeBlock } from './QrCodeBlock';

interface RenderBlockProps {
  profile: Profile;
  block: Block;
  language: 'ar' | 'en';
  theme: ResolvedTheme;
  /**
   * Strict bilingual mode — when true, blocks pick ONLY the requested
   * language with no fallback to the other side. Set exclusively by the
   * bilingual-side-by-side layout (CvDocument) so the two columns never
   * mirror each other when one side is blank. Defaults to false everywhere
   * else, preserving single-language fallback behavior.
   */
  strict?: boolean;
  /**
   * Header-only: suppress the profile photo. The bilingual side-by-side layout
   * renders the header once per language column; it hides the per-column photo
   * (so it isn't printed twice) and draws a single shared photo above both.
   */
  hidePhoto?: boolean;
}

export function renderBlock(props: RenderBlockProps): React.ReactElement | null {
  if (!props.block.visible) return null;

  // Per-block font scaling (A2): render this block against a font-scaled clone
  // of the theme when block.style.fontScale is set. Applied here at the seam so
  // all block components inherit it without a per-file change.
  const bScale = props.block.style?.fontScale;
  const scaledProps =
    bScale && bScale !== 1 ? { ...props, theme: scaleThemeFonts(props.theme, bScale) } : props;

  // Wrap every block in a div carrying data-block-id so the admin
  // builder can scroll-to + outline a block when its settings panel
  // opens. The wrapper inherits its parent's display from CSS and
  // doesn't add layout — pure metadata for the editor.
  const inner = renderBlockInner(scaledProps);
  if (!inner) return null;
  return (
    <div data-block-id={props.block.id} style={{ position: 'relative' }}>
      {inner}
    </div>
  );
}

function renderBlockInner(props: RenderBlockProps): React.ReactElement | null {
  switch (props.block.type) {
    case 'header':
      return <HeaderBlock profile={props.profile} language={props.language} theme={props.theme} block={props.block} strict={props.strict} hidePhoto={props.hidePhoto} />;
    case 'summary':
      return <SummaryBlock {...props} />;
    case 'experience':
      return <ExperienceBlock {...props} />;
    case 'education':
      return <EducationBlock {...props} />;
    case 'skills':
      return <SkillsBlock {...props} />;
    case 'languages':
      return <LanguagesBlock {...props} />;
    case 'certifications':
      return <CertificationsBlock {...props} />;
    case 'projects':
      return <ProjectsBlock {...props} />;
    case 'awards':
      return <AwardsBlock {...props} />;
    case 'volunteer':
      return <VolunteerBlock {...props} />;
    case 'interests':
      return <InterestsBlock {...props} />;
    case 'references':
      return <ReferencesBlock {...props} />;
    case 'strengths':
      // Renders normally in every language — the renderer is now HTML
      // primitives (Chromium print), so the old react-pdf bidi crash that
      // forced skipping Strengths in Arabic no longer applies.
      return <StrengthsBlock {...props} />;
    case 'gcc-info':
      return <GCCInfoBlock {...props} />;
    case 'portfolio-link':
      return <PortfolioLinkBlock {...props} />;
    case 'publications':
      return <PublicationsBlock {...props} />;
    case 'courses':
      return <CoursesBlock {...props} />;
    case 'social-links':
      return <SocialLinksBlock {...props} />;
    case 'custom-text':
      return <CustomTextBlock language={props.language} theme={props.theme} block={props.block} strict={props.strict} />;
    case 'spacer':
      return <SpacerBlock language={props.language} theme={props.theme} block={props.block} />;
    case 'divider':
      return <DividerBlock language={props.language} theme={props.theme} block={props.block} />;
    case 'qr-code':
      return <QrCodeBlock {...props} />;
    default: {
      // Exhaustiveness check — TypeScript will error here if a new BlockType is
      // added to the schema but a case isn't added above.
      const _exhaustive: never = props.block.type;
      void _exhaustive;
      return null;
    }
  }
}
