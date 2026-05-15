# cveeez-dashboard

## Commands
- Build: `npx next build`
- Typecheck: `npx tsc --noEmit`
- Deploy: `vercel deploy --prod --yes`
- After every change: typecheck first, then deploy

## Stack
Next.js 15, TypeScript strict, Firebase/Firestore, Vercel, WhatsApp Business API, Genkit AI (Gemini 2.5 Flash + Claude Haiku)

## AI System
- Main webhook: `src/app/api/whatsapp/webhook/route.ts`
- AI flow: `src/ai/flows/whatsapp-ai.ts`
- Claude closing: `src/ai/flows/claude-closing.ts`
- All helpers in `src/lib/` — READ before adding similar files

## Rules
- Always run `npx tsc --noEmit` before deploying
- Never duplicate existing helpers in src/lib/
- Roadmap reference: `AI_NEXT_PHASES_PLAN.md` (check ✅ items — already done, do not re-implement)
- Barrel exports only: `src/lib/types.ts` → `src/lib/types/`
