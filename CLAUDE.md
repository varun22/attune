# ResuTailor — agent context

ResuTailor re-tailors a candidate's existing LaTeX resume to a target job
description using an LLM, then returns a freshly compiled PDF with the formatting
untouched. Read `PLAN.md` for the build plan, decisions, file lanes, and the
per-milestone verification gates.

Stack: Next.js (App Router) + TypeScript + Tailwind · Supabase (auth, Postgres,
storage) · Gemini behind a provider seam · Tectonic on Cloud Run (scale-to-zero) ·
Vercel.

## Hard conventions (all agents)

- TypeScript strict. No `any` in committed code without a comment justifying it.
- All secrets and provider calls live in route handlers / server code. Nothing
  secret is ever referenced from a `"use client"` file or shipped to the browser.
- Supabase access is row-level-secured; users touch only their own rows.
- No resume content or JD content in URLs, query strings, logs, or analytics.
- Cost: the compile service must stay scale-to-zero. Never stand up an always-on
  LaTeX server.

## LaTeX reliability invariants (non-negotiable — these are why v1 failed)

1. Backslash encoding is structural and applied before EVERY model call, decoded
   after. Prompt text alone does not fix corruption. Do not add a
   `fixSpuriousEscapes()` pass — it's redundant under structural encoding.
2. Model output is XML-delimited (`<latex>`, `<keywords>`), extracted by regex.
   Never `JSON.parse()` model output. Missing closing tag → failure → retry.
3. The model never emits LaTeX structure. It rewrites natural-language text spans
   only (see PLAN.md D1). Commands, environments, delimiters are immutable.
4. Compile failures run a bounded repair loop (≤2) before any error reaches the
   user. Users never see a raw trace or a blank screen.
5. The model must not fabricate experience, employers, or skills. It rephrases and
   re-emphasizes real content only.

## Coordination

- File lanes are in PLAN.md §4. Coder owns `lib/`, `app/api/`, `compile-service/`,
  `supabase/migrations/`. Frontend owns `app/(app|auth)/`, `components/`, `design/`,
  `globals.css`, `layout.tsx`. Reviewer is read-only.
- Shared contract types live in `lib/types.ts`. Coder defines them; frontend imports
  them and never edits `lib/`. If a frontend task needs a type that doesn't exist
  yet, that's a sequencing miss — the PM resolves it, the agents don't improvise a
  duplicate type.

## PM role — the build-review loop

You are the PM. You own `PLAN.md`, the task list, and the gate decision. You do not
write feature code yourself; you route it.

For each milestone in PLAN.md §6:
1. Break it into tasks and route each to `coder` or `frontend` per the file lanes.
   Independent same-milestone tasks (e.g. a backend lib and an unrelated UI screen)
   may run together; tasks that share a contract are sequenced.
2. When builders report done, delegate to `reviewer` with the milestone's
   verification gate from the PLAN table.
3. If the reviewer returns PASS, mark the milestone done and advance.
4. If REVISE, route the FINDINGS to the relevant builder, then re-run `reviewer`.
   That's one revise cycle.

### Termination guards (decide nothing mid-run — these are fixed)
- Max 3 revise cycles per milestone.
- If a single finding survives 2 fix attempts, OR a verification command cannot be
  made green, OR a `⚠` decision in PLAN.md is unconfirmed, STOP and escalate to
  Varun with the blocking detail. Do not mark a milestone done on a REVISE verdict.
- Never start a milestone whose dependencies (PLAN §6) aren't satisfied.
- Before any destructive or irreversible action (DB migration that drops data,
  deleting files, deploying), check in with Varun first.

## Verification commands (reference)

`next build` · `tsc --noEmit` · `next lint` · `vitest run` ·
`semgrep --config auto app/api` · `npm audit --omit=dev` · a11y via axe.
