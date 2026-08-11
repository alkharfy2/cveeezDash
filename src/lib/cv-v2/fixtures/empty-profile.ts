/**
 * An empty Profile factory — for first-time users / "new CV" flows.
 *
 * Distinct from SAMPLE_PROFILE (the sample CV for playground / preset previews).
 * Returning the sample for new users gives them Khalid Al-Rashed's CV
 * pre-filled with someone else's life — a clear bug. This factory returns the
 * minimum valid Profile shape with empty strings everywhere.
 */

import type { Profile } from '../schema';
import { blankBilingual } from '../schema/bilingual';

export function emptyProfile(userId: string): Profile {
  const now = new Date().toISOString();
  return {
    id: `profile-${userId}`,
    userId,
    fullName: blankBilingual(),
    jobTitle: blankBilingual(),
    summary: blankBilingual(),
    photoUrl: '',
    contact: {
      email: '',
      phone: '',
      location: blankBilingual(),
      linkedin: '',
      website: '',
      github: '',
      portfolio: '',
    },
    gcc: {
      nationality: blankBilingual(),
      visaStatus: 'none',
      hijriDateOfBirth: '',
      gregorianDateOfBirth: '',
      maritalStatus: 'none',
      saudizationCategory: 'none',
    },
    experiences: [],
    education: [],
    skills: [],
    languages: [],
    certifications: [],
    projects: [],
    awards: [],
    volunteer: [],
    references: [],
    strengths: [],
    interests: [],
    publications: [],
    courses: [],
    socialLinks: [],
    createdAt: now,
    updatedAt: now,
  };
}
