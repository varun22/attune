# Attune

Attune re-tailors your existing LaTeX résumé to a specific job description and
hands back a freshly compiled PDF, with the same layout you designed and the
wording tuned to the role. You bring a `.tex` résumé and a job posting; you get
back a PDF that looks identical to your original but reads like it was written
for that job.

The whole point is that it doesn't touch your formatting. A lot of "AI résumé"
tools regenerate the document and quietly wreck your spacing, fonts, and section
order. Attune leaves the LaTeX structure alone and only rewrites the
natural-language text inside it.

## Why this is harder than it looks

The first version of this project kept breaking, always in the same way: the
model would emit LaTeX that didn't compile. A stray `\&`, a dropped brace, an
"improved" command, and the whole document failed. The fix wasn't a better
prompt. It was changing what the model is allowed to touch.

So a few of the rules here are structural rather than advisory:

- **The model never writes LaTeX.** Instead of handing it the document and
  asking nicely, the pipeline extracts only the natural-language spans (the
  prose inside `\resumeItem{...}`, the text of a bullet, the summary line),
  gives each one an id, and sends the model a plain map of `id → text`. The
  rewritten text gets spliced back into the exact byte positions it came from.
  The wrappers, environments, and delimiters never reach the model at all.
- **Backslashes are encoded before every model call and decoded after.** This
  happens in code, not in the prompt. Telling a model "please escape your
  backslashes" is how v1 failed; doing it deterministically is how this one
  doesn't.
- **Model output is XML-delimited and pulled out with a regex** (`<latex>`,
  `<keywords>`). Nothing parses model output as JSON. A missing closing tag
  counts as a failure and triggers a retry rather than shipping half a document.
- **Compile failures get a bounded repair loop.** If the PDF doesn't build, the
  error log goes back to the model for up to two repair attempts before anyone
  sees a problem. You never get a raw LaTeX trace or a blank screen.
- **Nothing gets fabricated.** The model rephrases and re-emphasizes real
  experience. It won't invent employers, skills, or projects.

The full reasoning is in `PLAN.md` (decision D1 covers the span-substitution
approach), and the invariants are enforced via `CLAUDE.md`.

## How a tailoring run works

1. You paste your LaTeX source and a job description (and optionally name the
   run, and say whether you want one page or more).
2. The LaTeX is split into immutable structure plus editable text spans.
3. Backslashes get encoded, the spans go to Gemini with the job description, and
   the rewritten spans come back XML-delimited.
4. The spans are decoded and spliced back into their original positions.
5. The reassembled `.tex` goes to the compile service, which returns a PDF, or
   an error log that kicks off the repair loop.
6. If you asked for a specific length, there's a single page-count re-pass that
   tightens or expands the prose and recompiles once.
7. You get the PDF in the preview, a keyword-coverage breakdown, and download
   buttons for both the PDF and the `.tex`.

## Stack

- **Next.js** (App Router) + TypeScript + Tailwind for the app
- **Supabase** for auth, Postgres, and storage (everything row-level secured, so
  you only ever touch your own rows)
- **Gemini** for the rewriting, behind a provider seam so it can be swapped
- **Tectonic** running on Cloud Run for LaTeX compilation. It scales to zero, so
  there's no always-on LaTeX server costing money while nobody's compiling.
- **Vercel** for hosting

## Project layout

```
app/
  (auth)/            sign-in page + the OAuth callback route
  (app)/             dashboard, tailor, history, profile
  api/               the pipeline and data routes (tailor, history, base-resumes…)
components/          UI + the PDF preview
design/             design tokens and type scale
lib/
  latex/            split · encode · parse · reassemble · sanitize
  tailor/           provider seam, Gemini impl, prompt, keyword analysis
  jd/               job-description ingestion boundary (URL ingestion is a v2 seam)
  compile/          client for the Tectonic service
  supabase/         server + browser clients
  db/               tailorings + base-resume queries
  types.ts          shared contract types
compile-service/    standalone Tectonic container (Dockerfile + server.py)
supabase/migrations/ schema + RLS policies
tests/              vitest suites, organized by the code they cover
```

Backend logic lives entirely under `lib/`, `app/api/`, `compile-service/`, and
`supabase/`. Anything secret stays server-side and never gets referenced from a
`"use client"` file or shipped to the browser. Résumé and job-description content
never goes into URLs, query strings, logs, or analytics.

## Running it locally

You'll need Node, a Supabase project, a Gemini API key, and the compile service
URL + token.

```bash
npm install
cp .env.example .env.local   # then fill in real values
npm run dev                  # http://localhost:3000
```

The env vars are validated with Zod at boot, so a missing or malformed one fails
loudly instead of breaking halfway through a request. Server-only secrets
(`GEMINI_API_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `COMPILE_SERVICE_URL`,
`COMPILE_SERVICE_TOKEN`) never carry the `NEXT_PUBLIC_` prefix; the two public
Supabase vars do.

There's a dev-only flag, `DEV_PREVIEW_NO_AUTH`, that lets you view protected
routes without signing in. It only works when `NODE_ENV=development` and is inert
in any production build.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Dev server |
| `npm run build` | Production build |
| `npm run start` | Serve the production build |
| `npm run lint` | ESLint |
| `npm run test` | Vitest |

## Tests

The suite leans on the parts that have to be correct: the LaTeX round-trip
(extract a résumé's spans, reinsert them unchanged, and the bytes must match the
original exactly), the encode/decode cycle, the XML parser's handling of
truncated output, the compile repair loop, keyword analysis, and the RLS
policies that keep one user out of another's data.

```bash
npm run test
```

## Deploying

`DEPLOY.md` has the ordered checklist: git remote, Supabase migrations and auth
settings, Vercel env vars, the compile-service check, and a post-deploy smoke
test.

## Status

The core pipeline works end to end: paste in a résumé and a job description, get
a tailored, correctly compiled PDF with the layout intact. Auth is email +
password. A few things are deliberately parked:

- The PDF preview currently uses the browser's native viewer. A richer react-pdf
  version is on the `wip/react-pdf-viewer` branch, but it still hits a pdfjs
  bundling crash in the browser, so it's on hold.
- Forgot-password and email verification are next, which is also when real SMTP
  comes back into the picture.
- Google/GitHub OAuth is last, since it needs the OAuth apps registered first.
