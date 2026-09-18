# cveeez-dashboard

## Commands
- Build: `npx next build`
- Typecheck: `npx tsc --noEmit`
- Deploy: push to `main` → GitHub Actions builds the Docker image and deploys it to the VPS (`.github/workflows/deploy-vps.yml`, ~8 min) → https://dash.cveeez.net. Vercel was retired 2026-09-18 (`deploy/vps/CUTOVER.md`).
- After every change: typecheck first, then `git commit` + `git push origin main` (this triggers the production deploy)
- Manual fallback: `deploy/vps/README.md` (build on the VPS or roll back to the previous image)

## Stack
Next.js 15, TypeScript strict, Firebase/Firestore, Docker on a Contabo VPS (Caddy), WhatsApp Business API, Genkit AI (Gemini 2.5 Flash + Claude Haiku)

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
