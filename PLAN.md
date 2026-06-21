# ResuTailor — Build Plan (agent-executable)

This is the plan the PM executes against. It turns the build brief into ordered
tasks with explicit owners, file lanes, and verification gates. The PM works
through §6 milestone by milestone; the reviewer gate at the end of each milestone
runs the listed checks before the milestone is marked done.

Source of truth for *intent* is the brief. Source of truth for *who builds what,
in what order, and how we know it's done* is this file.

---

## 1. Decisions

Locked decisions are recommendations from planning; the ones marked ⚠ need Varun's
sign-off before the loop kicks off. Do not start coding past Scaffold until the ⚠
items are confirmed.

### ⚠ D1 — Resume splitting mechanism (the central risk; brief §13a / §6.3)
**Recommendation: span substitution, not body re-emission.**
Instead of splitting into preamble+body and asking the model to rewrite the body,
extract only the natural-language text spans, assign each a token id, send the
model a map of `{id → text}`, and splice the rewritten text back into the exact
original byte positions.

Why: the model never emits LaTeX, so structure is preserved byte-for-byte for the
*entire* document, not just the preamble. A bullet like
`\resumeItem{Led a team of 5 engineers}` becomes span `S1 = "Led a team of 5 engineers"`;
the model returns `S1 = "Directed a 5-person engineering team"`; we reinsert. The
`\resumeItem{...}` wrapper is never in the model's hands.

Spans that contain inline commands (e.g. `\textbf{X}`) still get the §6.1 backslash
encoding + immutability instruction as a second layer.
Tier-2 fallback (brief's own): if a resume won't yield clean spans, send the whole
doc with hard immutability instructions and lean on the repair loop.

**Action before loop start:** prototype the extractor on 2–3 real resume templates
(a `\resumeItem`-style custom class, an `itemize`-based one, and `moderncv` or
`altacv`) and confirm round-trip identity. This is the one thing worth validating
by hand before trusting agents with it.

### D2 — Built-in fallback template (brief §13b)
**Recommendation: yes, exactly one vetted template, deferred to after the happy
path (post-M5), not a v1 blocker.** It's the escape hatch for resumes that won't
split. One template is not a "resume builder" (stays inside non-goals). Keep the
seam so it's additive.

### D3 — PDF preview rendering (brief §13c)
**Recommendation: `react-pdf` (pdf.js), client-only via `dynamic(() => …, { ssr:false })`.**
§10 makes the PDF the hero (large, crisp, controls around it) — that needs canvas
control, not an `<iframe>`. Backend implication: the tailor route returns PDF
*bytes* (a blob the client renders), never a redirect. Known gotcha to handle:
pdf.js worker setup under the Next App Router — frontend agent must configure the
worker or rendering silently no-ops.

### D4 — JD payload size (brief §13d)
**Recommendation: send full JD text in v1, cleaned and capped (~strip boilerplate,
truncate to a token ceiling).** JDs are small; the model does relevance extraction
implicitly. Pre-extracting requirements is a v2 optimization (adds an LLM call).
The `getJobDescription()` boundary already isolates this for v2 URL ingestion.

### D5 — Test/lint/scan toolchain (needed so the reviewer gate has real commands)
**Recommendation:** `vitest` + `@testing-library/react` for tests, `next lint`
(eslint) + `tsc --noEmit` for static checks, `semgrep --config auto` + `npm audit`
for security, `axe`/`@axe-core/playwright` (or eslint-plugin-jsx-a11y) for a11y.
All verification in §6 assumes these.

---

## 2. Scaffold (brief §0 / §12.1 — confirm before building past M1)

```
resutailor/
  app/
    (auth)/                 sign-in / callback           [FRONTEND ui, CODER auth wiring]
    (app)/tailor/page.tsx   main tailoring screen        [FRONTEND]
    layout.tsx  globals.css design system entry          [FRONTEND]
    api/
      tailor/route.ts       orchestration (the pipeline) [CODER]
      history/route.ts      list past tailorings         [CODER]
  components/               UI + design system + preview  [FRONTEND]
  design/                  tokens, theme, type scale      [FRONTEND]
  lib/                     ALL backend logic              [CODER]
    latex/   split.ts encode.ts parse.ts reassemble.ts
    tailor/  provider.ts gemini.ts prompt.ts
    jd/      getJobDescription.ts
    compile/ client.ts
    supabase/ server.ts client.ts
    db/      tailorings.ts
    types.ts  shared contract types  ← CODER defines, FRONTEND imports
  compile-service/         standalone Tectonic container  [CODER]
    Dockerfile  server.(ts|py)
  supabase/migrations/     schema + RLS policies          [CODER]
  tests/                   split by area, owner follows the code under test
```

**Packages (core):** next, react, typescript, tailwindcss, @supabase/supabase-js,
@supabase/ssr, @google/generative-ai, react-pdf, zod, vitest, @testing-library/react.

**Env vars (validate with zod at boot; server-only ones never `NEXT_PUBLIC_`):**
`GEMINI_API_KEY`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`,
`SUPABASE_SERVICE_ROLE_KEY` (server), `COMPILE_SERVICE_URL`, `COMPILE_SERVICE_TOKEN`
(shared bearer secret protecting the compile endpoint).

---

## 3. Contracts (confirm before M2/M3)

**Compile service:**
`POST /compile` `Authorization: Bearer <COMPILE_SERVICE_TOKEN>` body `{ "tex": string }`
→ `200 application/pdf` (raw bytes) on success
→ `422 application/json` `{ "error": string, "log": string }` on failure.
Stateless; writes nothing beyond ephemeral workspace.

**Tailor provider (the Gemini↔Ollama seam):**
`tailorResume({ resumeSpans | resumeBody, jobDescription }) → { rewritten, keywords }`.

**JD boundary (the v2 URL seam):**
`getJobDescription(input) → Promise<string>`.

**`tailorings` row:** `id, user_id, created_at, jd_snippet, keywords jsonb,
pdf_path, latex text` (+ optional latest `source_resume` per user). RLS: a user
reads/writes only `where user_id = auth.uid()`.

---

## 4. File-ownership lanes (this is what stops collisions)

- **CODER** owns everything under `lib/`, `app/api/`, `compile-service/`,
  `supabase/migrations/`. Defines `lib/types.ts` and the API response shapes.
- **FRONTEND** owns everything under `app/(app)/`, `app/(auth)/` pages,
  `app/layout.tsx`, `app/globals.css`, `components/`, `design/`. Imports types
  from `lib/types.ts`; never edits `lib/`.
- **Contract boundary:** when a frontend task consumes a backend shape, the coder
  must have published the type in `lib/types.ts` first. The PM sequences so the
  type exists before the consuming UI task starts.
- **REVIEWER** is read-only across the whole tree.

---

## 5. v1 regressions that must never recur (carry from brief §6 — reviewer enforces)

1. Backslash encoding is structural, applied before *every* model call and decoded
   after. Prompt instructions alone are not sufficient. (`fixSpuriousEscapes()`
   from v1 is deliberately NOT reintroduced.)
2. Model output is XML-delimited (`<latex>`, `<keywords>`) and extracted by regex.
   No `JSON.parse()` on model output. A missing closing tag = failure → retry,
   never a silently shipped half-document.
3. The model never emits LaTeX structure (see D1). Commands/environments/delimiters
   are immutable.
4. Compile failure is recoverable: bounded repair loop (≤2) before any error
   reaches the user. No raw traces, no blank screens.
5. The UI does not read as a default AI template (brief §10). No purple/indigo
   gradient hero, no uniform glassy rounded cards, no center-everything.

---

## 6. Milestones (PM executes in order; reviewer gate runs the checks)

| # | Goal | Owner | Verification gate (reviewer runs) |
|---|------|-------|-----------------------------------|
| 1 | Scaffold: Next+TS+Tailwind, Supabase auth, zod env, design-token baseline | coder + frontend | `next build` ok · `tsc --noEmit` clean · env schema rejects missing vars |
| 2 | Compile service: Tectonic on Cloud Run, the POST contract, scale-to-zero | coder | known-good `.tex` → 200 + PDF magic bytes (`%PDF`) · broken `.tex` → 422 + log · deployed min-instances=0 |
| 3 | **Resume splitting (D1)**: extract → rewrite → reinsert | coder | round-trip property test: extract+reinsert(original spans) === original, byte-for-byte, across all sample resumes |
| 4 | Tailoring layer: provider seam, backslash encode/decode, prompt, XML parse | coder | encode/decode round-trips · XML parser extracts latex+keywords · truncated (no `</latex>`) → failure not silent ship · temperature low · provider swappable (mock impl passes) |
| 5 | E2E happy path: input → tailor → compile → preview → download | coder + frontend | integration test through pipeline w/ stubbed Gemini fixture → valid PDF · UI renders PDF via react-pdf · download works |
| 6 | Repair loop: error-log capture + bounded auto-fix | coder | injected compile error → ≤2 repair attempts · after exhaustion → clean human-readable error surfaced (not a trace) |
| 7 | History + storage | coder | RLS test: user A cannot read user B's `tailorings` · run persists · no resume content in any URL |
| 8 | Design pass (brief §10): identity, loading/compiling/error/empty states | frontend | §10 anti-patterns absent (reviewer checks explicitly) · a11y: contrast + keyboard + axe clean · all four non-happy states present |
| 9 | Hardening + privacy review | coder + frontend | weird/truncated/failing inputs handled · semgrep clean on `app/api/**` · no provider/service key reachable from any `"use client"` file or client bundle · `npm audit` no high/critical · no resume data in logs/analytics |

**Dependencies:** M3, M4 → M5. M2 → M5, M6. M5 → M6. Types from M4/M5 (`lib/types.ts`)
must exist before frontend consumes them in M5/M8.

---

## 7. Done (brief §14)

Signed-in user pastes/uploads LaTeX + JD → correctly compiled tailored PDF, layout
identical to original · LaTeX doesn't break on normal resumes; failures recover or
surface cleanly · targeted keywords shown · per-user history under RLS · compile
service scales to zero · UI has a distinct, intentional identity.
