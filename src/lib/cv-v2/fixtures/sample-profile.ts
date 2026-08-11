/**
 * Sample Profile for cveeez 2.0 — used by:
 *   - Playground / preview routes
 *   - Visual snapshot tests
 *   - Block library previews
 *
 * Fully populated in both Arabic AND English so every block can render against it
 * regardless of the language toggle. The persona is intentionally realistic for the
 * Saudi/Gulf market (Saudi national, software engineer, mix of MENA + global brands).
 */

import type { Profile } from '../schema';

export const SAMPLE_PROFILE: Profile = {
  id: 'sample-profile-001',
  userId: 'sample-user',

  fullName: { ar: 'خالد بن عبدالله الراشد', en: 'Khalid bin Abdullah Al-Rashed' },
  jobTitle: { ar: 'مهندس برمجيات أول', en: 'Senior Software Engineer' },
  summary: {
    ar: 'مهندس برمجيات بأكثر من ٧ سنوات خبرة في بناء تطبيقات الويب وقواعد البيانات الكبيرة. عملت مع فرق متعددة الجنسيات في الرياض ودبي على منتجات تخدم ملايين المستخدمين في الخليج. أهتم بجودة الكود، تجربة المستخدم، والذكاء الاصطناعي التطبيقي.',
    en: 'Software engineer with 7+ years building large-scale web applications and data systems. Worked with multinational teams in Riyadh and Dubai on products serving millions of users across the Gulf. Passionate about code quality, user experience, and applied AI.',
  },
  photoUrl: '',

  contact: {
    email: 'khalid.alrashed@example.com',
    phone: '+966 50 123 4567',
    location: { ar: 'الرياض، المملكة العربية السعودية', en: 'Riyadh, Saudi Arabia' },
    linkedin: 'linkedin.com/in/khalid-alrashed',
    website: 'khalid.dev',
    github: 'github.com/khalidr',
    portfolio: '',
  },

  gcc: {
    nationality: { ar: 'سعودي', en: 'Saudi' },
    visaStatus: 'citizen',
    hijriDateOfBirth: '1413-03-15',
    gregorianDateOfBirth: '1992-09-12',
    maritalStatus: 'married',
    saudizationCategory: 'saudi',
  },

  experiences: [
    {
      id: 'exp-1',
      jobTitle: { ar: 'مهندس برمجيات أول', en: 'Senior Software Engineer' },
      company: { ar: 'شركة علم', en: 'Elm Company' },
      location: { ar: 'الرياض', en: 'Riyadh' },
      startDate: '2022-03',
      endDate: '',
      isCurrent: true,
      responsibilities: [
        {
          ar: 'قدت تصميم وتنفيذ منصة بيانات تخدم ٣ ملايين مستخدم يومياً.',
          en: 'Led design and implementation of a data platform serving 3M daily users.',
        },
        {
          ar: 'حسّنت زمن استجابة الـ API بنسبة ٤٠٪ عبر إعادة هيكلة قاعدة البيانات.',
          en: 'Reduced API latency by 40% through database restructuring.',
        },
        {
          ar: 'دربت ٥ مهندسين جدد على ممارسات الـ Code Review والـ TDD.',
          en: 'Mentored 5 junior engineers on code review and TDD practices.',
        },
      ],
    },
    {
      id: 'exp-2',
      jobTitle: { ar: 'مهندس برمجيات', en: 'Software Engineer' },
      company: { ar: 'كريم', en: 'Careem' },
      location: { ar: 'دبي، الإمارات', en: 'Dubai, UAE' },
      startDate: '2019-06',
      endDate: '2022-02',
      isCurrent: false,
      responsibilities: [
        {
          ar: 'طوّرت ميزات في تطبيق سائقي كريم استخدمها أكثر من ٥٠٠ ألف سائق.',
          en: 'Shipped driver-app features used by 500K+ Careem captains.',
        },
        {
          ar: 'بنيت نظام التنبيهات الفورية بـ Kafka و WebSocket.',
          en: 'Built the real-time notification system with Kafka and WebSocket.',
        },
      ],
    },
  ],

  education: [
    {
      id: 'edu-1',
      degree: { ar: 'بكالوريوس علوم حاسب', en: 'BSc Computer Science' },
      institution: { ar: 'جامعة الملك سعود', en: 'King Saud University' },
      fieldOfStudy: { ar: 'هندسة البرمجيات', en: 'Software Engineering' },
      startDate: '2014-09',
      endDate: '2018-06',
      gpa: '4.5 / 5.0',
      description: { ar: '', en: '' },
    },
  ],

  skills: [
    { id: 's-1', name: { ar: 'TypeScript', en: 'TypeScript' }, level: 'expert' },
    { id: 's-2', name: { ar: 'Node.js', en: 'Node.js' }, level: 'expert' },
    { id: 's-3', name: { ar: 'React', en: 'React' }, level: 'advanced' },
    { id: 's-4', name: { ar: 'PostgreSQL', en: 'PostgreSQL' }, level: 'advanced' },
    { id: 's-5', name: { ar: 'AWS', en: 'AWS' }, level: 'advanced' },
    { id: 's-6', name: { ar: 'هندسة الأنظمة', en: 'System Design' }, level: 'advanced' },
  ],

  languages: [
    { id: 'l-1', name: { ar: 'العربية', en: 'Arabic' }, proficiency: { ar: 'لغة أم', en: 'Native' } },
    { id: 'l-2', name: { ar: 'الإنجليزية', en: 'English' }, proficiency: { ar: 'إجادة تامة', en: 'Fluent' } },
  ],

  certifications: [
    {
      id: 'c-1',
      name: { ar: 'AWS Solutions Architect Associate', en: 'AWS Solutions Architect Associate' },
      issuer: { ar: 'Amazon Web Services', en: 'Amazon Web Services' },
      date: '2023-08',
      url: '',
    },
  ],

  projects: [
    {
      id: 'p-1',
      name: { ar: 'منصة المواعيد الطبية', en: 'Medical Appointments Platform' },
      description: {
        ar: 'تطبيق ويب لحجز المواعيد في العيادات الخاصة، خدم ٥٠ ألف مريض.',
        en: 'Web app for booking private clinic appointments, served 50K patients.',
      },
      technologies: ['Next.js', 'Firebase', 'Stripe'],
      url: '',
      date: '2021',
    },
  ],

  awards: [
    {
      id: 'a-1',
      name: { ar: 'موظف العام للابتكار', en: 'Innovation Employee of the Year' },
      issuer: { ar: 'شركة علم', en: 'Elm Company' },
      date: '2023',
      description: { ar: '', en: '' },
    },
  ],

  volunteer: [
    {
      id: 'v-1',
      role: { ar: 'مدرّب برمجة متطوّع', en: 'Volunteer Coding Instructor' },
      organization: { ar: 'مبادرة "تكنولوجيا للجميع"', en: 'Tech-for-All Initiative' },
      startDate: '2020-01',
      endDate: '',
      description: {
        ar: 'تعليم الأطفال أساسيات البرمجة كل سبت في الرياض.',
        en: 'Teaching kids programming basics every Saturday in Riyadh.',
      },
    },
  ],

  references: [],

  strengths: [
    {
      id: 'st-1',
      title: { ar: 'تحسين الأداء', en: 'Performance Optimization' },
      description: { ar: 'خفضت زمن الاستجابة بنسبة كبيرة في نظامين', en: 'Cut prod latency by 40% in two systems' },
      metric: '-40%',
    },
    {
      id: 'st-2',
      title: { ar: 'قيادة الفريق', en: 'Team Leadership' },
      description: { ar: 'دربت خمسة مهندسين مبتدئين', en: 'Mentored 5 junior engineers to mid-level' },
      metric: '5 engineers',
    },
  ],

  interests: [
    { ar: 'الذكاء الاصطناعي التطبيقي', en: 'Applied AI' },
    { ar: 'التصوير الفوتوغرافي', en: 'Photography' },
    { ar: 'السفر', en: 'Travel' },
  ],

  publications: [],
  courses: [],
  socialLinks: [],

  createdAt: '2026-05-12T00:00:00Z',
  updatedAt: '2026-05-12T00:00:00Z',
};
