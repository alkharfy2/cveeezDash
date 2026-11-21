import type { SanadMatchProfile } from './types';

/** Synthetic facts only: these profiles never represent customers or get persisted. */
export const DEMO_MATCH_PROFILES: readonly SanadMatchProfile[] = [
  {
    id: 'demo_civil_4y', track: 'engineering', roleIds: ['eng_civil', 'eng_site', 'eng_technical_office'],
    years: 4, city: { governorate: 'cairo', metro: 'greater_cairo' }, restrictToGovernorate: false,
    gender: 'male', militaryStatus: 'completed', nationality: 'EG',
    certificates: ['eng_syndicate', 'driving_license'], certificatesComplete: false,
    skills: ['autocad', 'etabs', 'csi_safe', 'primavera'],
    currentEmployer: null, excludedEmployers: [], answers: {},
  },
  {
    id: 'demo_cost_acc_2y', track: 'accounting', roleIds: ['acc_cost', 'acc_general'],
    years: 2, city: { governorate: 'giza', metro: 'greater_cairo' }, restrictToGovernorate: false,
    gender: 'female', militaryStatus: 'not_applicable', nationality: 'EG',
    certificates: [], certificatesComplete: true, skills: ['excel', 'odoo', 'inventory'],
    currentEmployer: null, excludedEmployers: [], answers: {},
  },
  {
    id: 'demo_auditor_6y', track: 'accounting', roleIds: ['acc_audit', 'acc_general'],
    years: 6, city: { governorate: 'alexandria', metro: 'alexandria' }, restrictToGovernorate: false,
    gender: 'male', militaryStatus: 'exempted', nationality: 'EG',
    certificates: ['cma'], certificatesComplete: false, skills: ['excel', 'ifrs', 'sap', 'tax'],
    currentEmployer: null, excludedEmployers: [], answers: {},
  },
  {
    id: 'demo_architect_0y', track: 'engineering', roleIds: ['eng_architect'],
    years: 0, city: { governorate: 'cairo', metro: 'greater_cairo' }, restrictToGovernorate: true,
    gender: 'male', militaryStatus: 'postponed', nationality: 'EG',
    certificates: [], certificatesComplete: false, skills: ['autocad', 'revit', 'sketchup', 'lumion'],
    currentEmployer: null, excludedEmployers: [], answers: {},
  },
  {
    id: 'demo_mech_8y', track: 'engineering', roleIds: ['eng_mechanical', 'eng_technical_office'],
    years: 8, city: { governorate: 'giza', metro: 'greater_cairo' }, restrictToGovernorate: false,
    gender: 'male', militaryStatus: 'completed', nationality: 'EG',
    certificates: ['eng_syndicate'], certificatesComplete: false,
    skills: ['hvac', 'fire_fighting', 'autocad', 'revit', 'carrier_hap'],
    currentEmployer: null, excludedEmployers: [], answers: {},
  },
];

export const DEMO_PROFILE_LABEL_AR: Record<string, string> = {
  demo_civil_4y: 'مهندس مدني · 4 سنين · القاهرة',
  demo_cost_acc_2y: 'محاسبة تكاليف · سنتين · الجيزة',
  demo_auditor_6y: 'مراجع حسابات · 6 سنين · إسكندرية',
  demo_architect_0y: 'مهندس معماري · حديث تخرج · القاهرة',
  demo_mech_8y: 'مهندس ميكانيكا · 8 سنين · الجيزة',
};
