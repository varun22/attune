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

### D6 — Full information architecture + premium pass (Varun, 2026-06-21)
**Decision: committed but DEFERRED to M10 (post happy-path).** v1's brief scoped a
single tailoring screen; Varun wants the product to feel premium, with a real
**home/landing**, **profile/account**, and **history page UI**, plus a shared nav
shell and motion/polish. None are v1-happy-path blockers, so they do not move ahead
of M5. Notes that shape the build:
- History already has a backend (M7: `/api/history`, `HistoryApiResponse`, RLS).
  M10 only adds the page that renders it — close the existing half-gap (today just a
  dead `#history` link in the tailor shell).
- Profile/account ties to the optional `source_resume` per user already hinted in
  the §3 `tailorings` contract (default resume to re-tailor from).
- Home/landing is net-new; decide public vs. behind-auth as part of the M10 IA step.
- Premium polish elevates M8 from "has an identity" to "feels premium" (motion,
  microinteractions, refined empty/loading states) — M8 still owns core identity +
  the four non-happy states; M10 layers the multi-page shell and polish on top.

### D7 — Feature batch + prompt refinements (Varun, 2026-06-24)
**Decision: committed; scheduled across M4 (prompt), M5/M8 (tailoring UI), M7
(data/persistence), M10 (pages).** Captured while pausing the build after the live
pipeline + native PDF preview were working. Full task list in §8. Headlines:
- **Named tailorings** — user names each tailoring; default "Resume N" when blank;
  used in history recall (M7 data + M5/M8 UI).
- **Base-resume library** — up to **5** LaTeX resumes saved per user, surfaced on the
  home page, used as the source to tailor from. Extends the single `source_resume`
  hint in §3 to a small set (M7 data + M10 UI).
- **Length control** — ask the user (a) is the current resume 1 page, (b) should the
  output be 1 page or longer; influence via prompt and (open question) a post-compile
  page-count check (M4 prompt + M5 inputs).
- **Tighter keyword rules** — inject JD keywords into EXPERIENCE and PROJECT spans;
  touch SKILLS only occasionally when needed; never delete the candidate's existing
  skills/keywords; keep the no-fabrication rule (M4 prompt).
- **"New Tailoring" action** replaces "Clear" — persists the current run to history,
  then resets to a clean page (M5/M8 UI + M7 persistence).
- **User-friendly tailoring UI** + fleshed-out home/history/profile pages (M8/M10).

---

## 2. Scaffold (brief §0 / §12.1 — confirm before building past M1)

```
resutailor/
  app/
    (auth)/                 sign-in / callback           [FRONTEND ui, CODER auth wiring]
    (app)/tailor/page.tsx   main tailoring screen        [FRONTEND]
    (app)/...               home, history, profile pages  [FRONTEND, M10 deferred — D6]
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
| 10 | **Full IA + premium pass (D6, deferred)**: home/landing, profile/account, history page UI, shared nav shell, motion/microinteractions | frontend (+ coder for account data: `source_resume`) | home & profile reachable + keyboard/axe clean · history page lists past tailorings via `/api/history` under RLS (no resume content in URLs) · nav shell consistent across pages · §10 premium identity holds (reviewer checks) · no key reachable from client |

**Dependencies:** M3, M4 → M5. M2 → M5, M6. M5 → M6. Types from M4/M5 (`lib/types.ts`)
must exist before frontend consumes them in M5/M8. **M5, M7, M8 → M10** (M10 needs the
happy path, the history backend, and the core design identity before adding the
multi-page shell and premium polish).

---

## 7. Done (brief §14)

Signed-in user pastes/uploads LaTeX + JD → correctly compiled tailored PDF, layout
identical to original · LaTeX doesn't break on normal resumes; failures recover or
surface cleanly · targeted keywords shown · per-user history under RLS · compile
service scales to zero · UI has a distinct, intentional identity.

---

## 8. Next up — backlog (Varun 2026-06-24; PM routes; from D7)

**Current state:** M1–M7 complete. The live pipeline produces a tailored, compiled
PDF; the preview uses the interim native browser viewer (react-pdf deferred — see the
memory note). M7 added history + storage on Supabase: `tailorings` + `base_resumes`
tables with RLS, `/api/history`, `/api/base-resumes` (≤5 enforced at API + DB trigger),
naming defaults, and PDF persistence to Storage. **Migrations are written but NOT yet
applied to the live DB — pending Varun (see §8.5).** M4 prompt refinements (§8.2) are
also done (keyword/length rules + single page-count re-pass; compile-service redeploy
pending Varun, see §8.5). M8 design pass + M5/M8 tailoring UI (§8.3) are also done: warm editorial ink-on-paper
identity (no §5.5 anti-patterns), the four non-happy states, AA contrast, "New Tailoring",
editable name, and the two length questions. M9 (hardening + privacy review) is also
done — verification-only, no code changes: semgrep `app/api` clean, no high/critical in
`npm audit`, no provider/service key reachable from any client file, no resume/JD content
in logs, weird/truncated/failing inputs all return clean typed errors (reviewer PASS, zero
findings). M10 (full IA + premium pass) is also done:
behind-auth dashboard (base-resume library + recent tailorings), history page, profile,
public landing, shared nav shell, premium polish; backend account-data endpoints
(`GET /api/base-resumes`, `DELETE /api/base-resumes/[id]`, `GET /api/tailorings/[id]/pdf`
signed-URL). **All milestones M1–M10 complete (reviewer PASS).** Remaining work is the
Varun-gated infra in §8.5 (apply migrations, redeploy compile service, confirm env, Vercel
deploy) plus the §8.6 follow-ups. Supabase keys are in place.

### 8.1 — M7 data & persistence (CODER) ✅ DONE (reviewer PASS 2026-06-24)
- Migrations: `tailorings` table per §3 + RLS (`user_id = auth.uid()`). Add a
  `name text` column for the tailoring's display name.
- Naming: `/api/tailor` accepts an optional `name`; when blank, default to
  "Resume N" (N = per-user tailoring count + 1). Return it in the response/history.
- Base-resume library: new `base_resumes` table (`user_id, name, latex, created_at`),
  RLS-secured, **max 5 per user** (enforce in the API; ideally a DB constraint too).
  Supersedes the single `source_resume` hint in §3.
- `/api/history`: list a user's tailorings (id, name, created_at, jd_snippet,
  keywords) under RLS — never resume/JD content in URLs.
- PDF storage: persist the compiled PDF to Supabase storage; set `pdf_path` per row.
- Gate: RLS test (user A cannot read user B), naming defaults, ≤5 base resumes
  enforced, no resume content in URLs/logs.

### 8.2 — M4 prompt refinements (CODER) ✅ DONE (reviewer PASS 2026-06-24)
- Keyword targeting: weave JD keywords into EXPERIENCE and PROJECT spans; touch the
  SKILLS section only occasionally when genuinely needed; never delete the
  candidate's existing skills/keywords; keep the no-fabrication rule. Tighten how
  keywords are evaluated/selected. **(Q2 resolved — Varun 2026-06-24:** "never delete
  existing skills/keywords" is a hard rule about the candidate's SKILLS section of the
  resume — the model may add to it but must never remove an existing skill/keyword. This
  is about resume content, not the `<keywords>` output list.**)**
- Length control: thread `sourceIsOnePage: boolean` and `targetLength: "one-page" |
  "longer"` from the request into the prompt; instruct the model to tighten or expand
  PROSE accordingly (it can only affect length via wording, not structure).
- **Post-compile page-count re-pass (Q1 resolved — Varun 2026-06-24):** after compile,
  check the PDF's page count against `targetLength`. If it misses, run **exactly one**
  condense/expand re-pass (re-tailor PROSE in the missing direction, recompile) — a
  single iteration, not a loop. The compile service returns the page count (or the route
  parses it from the PDF). This re-pass is INDEPENDENT of and bounded separately from the
  M6 compile-repair loop; the two must not multiply.
- Gate: prompt unit tests for the new rules; page-count re-pass runs at most once;
  existing encode/parse/sentinel invariants (§5) still hold.

### 8.3 — M5/M8 tailoring UI (FRONTEND) ✅ DONE (reviewer PASS 2026-06-24, with M8 design pass)
- Replace the "Clear" button with **"New Tailoring"**: save the current result to
  history (M7 endpoint), then reset to a clean input page.
- Editable name field on the result (placeholder shows the "Resume N" default).
- Two length questions in the form (is the source 1 page? want output 1 page or
  longer?) → posted to `/api/tailor`.
- General user-friendliness pass on the tailoring screen.

### 8.4 — M10 pages (FRONTEND + CODER for account data) ✅ DONE (reviewer PASS 2026-06-24)
- **IA (Q3 resolved — Varun 2026-06-24):** two surfaces — a **public landing page**
  (marketing/entry, no auth) AND a **behind-auth dashboard** (the user's saved base
  resumes, recent tailorings, "tailor from this base" entry point). **The behind-auth
  dashboard takes first priority**; the public landing follows.
- Behind-auth dashboard: the user's saved base resumes (up to 5; LaTeX upload/manage;
  "tailor from this base" entry point) + recent tailorings.
- Public landing: marketing entry, unauthenticated; routes signed-in users to the
  dashboard.
- History: list named past tailorings (via `/api/history`); open/download each.
- Profile/account: settings + manage base resumes.
- Shared nav shell across dashboard / history / profile / tailor (the public landing
  may use a lighter marketing nav).

### Resolved decisions (was "Open questions for Varun" — all resolved 2026-06-24)
1. **Page-length enforcement** → folded into §8.2: post-compile page-count check + a
   single (one-iteration) condense/expand re-pass.
2. **Skills/keywords deletion** → folded into §8.2: hard rule, never delete the
   candidate's existing skills in the resume's SKILLS section.
3. **Home page** → folded into §8.4: public landing + behind-auth dashboard, dashboard
   first.

### 8.5 — Pending Varun actions (live infra — gated, not done by agents)
- **Apply M7 migrations to live Supabase** (irreversible-ish; agents do not run these):
  1. `20260624000001_create_tailorings.sql` — `tailorings` table + RLS
  2. `20260624000002_create_base_resumes.sql` — `base_resumes` table + ≤5 trigger + RLS
  3. `20260624000003_storage_pdf_bucket.sql` — private `pdfs` Storage bucket + policies
  Run via `supabase db push` (or `psql $DATABASE_URL`). If the project can't INSERT into
  `storage.buckets` from a migration, create the `pdfs` bucket in the Dashboard (private)
  and apply only the storage-policy section of migration 3. After applying, run the live
  RLS isolation check (user A cannot read user B). **Until applied, /api/history and
  /api/tailor persistence degrade gracefully (tailoringId stays null).**
- **Compile-service redeploy** ✅ DONE 2026-06-25 (project `resutailor-500209`,
  `resutailor-compile-service` @ us-central1). Ships `X-Page-Count` + `X-Overfull-*`
  headers, so the page-count re-pass AND the Layer-2 overflow shortening re-pass are now
  LIVE in prod. NOTE: the two LOW overfull follow-ups in §8.6 (body-path prompt no-op +
  missing pytest) are now on an ACTIVE path — promote them when next in this lane.
- Later (not now): confirm prod env vars (`GEMINI_API_KEY`, `COMPILE_SERVICE_URL`/`_TOKEN`);
  Vercel deploy.

### 8.6 — Known follow-ups (non-blocking; not gate failures)
- **npm audit:** 2 MODERATE advisories from `postcss` (<8.5.10) transitive via `next`.
  No high/critical. The only fix is a breaking `next` downgrade — left in place; revisit
  on a future `next` minor bump. Do NOT run `npm audit fix --force`.
- **react-pdf deferred:** PDF preview still uses the interim native iframe viewer; the
  react-pdf/pdfjs-dist webpack crash is the deferred cleanup (see the auto-memory note).
- **Auth `/callback` allowlist fixed (2026-06-24):** middleware allowlisted `/auth/callback`
  but the real route is `/callback` (route group `(auth)` is stripped from the URL).
  Fixed in commit `4955e1e`; verify the live magic-link/OAuth round-trip during the env
  + deploy pass.
- **Headless axe:** a11y verdicts across M8/M10 rest on `eslint-plugin-jsx-a11y` + manual
  contrast/semantic review; no browser/axe harness in the build env. Run a real axe pass
  in a browser before/after the Vercel deploy.
- **Client auth env/callback (FIXED 2026-06-25, commit `22c2110`):** `lib/env.public.ts`
  passed the whole `process.env` object to `parseEnv`, so `NEXT_PUBLIC_*` were `undefined`
  in the browser bundle (webpack only inlines literal member access) → Zod crash on every
  `"use client"` page. And `SignInForm` magic-link `emailRedirectTo` pointed at the
  non-existent `/auth/callback`. Both fixed; live sign-in confirmed working.

- **Overfull re-pass — tie up at compile-service redeploy (2026-06-25):** Layer 2 of the
  line-overflow fix (Overfull \hbox detection → one shortening re-pass) is gated on the
  compile-service redeploy that ships the `X-Overfull-*` headers (same gate as M4's
  `X-Page-Count`). Two LOW reviewer findings to clear THEN, since the path is inert until
  redeploy: (a) `buildShorteningPrompt` body/tier-2 branch embeds no prior content so the
  re-pass is a no-op on the fallback path — pass `previousLatex` (encoded) into the
  body-path `OverfullContext` and embed it, mirroring `buildRepairPrompt`'s body branch;
  (b) add a pytest for `compile-service/server.py::_parse_overfull_warnings` (currently only
  a TS reimplementation in `tests/tailor/overfull-detection.test.ts` covers the regex).
  Layer 1 (per-span length discipline in the prompt) is live now and is the primary guard.

### 8.7 — Polish & public-launch backlog (Varun 2026-06-25; PM routes)

Pre-launch product/brand pass. Order (Varun 2026-06-25): **(1) compile-service redeploy ✅ DONE
2026-06-25 → (2) Attune rebrand + friendlier copy (one sweep) → (3) center PDF loading
animation → (4) Supabase SMTP → (5) react-pdf viewer (replace the interim native iframe;
see §8.6) → (6) Google/GitHub OAuth LAST.** OAuth is gated on Varun registering the OAuth
apps + adding client id/secret in Supabase, so it stays the final step.

- **Rebrand → "Attune" (Varun chose 2026-06-25):** replaces "ResuTailor" (which collides
  with an existing product). Wordmark/voice: "Attune — attune your resume to the role."
  Availability reality: the bare name is widely taken — npm `attune` (v0.9.0) exists and
  attune.com/.app/.io/getattune/useattune/tryattune all resolve; `attuneresume.com` had no
  A record (verify at a registrar). So acquire a qualified domain (e.g. attuneresume.com /
  attune.cv / joinattune / attunehq) before locking outward URLs. Rename sweep (do as ONE
  deliberate pass, ideally bundled with the copy rewrite): `AppNav` wordmark, landing +
  all user-visible copy, `<title>`/OG metadata, `package.json` name, README/docs, code
  comments mentioning "ResuTailor", Supabase project display name. The functional `[ResuTailor]`
  env-error prefix and similar internal log tags can rename too but are low-priority/non-user-facing.
- **Customer-facing copy (FRONTEND):** rewrite UI/landing wording to be friendly,
  warm, and polished — approachable to non-technical customers, "looks like a real
  product." Specifically: **drop the "Tectonic" mention** (users don't need the LaTeX
  engine name) but **KEEP the time estimate** in the compile stage (Varun likes it —
  reword without naming the engine, e.g. "Compiling your PDF — usually 20–30s"). Audit
  all user-visible strings (loading sublabels, hints, empty states, landing) for the new
  friendlier voice + the new brand name.
- **Center PDF-area loading animation (FRONTEND):** add a smooth loading animation in
  the CENTER PDF panel during a run (currently only the left sidebar shows progress).
  On-brand (paper/amber, no glassy/gradient), e.g. a shimmer/skeleton over the PDF hero
  area that resolves into the real preview. Keep it accessible (respect
  `prefers-reduced-motion`; `aria-busy`).
- **Supabase SMTP + OAuth (CODER + Varun infra):** the default Supabase email sender has
  a low magic-link rate limit. Configure a real SMTP provider in Supabase Auth to lift it
  (Varun: dashboard/secrets). Add **Google and/or GitHub OAuth** providers (Varun:
  register OAuth apps + client id/secret in Supabase; CODER: wire the provider buttons via
  `signInWithOAuth`, ensure the `/callback` PKCE exchange already in place handles them —
  it does). Add the providers' redirect URLs to the Supabase allowlist.
