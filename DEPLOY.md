# Deploying Attune

A practical, ordered checklist for getting `main` live on Vercel. Work top to
bottom — later steps assume the earlier ones are done.

Stack recap: Next.js (App Router) on **Vercel** · **Supabase** (auth, Postgres,
storage) · Gemini behind a provider seam · **Tectonic compile service** on Cloud
Run (already deployed, scale-to-zero).

---

## 0. Pre-flight (local)

- [ ] On `main`, clean tree: `git status` shows nothing to commit.
- [ ] Dependencies install and the production build passes:
  ```bash
  npm install
  npm run build
  ```
- [ ] (Optional) Smoke-test the production server locally:
  ```bash
  npx next start
  # http://localhost:3000 → / and /sign-in load; /dashboard and /tailor
  # redirect to sign-in when signed out.
  ```

> Note: the react-pdf viewer is **not** on `main` — the PDF preview ships with
> the native `<iframe>` viewer (works today). The react-pdf swap lives on branch
> `wip/react-pdf-viewer`; its scope-hoisting fix did NOT resolve the browser
> crash, so it stays parked. See the deferred memory note for remaining ideas.

---

## 1. Git remote (one-time)

There is no remote configured yet. Vercel deploys from a Git host.

- [ ] Create an empty GitHub repo (private).
- [ ] Add it and push `main`:
  ```bash
  git remote add origin git@github.com:<you>/attune.git
  git push -u origin main
  ```

---

## 2. Supabase (database + auth)

### 2a. Apply the migrations (currently NOT applied to the live DB)

From `supabase/migrations/`, in order:

1. `20260624000001_create_tailorings.sql` — `tailorings` table + RLS
2. `20260624000002_create_base_resumes.sql` — `base_resumes` table + ≤5 trigger + RLS
3. `20260624000003_storage_pdf_bucket.sql` — private `pdfs` Storage bucket + policies

```bash
supabase db push        # or: psql "$DATABASE_URL" -f <each file>
```

If the project can't `INSERT` into `storage.buckets` from a migration, create the
`pdfs` bucket in the Dashboard (set it **private**) and apply only the
storage-policy section of migration 3.

- [ ] Migrations applied.
- [ ] RLS isolation verified: user A cannot read user B's `tailorings`.

> Until this is done the app still runs — history/persistence degrade gracefully
> (`tailoringId` stays `null`, history empty).

### 2b. Auth settings

The shipped sign-in is **email + password** (no email verification yet).

- [ ] **Authentication → Providers → Email → "Confirm email": OFF.**
  ```
  With it on, sign-up creates an unconfirmed user and the form can't complete
  sign-in (verification UI is intentionally disabled for now).
  ```
- [ ] **Authentication → URL Configuration**: add the production URL (e.g.
  ```
  `https://attune.vercel.app` or your custom domain) to **Site URL** and the
  **Redirect allowlist** (covers the `/callback` route used by the deferred
  OAuth flow).
  ```

---

## 3. Vercel project

- [ ] Import the GitHub repo into Vercel. Framework preset: **Next.js**
  ```
  (build `next build`, output handled automatically). No special config.
  ```
- [ ] Set Environment Variables (Production + Preview). Values from your
  ```
  `.env.local` / secrets — **never** commit them.
  ```


| Variable                        | Scope  | Notes                                         |
| ------------------------------- | ------ | --------------------------------------------- |
| `GEMINI_API_KEY`                | Server | Gemini provider key                           |
| `SUPABASE_SERVICE_ROLE_KEY`     | Server | privileged; server-only, never `NEXT_PUBLIC_` |
| `COMPILE_SERVICE_URL`           | Server | Cloud Run compile service URL                 |
| `COMPILE_SERVICE_TOKEN`         | Server | shared bearer secret for the compile endpoint |
| `NEXT_PUBLIC_SUPABASE_URL`      | Public | Supabase project URL                          |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Public | Supabase anon key                             |


- [ ] Do **not** set `DEV_PREVIEW_NO_AUTH` (dev-only; inert in prod, leave unset).
- [ ] Deploy (push to `main`, or trigger from the Vercel dashboard).

---

## 4. Compile service (already deployed — verify only)

The Tectonic service runs on Cloud Run (`resutailor-compile-service` @
us-central1, project `resutailor-500209`), scale-to-zero, and ships the
`X-Page-Count` / `X-Overfull-`* headers.

- [ ] `COMPILE_SERVICE_URL` / `COMPILE_SERVICE_TOKEN` in Vercel match the live
  ```
  service.
  ```
- [ ] Cold-start sanity: the first compile after idle may take ~20–30s (expected).

---

## 5. Post-deploy smoke test (in a real browser)

- [ ] Landing (`/`) loads; "Sign in" routes to `/sign-in`.
- [ ] **Create account** with email + password → lands on `/dashboard`.
- [ ] Sign out, **sign in** again with the same credentials.
- [ ] Run a tailoring: paste LaTeX + a JD → tailored PDF renders in the preview,
  ```
  keywords show, **Download PDF** and **Download .tex** work.
  ```
- [ ] History lists the run; opening it works (requires §2a migrations).
- [ ] Browser console is clean (no secrets, no unhandled errors).
- [ ] Accessibility: run an axe pass in the browser (no headless axe in CI).

---

## Known follow-ups (not blockers)

- **react-pdf viewer** — on branch `wip/react-pdf-viewer`; the scope-hoisting
fix did NOT solve the browser crash (still reproduces in a prod build, not in
`next dev`). Remaining ideas: pdfjs legacy build, pin pdfjs version, or
Turbopack. Native `<iframe>` viewer ships in the meantime.
- **Forgot-password + email verification** — deferred; re-enabling email auth
brings real **SMTP** config back into scope (default Supabase sender is
rate-limited).
- **Google/GitHub OAuth** — last item; gated on registering the OAuth apps and
adding client id/secret in Supabase. `/callback` already handles the PKCE
exchange.
- **npm audit** — 2 moderate `postcss` advisories (transitive via `next`); no
high/critical. Do not run `npm audit fix --force`.
- **Branding** — acquire an Attune domain; rename the Supabase project display
name; the Cloud Run service still uses the old `resutailor-`* name (rename on
its next redeploy).

