---
name: kilo-delegate
description: Delegate implementation work to the Kilo/AgentRouter model (gpt-5.6-sol) via the opencode CLI, so the token cost lands on the Kilo subscription instead of the Claude account. Use when the user asks to hand work to Kilo, gpt-5.6-sol, "الموديل المجاني", or asks to save Claude tokens on bulk/mechanical coding work. Claude stays the brain — writes the spec, reviews the diff, typechecks and commits.
---

# Delegating to gpt-5.6-sol (Kilo / AgentRouter)

Claude is the brain. `gpt-5.6-sol` is the hands. Claude never stops being the one
who verifies and commits.

## Why this works

AgentRouter gates by client identity, not just the key — a raw `curl` gets
`unauthorized client detected`. The `opencode` CLI is on its allowlist and is already
installed, so it is the transport. No workaround involved.

## Preconditions

- `AGENTROUTER_API_KEY` set as a user env var (same key as `~/.config/kilo/kilo.jsonc`).
- Config lives at `.claude/kilo/opencode.jsonc` — pointed to by `OPENCODE_CONFIG`.

## The command

```powershell
$env:AGENTROUTER_API_KEY = "<key>"          # or already set at User scope
$env:OPENCODE_CONFIG = "d:\نهائي\cveeezDash-main\.claude\kilo\opencode.jsonc"
$spec = Get-Content "<scratchpad>\spec.md" -Raw
opencode run --dir "d:\نهائي\cveeezDash-main" -m agentrouter/gpt-5.6-sol $spec
```

Put the spec in a **file** and read it into `$spec`. Never inline a long or Arabic
spec on the command line — quoting will mangle it.

Useful flags: `-s <id>` / `-c` to continue a session (far cheaper than re-explaining
context on a follow-up), `--format json` for machine-readable events.

## Division of labour

| Step | Who | Why |
|---|---|---|
| Decide what to build, read the tricky code | Claude | needs judgement + repo memory |
| Write the spec | Claude | the delegate has no context |
| Read files, write the code | **gpt-5.6-sol** | this is the expensive part — offload it |
| Review the diff | Claude | the delegate cannot be trusted unreviewed |
| `npx tsc --noEmit`, commit, push | Claude | CLAUDE.md requires it |

## Writing the spec

The delegate starts blind every run. A spec that works:

- **Exact file paths.** It should never have to search the repo — searching is what
  burns its context and produces wrong guesses.
- **State the repo rules it would otherwise break**: TypeScript strict, never duplicate
  helpers in `src/lib/`, barrel exports only via `src/lib/types.ts`.
- **Name the helper to reuse** rather than letting it invent a new one. This repo's
  recurring failure mode is a second copy of an existing helper.
- **Bound the blast radius**: "touch only these files."
- **Ask for a terse confirmation** (`Reply with only DONE`) so the tail of the log is
  readable.

## Guardrails

- `bash` and `webfetch` are **denied** in `.claude/kilo/opencode.jsonc`. The delegate
  edits files; it does not get a shell in this repo. Claude runs the typecheck.
- Always `git diff` before committing. Treat its output as a PR from a stranger.
- Dispatch into a clean-ish tree when possible — a dirty tree makes the delegate's
  diff hard to separate from pre-existing work.
- Bad fits for delegation: anything needing live Firestore/WhatsApp judgement, security
  decisions, or the payment/delivery path. Send it mechanical, well-specified work.

## When NOT to delegate

Small edits Claude can do in one tool call. Round-tripping a spec costs more tokens
than just making the edit.
