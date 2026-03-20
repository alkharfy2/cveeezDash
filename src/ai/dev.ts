import { config } from 'dotenv';
config();

// Active AI flows
import '@/ai/flows/summarize-client-experience.ts';
import '@/ai/flows/calculate-moderator-earnings.ts';
import '@/ai/flows/unified-cv-writer.ts';
import '@/ai/flows/auto-qc.ts';
import '@/ai/flows/visual-qc.ts';
import '@/ai/flows/weekly-comparison.ts';
import '@/ai/flows/whatsapp-ai.ts';

// TODO: These flows will be created as part of the automation system
// import '@/ai/flows/generate-skills-list.ts';
// import '@/ai/flows/ats-score.ts';