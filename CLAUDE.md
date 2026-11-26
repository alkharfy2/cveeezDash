# cveeez-dashboard

## Commands
- Build: `npx next build`
- Typecheck: `npx tsc --noEmit`
- Deploy: push to `main` → GitHub Actions builds the Docker image and deploys it to the VPS (`.github/workflows/deploy-vps.yml`, ~8 min) → https://dash.cveeez.net. Vercel was retired 2026-09-18 (`deploy/vps/CUTOVER.md`).
- After every change: typecheck first, then `git commit` + `git push origin main` (this triggers the production deploy)
- Manual fallback: `deploy/vps/README.md` (build on the VPS or roll back to the previous image)

## Stack
Next.js 15, TypeScript strict, Firebase/Firestore, Docker on a Contabo VPS (Caddy), WhatsApp Business API, Genkit AI (Gemini 3.6 Flash with model/key failover and provider fallbacks)

## AI System
- Main webhook: `src/app/api/whatsapp/webhook/route.ts`
- Sales AI: `src/ai/flows/whatsapp-ai.ts` uses Genkit with Gemini 3.6 Flash → gemini-flash-latest (configurable), rotating across keys; recovery tries DiffusionGemma → NVIDIA NIM → MiniMax → OpenCode Zen (quota failures only) → Groq → deterministic replies (`src/lib/ai-fallback.ts`).
- Gateway AI: `src/lib/gateway/gateway-ai.ts` routes CVeeez to the WhatsApp flow, PromptMaster to `src/lib/sales-ai-service.ts` (Gemini → Groq), and brand knowledge replies to `src/lib/brands/brand-ai.ts` (Gemini → DiffusionGemma → Groq).
- Sanad lives in `src/lib/sanad` (plan: `docs/sanad/PLAN.md`) and has an optional budgeted Anthropic provider (`src/lib/sanad/llm/providers/index.ts`).
- All helpers in `src/lib/` — READ before adding similar files

## Rules
- Always run `npx tsc --noEmit` before deploying
- Never duplicate existing helpers in src/lib/
- Roadmap reference: `AI_NEXT_PHASES_PLAN.md` (check ✅ items — already done, do not re-implement)
- Barrel exports only: `src/lib/types.ts` → `src/lib/types/`

## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

Rules:
- When graphify-out/graph.json exists, run `graphify query "<question>"` before your first grep, search or source-file read for a codebase question, and put this rule in every subagent prompt that explores code. Read raw files only for lines the graph or an earlier read already located. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. When the answer is under a Markdown heading, `graphify section "<heading>"` prints that section's text, so the .md need not be opened. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).
- graphify-out/ is local and gitignored: git hooks (post-commit/checkout/merge/rewrite) rebuild it in the background, code-only, no LLM. Log: `~/.cache/graphify-rebuild.log`. Docs/.md are not in the graph (`--code-only`); read them directly. Never run a full `/graphify .` here without asking — it sends every doc through the LLM.
