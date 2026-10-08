// CV Builder Data Structures

export type CvSkill =
  | string
  | {
      name: string;
      level?: 'Beginner' | 'Intermediate' | 'Advanced' | 'Expert';
      keywords?: string[];
    };

export interface CvContact {
  name: string;
  jobTitle: string;
  phone?: string;
  email?: string;
  linkedin?: string;
  github?: string;
  website?: string;
  address?: string;
  city?: string;
  postCode?: string;
  dateOfBirth?: string;
  placeOfBirth?: string;
  nationality?: string;
  drivingLicense?: string;
}

export interface CvExperience {
  company: string;
  jobTitle: string;
  location?: string;
  city?: string;
  startDate?: string;
  endDate?: string;
  startMonth?: string;
  startYear?: string;
  endMonth?: string;
  endYear?: string;
  present?: boolean;
  description?: string;
  highlights?: string[];
  responsibilities?: string[];
}

export interface CvEducation {
  institution: string;
  degree: string;
  graduationYear?: string;
  city?: string;
  startMonth?: string;
  startYear?: string;
  endMonth?: string;
  endYear?: string;
  present?: boolean;
  description?: string;
  fieldOfStudy?: string;
  startDate?: string;
  endDate?: string;
}

export interface CvLanguage {
  language: string;
  proficiency: 'Native' | 'Fluent' | 'Very Good' | 'Good' | 'Fair' | 'Basic';
  certifications?: string;
}

export interface CvCertificate {
  certificateName: string;
  issuingOrganization: string;
  issueDate: string;
  expiryDate?: string;
  credentialID?: string;
  verificationLink?: string;
}

export interface CvProject {
  projectName: string;
  description: string;
  technologies?: string[];
  projectLink?: string;
  githubLink?: string;
  startDate?: string;
  endDate?: string;
}

export interface CvCourse {
  courseName: string;
  provider: string;
  completionDate?: string;
  duration?: string;
  description?: string;
}

export interface CvAchievement {
  title: string;
  awarder?: string;
  date?: string;
  description?: string;
}

export interface CvReference {
  name: string;
  role?: string;
  company?: string;
  phone?: string;
  email?: string;
  relationship?: string;
}

export interface CvHobby {
  name: string;
  description?: string;
}

export interface CvQuality {
  quality: string;
}

export interface CvSignature {
  place?: string;
  date?: string;
  name?: string;
}

export interface CvFooter {
  note?: string;
}

export interface CvCustomSection {
  title: string;
  content: string;
}

export interface CvAward {
  name: string;
  issuer: string;
  year: string;
}

export interface CvData {
  contact: CvContact;
  summary: string;
  experience: CvExperience[];
  education: CvEducation[];
  skills: CvSkill[];
  projects?: CvProject[];
  languages?: CvLanguage[];
  certificates?: CvCertificate[];
  courses?: CvCourse[];
  achievements?: CvAchievement[];
  references?: CvReference[];
  hobbies?: CvHobby[];
  qualities?: CvQuality[];
  signature?: CvSignature;
  footer?: CvFooter;
  customSections?: CvCustomSection[];
  awards?: CvAward[];
  template: 'standard' | 'modern' | 'executive' | 'tech' | 'ats';
  accentColor: string;
  font: 'sans' | 'serif' | 'mono';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [key: string]: any;
}

export type CvKey = keyof CvData;

export type CvTemplate = {
  id: string;
  name: string;
  nameKey: string;
  description: string;
  descriptionKey: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  component: React.ComponentType<any>;
  enabled: boolean;
};
