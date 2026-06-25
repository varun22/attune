/**
 * app/api/tailor/route.ts — Orchestration route: resume + JD → tailored PDF.
 *
 * ## Pipeline (in order)
 *
 *  1. Authenticate the user via the Supabase server client. Unauthenticated
 *     requests are rejected with 401 before any resume content is read.
 *  2. Parse and zod-validate the JSON request body. Malformed or oversized
 *     payloads return a clear 4xx. Resume/JD content is NEVER logged.
 *  3. `getJobDescription()` — cleans and caps the JD text (v2 URL seam).
 *  4. `extractSpans()` — pull natural-language text spans out of the LaTeX
 *     source (D1 span-substitution path).
 *     If the document yields no clean spans (`usedFallback: true`), route to
 *     the tier-2 full-document path instead.
 *  5. `tailorResume()` via the TailorProvider seam — encode/decode is internal
 *     to the provider layer (structural invariant §5.1).
 *  6. `reassemble()` — splice rewritten spans back into the original source at
 *     their exact character positions (or use the tier-2 full body directly).
 *  7. `compile()` — send the rebuilt LaTeX to the compile service. On compile
 *     failure a clean typed error is returned (no raw trace). The M6 repair
 *     loop will hook into this step; for M5 we surface a single clean failure.
 *  8. Return the PDF bytes as a base64-encoded string in a JSON envelope,
 *     together with the extracted keywords. See TailorApiResponse in lib/types.ts
 *     for the full shape rationale.
 *
 * ## Privacy invariants (CLAUDE.md — enforced here)
 *
 * - Resume LaTeX and JD text are NEVER written to logs, console output,
 *   response error messages, or query strings.
 * - Only metadata is logged: request method, content lengths, status codes,
 *   and error categories (not error messages containing user content).
 *
 * ## Injectability (for tests)
 *
 * The route accepts optional dependency-injection overrides via module-level
 * factory functions. Tests can call `POST` directly after setting the overrides
 * via `setTestOverrides()` and `clearTestOverrides()`. Production callers use
 * the default path (env-driven provider + real compile client config).
 *
 * @module app/api/tailor/route
 */

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getJobDescription } from "@/lib/jd/getJobDescription";
import { extractSpans } from "@/lib/latex/split";
import { reassemble } from "@/lib/latex/reassemble";
import { compile } from "@/lib/compile/client";
import type { TailorProvider, TailorApiResponse, CompileResult, KeywordAnalysis, ShortenInput } from "@/lib/types";
import { analyzeKeywords, stripLatex } from "@/lib/tailor/keywordAnalysis";
import { getTestOverrides } from "@/lib/tailor/route-overrides";
import { SentinelIntegrityError } from "@/lib/latex/encode";
import { sanitizeRewrite } from "@/lib/latex/sanitize";
import {
  toJdSnippet,
  resolveDisplayName,
  insertTailoring,
} from "@/lib/db/tailorings";

// ---------------------------------------------------------------------------
// Input validation schema
// ---------------------------------------------------------------------------

/**
 * MAX_LATEX_CHARS — hard ceiling for the LaTeX resume source.
 *
 * A typical LaTeX resume is 5–15 KB. 200 KB (≈ 200 000 chars) is a generous
 * ceiling that blocks obviously oversized payloads while accepting any
 * reasonable resume.
 */
const MAX_LATEX_CHARS = 200_000;

/**
 * MAX_JD_CHARS — hard ceiling for the raw JD text before cleaning/capping.
 *
 * After getJobDescription() the text is further capped at JD_CHAR_CAP (6000).
 * This ceiling gates the raw input before any processing.
 */
const MAX_JD_CHARS = 50_000;

const requestSchema = z.object({
  latex: z
    .string()
    .min(1, "latex is required")
    .max(MAX_LATEX_CHARS, `latex must be at most ${MAX_LATEX_CHARS} characters`),
  jd: z
    .string()
    .min(1, "jd is required")
    .max(MAX_JD_CHARS, `jd must be at most ${MAX_JD_CHARS} characters`),
  // Optional display name for this tailoring (max 120 chars).
  // When absent or blank the route defaults to "Resume N".
  name: z
    .string()
    .max(120, "name must be at most 120 characters")
    .optional(),
  // M4: optional length-control fields (TailorApiRequest §8.2).
  // Both are optional so existing callers/tests keep working without change.
  sourceIsOnePage: z.boolean().optional(),
  targetLength: z.enum(["one-page", "longer"]).optional(),
});

// ---------------------------------------------------------------------------
// Provider resolution
// ---------------------------------------------------------------------------

/**
 * resolveProvider — return the TailorProvider to use for this request.
 *
 * Selection order:
 *   1. Injected test override (highest priority — deterministic in tests).
 *   2. GeminiTailorProvider when GEMINI_API_KEY is present (production).
 *   3. MockTailorProvider as the offline fallback (dev without a key).
 *
 * The dynamic import of GeminiTailorProvider is deferred so that:
 *   - Tests that inject a mock never load the Gemini SDK.
 *   - The module can be imported without triggering env validation.
 */
async function resolveProvider(): Promise<TailorProvider> {
  const overrides = getTestOverrides();
  if (overrides?.provider) return overrides.provider;

  // Prefer real Gemini when the key is available.
  if (process.env.GEMINI_API_KEY) {
    const { GeminiTailorProvider } = await import(
      "@/lib/tailor/gemini"
    );
    return new GeminiTailorProvider();
  }

  // Offline fallback — exercises the real encode/parse pipeline.
  const { MockTailorProvider } = await import("@/lib/tailor/provider");
  return new MockTailorProvider();
}

// ---------------------------------------------------------------------------
// POST handler
// ---------------------------------------------------------------------------

export async function POST(request: NextRequest): Promise<NextResponse> {
  // -------------------------------------------------------------------------
  // Step 1: Authenticate
  // -------------------------------------------------------------------------

  // We authenticate via the Supabase server client which reads session cookies.
  // The createSupabaseServerClient() call reads from lib/env at module load of
  // server.ts, but the actual network call is deferred until getUser().
  //
  // We gate authentication BEFORE reading the body so that unauthenticated
  // callers never cause the server to process resume content.
  //
  // `supabaseClient` is kept in scope so Step 8 (persistence) can reuse the
  // same authenticated client without a second createSupabaseServerClient() call.
  let userId: string;
  let supabaseClient: Awaited<ReturnType<typeof createSupabaseServerClient>>;
  try {
    supabaseClient = await createSupabaseServerClient();
    const {
      data: { user },
      error,
    } = await supabaseClient.auth.getUser();
    if (error || !user) {
      return NextResponse.json(
        { ok: false, error: "Authentication required." } satisfies TailorApiResponse,
        { status: 401 },
      );
    }
    userId = user.id;
  } catch {
    // Infrastructure failure (Supabase unreachable, env not set, etc.).
    // Do NOT include the error message — it might contain env details.
    return NextResponse.json(
      { ok: false, error: "Authentication service unavailable." } satisfies TailorApiResponse,
      { status: 503 },
    );
  }

  // -------------------------------------------------------------------------
  // Step 2: Parse and validate the request body
  // -------------------------------------------------------------------------

  let latex: string;
  let jd: string;
  let requestedName: string | undefined;
  let sourceIsOnePage: boolean | undefined;
  let targetLength: "one-page" | "longer" | undefined;

  try {
    // We parse raw JSON ourselves (not request.formData) because the body is
    // a JSON object, not a multipart upload. Next.js does not auto-parse POST
    // bodies; we must consume the stream once.
    const raw: unknown = await request.json();
    const parsed = requestSchema.safeParse(raw);
    if (!parsed.success) {
      const messages = parsed.error.issues
        .map((i) => i.message)
        .join("; ");
      return NextResponse.json(
        {
          ok: false,
          // Validation messages are safe to surface — they describe field
          // constraints, not resume content.
          error: `Invalid request: ${messages}`,
        } satisfies TailorApiResponse,
        { status: 422 },
      );
    }
    latex = parsed.data.latex;
    jd = parsed.data.jd;
    requestedName = parsed.data.name;
    sourceIsOnePage = parsed.data.sourceIsOnePage;
    targetLength = parsed.data.targetLength;
  } catch {
    return NextResponse.json(
      { ok: false, error: "Request body must be valid JSON with latex and jd fields." } satisfies TailorApiResponse,
      { status: 400 },
    );
  }

  // -------------------------------------------------------------------------
  // Step 3: Get / clean the job description
  // -------------------------------------------------------------------------

  let cleanedJd: string;
  try {
    cleanedJd = await getJobDescription({ type: "text", content: jd });
  } catch {
    return NextResponse.json(
      { ok: false, error: "Failed to process job description." } satisfies TailorApiResponse,
      { status: 422 },
    );
  }

  // -------------------------------------------------------------------------
  // Step 4: Extract spans (D1 span-substitution path)
  // -------------------------------------------------------------------------

  const { spans, usedFallback } = extractSpans(latex);

  // -------------------------------------------------------------------------
  // Step 5: Tailor via the provider seam
  //
  // M6 Part B — Bounded sentinel-integrity retry loop (≤2 retries).
  //
  // When the provider throws SentinelIntegrityError (orphaned ⟦ in model
  // output), we retry the ENTIRE tailorResume call. This is a SEPARATE loop
  // from the compile repair loop in Step 7 — they are independently bounded so
  // they do not multiply (max total model calls = 3 tailor × 3 compile = 9,
  // but in practice exhaustion of either loop stops the other).
  // -------------------------------------------------------------------------

  let provider: TailorProvider;
  try {
    provider = await resolveProvider();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Tailoring service unavailable." } satisfies TailorApiResponse,
      { status: 503 },
    );
  }

  // resumeSpans built once here so the repair loop can reference them.
  const resumeSpans = !usedFallback
    ? spans.map((s) => ({
        id: s.id,
        text: s.text,
        byteOffset: s.start,
        byteLength: s.end - s.start,
      }))
    : null;

  // Initialized to satisfy TypeScript's definite-assignment analysis.
  // Both are always set before use: `break` exits the while loop only after
  // a successful tailor call that sets both variables.
  let tailoredLatex = "";
  let keywords: string[] = [];

  // MAX_SENTINEL_RETRIES: maximum number of tailor re-attempts after a
  // SentinelIntegrityError. The initial call is attempt 0; this allows 2 more.
  const MAX_SENTINEL_RETRIES = 2;
  let sentinelAttempt = 0;

  while (true) {
    try {
      if (usedFallback) {
        // Tier-2 path: no clean spans found — send the full document body.
        const output = await provider.tailorResume({
          resumeBody: latex,
          jobDescription: cleanedJd,
          sourceIsOnePage,
          targetLength,
        });
        tailoredLatex = output.rewritten["body"] ?? latex;
        keywords = output.keywords;
      } else {
        // Primary path: span substitution. resumeSpans is non-null whenever
        // usedFallback is false (built at line 242), but TS can't correlate the
        // two variables, so narrow explicitly.
        if (resumeSpans === null) {
          // Unreachable: resumeSpans is null iff usedFallback is true.
          throw new Error("Internal error: missing spans on the non-fallback path.");
        }
        const output = await provider.tailorResume({
          resumeSpans,
          jobDescription: cleanedJd,
          sourceIsOnePage,
          targetLength,
        });
        // Step 5b: Sanitize — escape bare LaTeX specials the model may have
        // introduced (e.g. a bare `&` from a JD phrase like "R&D") and validate
        // brace balance + no invented commands. A span that fails validation falls
        // back silently to the original text so the document always compiles.
        // This is a DETERMINISTIC layer that runs before reassemble; it reduces
        // how often the compile repair loop is needed.
        const sanitizedRewritten: Record<string, string> = {};
        for (const span of resumeSpans) {
          const rewrittenText = output.rewritten[span.id];
          if (rewrittenText !== undefined) {
            sanitizedRewritten[span.id] = sanitizeRewrite(span.text, rewrittenText);
          }
        }
        // Step 6: Reassemble — splice sanitized rewritten spans back into the original source.
        tailoredLatex = reassemble(latex, spans, sanitizedRewritten);
        keywords = output.keywords;
      }
      // Successful tailor — exit the sentinel retry loop.
      break;
    } catch (err) {
      if (err instanceof SentinelIntegrityError && sentinelAttempt < MAX_SENTINEL_RETRIES) {
        // Orphaned sentinel — transient model corruption. Log category only
        // (no resume content). Retry.
        sentinelAttempt++;
        console.error(
          `[tailor] SentinelIntegrityError on tailor attempt ${sentinelAttempt} — retrying (${MAX_SENTINEL_RETRIES - sentinelAttempt} left)`,
        );
        continue;
      }
      if (err instanceof SentinelIntegrityError) {
        // Exhausted sentinel retries.
        console.error(
          `[tailor] SentinelIntegrityError exhausted ${MAX_SENTINEL_RETRIES} retries — giving up`,
        );
        return NextResponse.json(
          {
            ok: false,
            error:
              "Tailoring failed due to a repeated encoding error. Please try again.",
          } satisfies TailorApiResponse,
          { status: 500 },
        );
      }
      // Some other error from the provider — log category only, no content.
      const category = err instanceof Error ? err.constructor.name : "UnknownError";
      console.error(`[tailor] tailorResume failed: ${category}`);
      return NextResponse.json(
        { ok: false, error: "Tailoring failed. Please try again." } satisfies TailorApiResponse,
        { status: 500 },
      );
    }
  }

  // -------------------------------------------------------------------------
  // Step 7: Compile (with M6 bounded repair loop)
  //
  // On a 422 compile failure we ask the provider to repair the LaTeX and
  // recompile. Maximum 2 repair attempts (so at most 3 compiles total:
  // initial + 2 repairs). Structural encoding (§5.1) is enforced inside the
  // provider's repairLatex method — the route only calls it.
  //
  // The compile repair loop is INDEPENDENT of the sentinel retry loop above.
  // They share no state and are each bounded separately so they cannot
  // multiply beyond their individual caps.
  //
  // Privacy: compileResult.log is forwarded to the provider for model context
  // only. It is NEVER console.logged or included in the HTTP response.
  // -------------------------------------------------------------------------

  const overrides = getTestOverrides();
  const compileFn = overrides?.compileFn;
  const compileConfig = overrides?.compileConfig;

  /**
   * runCompile — run a single compile attempt.
   * Uses the injected compileFn (M6 tests) or the real compile() (production).
   * THROWS on infrastructure errors; returns CompileResult on LaTeX errors.
   */
  async function runCompile(tex: string): Promise<CompileResult> {
    if (compileFn) {
      return compileFn(tex);
    }
    return compile(tex, compileConfig);
  }

  // Initial compile attempt.
  let compileResult: CompileResult;
  try {
    compileResult = await runCompile(tailoredLatex);
  } catch (err) {
    const category = err instanceof Error ? err.constructor.name : "UnknownError";
    console.error(`[tailor] compile() threw an infrastructure error: ${category}`);
    return NextResponse.json(
      {
        ok: false,
        error: "The compile service is temporarily unavailable. Please try again.",
      } satisfies TailorApiResponse,
      { status: 503 },
    );
  }

  // MAX_REPAIR_ATTEMPTS: maximum number of compile-repair cycles.
  // Total compiles = 1 (initial) + MAX_REPAIR_ATTEMPTS (≤2).
  const MAX_REPAIR_ATTEMPTS = 2;

  if (!compileResult.ok) {
    // Only attempt repair if the provider supports it.
    if (typeof provider.repairLatex !== "function") {
      console.error("[tailor] LaTeX compile failed, provider has no repairLatex (log omitted for privacy)");
      return NextResponse.json(
        {
          ok: false,
          error:
            "The resume could not be compiled after tailoring. " +
            "This may be caused by complex LaTeX that the tailoring pass altered. " +
            "Please try again or simplify your resume's LaTeX.",
        } satisfies TailorApiResponse,
        { status: 422 },
      );
    }

    let repairAttempt = 0;

    while (!compileResult.ok && repairAttempt < MAX_REPAIR_ATTEMPTS) {
      repairAttempt++;
      console.error(
        `[tailor] LaTeX compile failed — repair attempt ${repairAttempt}/${MAX_REPAIR_ATTEMPTS} (log omitted for privacy)`,
      );

      // Prepare repair input. The compile log is safe to send to the model
      // (same trust boundary as the resume) but must never be logged here.
      let repairOutput;
      try {
        repairOutput = await provider.repairLatex({
          compileLog: compileResult.log, // forwarded to model only — not logged
          failedLatex: tailoredLatex,
          path: usedFallback ? "body" : "span",
          originalSpans: resumeSpans ?? undefined,
          jobDescription: cleanedJd,
        });
      } catch (repairErr) {
        // Repair provider call failed (parse error, sentinel error, etc.).
        // Log category only; don't expose internals.
        const category =
          repairErr instanceof Error ? repairErr.constructor.name : "UnknownError";
        console.error(`[tailor] repairLatex attempt ${repairAttempt} failed: ${category}`);
        // Break out of repair loop — we'll surface the exhaustion error below.
        break;
      }

      // Rebuild the tailored LaTeX from the repair output.
      if (usedFallback) {
        tailoredLatex = repairOutput.rewritten["body"] ?? tailoredLatex;
      } else {
        // Apply the same sanitization to repaired span rewrites so a repair
        // attempt that re-introduces bare specials is also deterministically
        // fixed before reassembly.
        const sanitizedRepairRewritten: Record<string, string> = {};
        if (resumeSpans !== null) {
          for (const span of resumeSpans) {
            const rewrittenText = repairOutput.rewritten[span.id];
            if (rewrittenText !== undefined) {
              sanitizedRepairRewritten[span.id] = sanitizeRewrite(span.text, rewrittenText);
            }
          }
        }
        tailoredLatex = reassemble(latex, spans, sanitizedRepairRewritten);
      }

      // Recompile with the repaired LaTeX.
      try {
        compileResult = await runCompile(tailoredLatex);
      } catch (infraErr) {
        // Infrastructure error during repair compile — stop the loop.
        const category =
          infraErr instanceof Error ? infraErr.constructor.name : "UnknownError";
        console.error(
          `[tailor] compile() threw during repair attempt ${repairAttempt}: ${category}`,
        );
        return NextResponse.json(
          {
            ok: false,
            error: "The compile service is temporarily unavailable. Please try again.",
          } satisfies TailorApiResponse,
          { status: 503 },
        );
      }
    }

    // If still failing after all repair attempts, surface a clean error.
    if (!compileResult.ok) {
      console.error(
        `[tailor] LaTeX compile still failing after ${repairAttempt} repair attempt(s) (log omitted for privacy)`,
      );
      return NextResponse.json(
        {
          ok: false,
          error:
            "The resume could not be compiled after tailoring. " +
            "This may be caused by complex LaTeX that the tailoring pass altered. " +
            "Please try again or simplify your resume's LaTeX.",
        } satisfies TailorApiResponse,
        { status: 422 },
      );
    }
  }

  // -------------------------------------------------------------------------
  // Step 7b: Page-count re-pass (M4, §8.2 — Q1 resolved)
  //
  // After a SUCCESSFUL compile, compare the PDF page count against targetLength.
  // If the count misses the target (e.g. target "one-page" but >1 page, or
  // target "longer" but only 1 page), run EXACTLY ONE condense/expand re-pass:
  //   - Re-tailor the PROSE in the needed direction (tighten or expand).
  //   - Recompile once.
  //
  // Boundedness contract:
  //   - This block runs AT MOST ONCE per request — it is NOT a loop.
  //   - It is INDEPENDENT of the M6 compile-repair loop (Step 7) and the
  //     sentinel-retry loop (Step 5). The three loops share NO iteration state
  //     and cannot multiply: repair loop ≤3 compiles, sentinel ≤3 tailor calls,
  //     page-count re-pass = 1 extra tailor + 1 extra compile at most.
  //   - If targetLength is absent, the block is skipped entirely (no change
  //     to existing callers or test behaviour).
  //   - If the compile service has NOT been redeployed with the M4 changes,
  //     compileResult.pageCount is undefined → the block is skipped gracefully.
  //
  // Privacy: no resume/JD content in logs — only page count and direction.
  // -------------------------------------------------------------------------

  // Scope the re-pass to only run when:
  //   1. The initial+repair compile succeeded (compileResult.ok).
  //   2. targetLength was requested.
  //   3. The compile service returned a page count (post-redeploy only).
  if (
    compileResult.ok &&
    targetLength !== undefined &&
    compileResult.pageCount !== undefined &&
    compileResult.pageCount > 0
  ) {
    const actualPages = compileResult.pageCount;
    const wantOnePage = targetLength === "one-page";
    const targetMissed = wantOnePage ? actualPages > 1 : actualPages <= 1;

    if (targetMissed) {
      // Determine which direction to push: "one-page" → tighten, "longer" → expand.
      const repassDirection: "one-page" | "longer" = targetLength;
      console.error(
        `[tailor] page-count re-pass: actual=${actualPages} target=${repassDirection} — running single re-tailor`,
      );

      // Snapshot the pre-repass state so we can fall back if the re-pass
      // compile fails (the original compiled PDF stays the final result).
      const preRepassLatex = tailoredLatex;

      // Re-tailor with the same length options (the model prompt already carries
      // the tighten/expand instruction; the direction is encoded in targetLength).
      // Structural encode/decode is inside the provider (INVARIANT §5.1 holds).
      let repassOutput;
      try {
        if (usedFallback) {
          repassOutput = await provider.tailorResume({
            resumeBody: latex,
            jobDescription: cleanedJd,
            sourceIsOnePage,
            targetLength: repassDirection,
          });
          tailoredLatex = repassOutput.rewritten["body"] ?? tailoredLatex;
          keywords = repassOutput.keywords;
        } else {
          if (resumeSpans === null) {
            throw new Error("Internal: missing spans on non-fallback path during re-pass.");
          }
          repassOutput = await provider.tailorResume({
            resumeSpans,
            jobDescription: cleanedJd,
            sourceIsOnePage,
            targetLength: repassDirection,
          });
          const sanitizedRepass: Record<string, string> = {};
          for (const span of resumeSpans) {
            const rt = repassOutput.rewritten[span.id];
            if (rt !== undefined) {
              sanitizedRepass[span.id] = sanitizeRewrite(span.text, rt);
            }
          }
          tailoredLatex = reassemble(latex, spans, sanitizedRepass);
          keywords = repassOutput.keywords;
        }
      } catch (repassErr) {
        // Re-pass tailor failure: log category only, fall through with the
        // original compileResult (the user still gets their PDF).
        const category =
          repassErr instanceof Error ? repassErr.constructor.name : "UnknownError";
        console.error(`[tailor] page-count re-pass tailor failed: ${category} — using original`);
        // No return here — fall through to Step 8 with the original result.
      }

      if (repassOutput !== undefined) {
        // Recompile with the re-tailored LaTeX.
        // This is ONE compile call — not another loop.
        try {
          const repassCompile = await runCompile(tailoredLatex);
          if (repassCompile.ok) {
            // Accept the re-pass result only if it compiled successfully.
            compileResult = repassCompile;
          } else {
            // Re-pass compile failed: log, restore latex to the snapshot that
            // compiled successfully. compileResult still holds the original ok result.
            console.error("[tailor] page-count re-pass compile failed — using original (log omitted for privacy)");
            tailoredLatex = preRepassLatex;
          }
        } catch (repassInfraErr) {
          // Infrastructure error during re-pass compile — log, restore snapshot.
          const category =
            repassInfraErr instanceof Error ? repassInfraErr.constructor.name : "UnknownError";
          console.error(`[tailor] page-count re-pass compile threw: ${category} — using original`);
          tailoredLatex = preRepassLatex;
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Step 7c: Overfull \hbox shortening re-pass (post-compile, one-shot,
  //          best-effort — mirrors the page-count re-pass pattern exactly)
  //
  // Overfull \hbox is NOT a compile failure — the PDF still builds. The
  // current repair loop (Step 7) only triggers on compile failures (422) and
  // therefore never catches overflowing lines. This block provides a separate,
  // bounded correction:
  //
  //   1. After a SUCCESSFUL compile, check whether the compile service detected
  //      material Overfull \hbox warnings (lines running past the right margin).
  //      The threshold is applied service-side; overfullCount > 0 here means at
  //      least one line exceeded the threshold (default: 5 pt).
  //
  //   2. If found, call provider.shortenOverfull() EXACTLY ONCE — a single
  //      model pass instructing the model to shorten its longest rewrites.
  //      Reuse the existing provider seam + encode/decode + parse path (via
  //      buildShorteningPrompt in prompt.ts). The raw compile log is NEVER
  //      forwarded — only the parsed numeric summary (count + max_pt).
  //
  //   3. Recompile once with the shortened LaTeX.
  //      If the re-pass compile succeeds → accept the new PDF.
  //      If the re-pass fails (parse error, compile error, infra error) →
  //      restore the previous good PDF and continue. Never surface an error
  //      to the user for this — it is best-effort only.
  //
  // Boundedness contract:
  //   - This block runs AT MOST ONCE per request — it is NOT a loop.
  //   - It is INDEPENDENT of the M6 repair loop (Step 7) and the page-count
  //     re-pass (Step 7b). The three pass types share NO iteration state and
  //     cannot multiply.
  //   - If the provider has no `shortenOverfull` method, the block is skipped.
  //   - If overfullCount is 0 or undefined (header absent / pre-redeploy),
  //     the block is skipped gracefully.
  //
  // Privacy: no resume/JD content in logs — only overfull counts and pt values.
  // -------------------------------------------------------------------------

  if (
    compileResult.ok &&
    typeof provider.shortenOverfull === "function" &&
    compileResult.overfullCount !== undefined &&
    compileResult.overfullCount > 0 &&
    compileResult.overfullMaxPt !== undefined
  ) {
    const overfullCount = compileResult.overfullCount;
    const overfullMaxPt = compileResult.overfullMaxPt;

    console.error(
      `[tailor] overfull re-pass: count=${overfullCount} maxPt=${overfullMaxPt.toFixed(2)} — running single shortening re-tailor`,
    );

    // Snapshot the pre-repass state so we can fall back if the re-pass
    // compile fails (the original compiled PDF stays the final result).
    const preOverfullLatex = tailoredLatex;
    // `compileResult` already holds the pre-repass ok result — we restore it
    // by not updating `compileResult` on failure.

    // Build the shortening input (no raw compile log forwarded — privacy).
    const shortenInput: ShortenInput = {
      overfullCount,
      overfullMaxPt,
      path: usedFallback ? "body" : "span",
      originalSpans: resumeSpans ?? undefined,
      jobDescription: cleanedJd,
    };

    let shortenOutput;
    try {
      shortenOutput = await provider.shortenOverfull(shortenInput);
    } catch (shortenErr) {
      // Shortening tailor failure: log category only, fall through with the
      // original compileResult (the user still gets their PDF).
      const category =
        shortenErr instanceof Error ? shortenErr.constructor.name : "UnknownError";
      console.error(`[tailor] overfull re-pass shorten failed: ${category} — using original`);
      // No return — fall through to Step 8 with the original result.
    }

    if (shortenOutput !== undefined) {
      // Rebuild the LaTeX from the shortening output.
      try {
        if (usedFallback) {
          tailoredLatex = shortenOutput.rewritten["body"] ?? tailoredLatex;
        } else {
          if (resumeSpans !== null) {
            const sanitizedShorten: Record<string, string> = {};
            for (const span of resumeSpans) {
              const rt = shortenOutput.rewritten[span.id];
              if (rt !== undefined) {
                sanitizedShorten[span.id] = sanitizeRewrite(span.text, rt);
              }
            }
            tailoredLatex = reassemble(latex, spans, sanitizedShorten);
          }
        }
        keywords = shortenOutput.keywords;
      } catch (reassembleErr) {
        // Reassembly failure: restore snapshot, do not update keywords.
        const category =
          reassembleErr instanceof Error ? reassembleErr.constructor.name : "UnknownError";
        console.error(`[tailor] overfull re-pass reassemble failed: ${category} — using original`);
        tailoredLatex = preOverfullLatex;
        shortenOutput = undefined; // mark as failed so we skip the recompile below
      }
    }

    if (shortenOutput !== undefined) {
      // Recompile with the shortened LaTeX. This is ONE compile call — not a loop.
      try {
        const overfullRepassCompile = await runCompile(tailoredLatex);
        if (overfullRepassCompile.ok) {
          // Accept the re-pass result only if it compiled successfully.
          compileResult = overfullRepassCompile;
        } else {
          // Re-pass compile failed: log, restore latex to the snapshot.
          // compileResult still holds the original ok result.
          console.error("[tailor] overfull re-pass compile failed — using original (log omitted for privacy)");
          tailoredLatex = preOverfullLatex;
        }
      } catch (overfullInfraErr) {
        // Infrastructure error during re-pass compile — log, restore snapshot.
        const category =
          overfullInfraErr instanceof Error ? overfullInfraErr.constructor.name : "UnknownError";
        console.error(`[tailor] overfull re-pass compile threw: ${category} — using original`);
        tailoredLatex = preOverfullLatex;
      }
    }
  }

  // -------------------------------------------------------------------------
  // Step 8: Persist PDF to Supabase Storage + insert tailorings row
  //
  // Persistence failure MUST NOT block returning the PDF to the user — the
  // compile already succeeded. Degrade gracefully: log category, return
  // tailoringId: null and the resolved name so the client still gets the PDF.
  //
  // Privacy: no resume/JD content is logged — only error codes/categories.
  // -------------------------------------------------------------------------

  // After the repair loop above, all !ok paths have returned. If we reach here
  // compileResult.ok is true. We guard explicitly to help TypeScript's narrowing
  // (it cannot always narrow through while-loop reassignments).
  if (!compileResult.ok) {
    // Unreachable: all !ok exits are covered above. Defensive guard for TS.
    console.error("[tailor] BUG: reached Step 8 with !compileResult.ok");
    return NextResponse.json(
      { ok: false, error: "An unexpected error occurred. Please try again." } satisfies TailorApiResponse,
      { status: 500 },
    );
  }

  // Encode the raw PDF bytes as base64. Buffer is available in the Node.js
  // runtime used by Next.js API routes.
  const pdfBase64 = Buffer.from(compileResult.pdfBytes).toString("base64");

  // -------------------------------------------------------------------------
  // Keyword analysis — deterministic server-side classification.
  //
  // Compute after the final compile succeeds so `tailoredLatex` holds the
  // exact source that produced the returned PDF (post-repair, post-repass).
  //
  // Privacy: stripLatex is called here in the route but the resulting plain
  // text is passed directly into analyzeKeywords and never logged.
  // -------------------------------------------------------------------------
  const keywordAnalysis: KeywordAnalysis = analyzeKeywords(
    keywords,
    stripLatex(latex),           // original base resume — plain-text view
    stripLatex(tailoredLatex),   // final tailored resume — plain-text view
  );

  // Resolve the display name (defaults to "Resume N" when requestedName is blank).
  // This runs under the authenticated supabaseClient so the count is user-scoped.
  const nameResult = await resolveDisplayName(supabaseClient, userId, requestedName);
  const resolvedName = nameResult.name; // always set (falls back to "Resume 1" on error)

  // Attempt to persist: upload PDF bytes to Storage, then insert the DB row.
  // Both steps are wrapped in a single try-catch so a partial failure still
  // returns the PDF. tailoringId remains null on any persistence error.
  let tailoringId: string | null = null;

  try {
    // 8a. Upload the PDF to Supabase Storage.
    // We need a preliminary tailoring ID to form the storage path. We generate
    // a random UUID client-side for the path, then use it as the DB row id too.
    const newId = crypto.randomUUID();
    const storagePath = `${userId}/${newId}.pdf`;

    const { error: uploadError } = await supabaseClient.storage
      .from("pdfs")
      .upload(storagePath, compileResult.pdfBytes, {
        contentType: "application/pdf",
        upsert: false,
      });

    if (uploadError) {
      // Log a short category only — no raw storage error message content.
      // `statusCode` is the HTTP status from the storage service (e.g. "404"
      // for a missing bucket, "403" for a policy rejection).
      const uploadCategory = uploadError.statusCode ?? uploadError.name ?? "upload_error";
      console.error("[tailor] Storage upload failed:", uploadCategory);
      // Fall through: tailoringId stays null, PDF still returned below.
    } else {
      // 8b. Insert the tailorings row only if the upload succeeded.
      // For the `keywords` column we store the union of integrated + alreadyPresent
      // (i.e. covered keywords) so history display shows what was relevant. The full
      // KeywordAnalysis with buckets is returned in the API response only.
      const coveredKeywords = [
        ...keywordAnalysis.alreadyPresent,
        ...keywordAnalysis.integrated,
      ];
      const snippet = toJdSnippet(cleanedJd);
      const insertResult = await insertTailoring(supabaseClient, {
        user_id: userId,
        name: resolvedName,
        jd_snippet: snippet,
        keywords: coveredKeywords,
        pdf_path: storagePath,
        latex: tailoredLatex,
        source_latex: latex,
      });

      if (insertResult.ok) {
        tailoringId = insertResult.id;
      } else {
        // Insert failed — clean up the orphaned storage object so storage is
        // not polluted with unreferenced files.
        void supabaseClient.storage.from("pdfs").remove([storagePath]);
        console.error("[tailor] Row insert failed after upload; orphan cleaned up");
      }
    }
  } catch (persistErr) {
    // Catch-all for unexpected errors in the persistence block.
    const category = persistErr instanceof Error ? persistErr.constructor.name : "UnknownError";
    console.error(`[tailor] Persistence block threw: ${category}`);
    // tailoringId stays null — degrade gracefully.
  }

  // Backward-compat flat keyword list: covered keywords (integrated + alreadyPresent).
  // The frontend currently consumes `keywords: string[]`; `keywordAnalysis` is the
  // new structured shape. Both are returned until the frontend migrates.
  const flatKeywords = [
    ...keywordAnalysis.alreadyPresent,
    ...keywordAnalysis.integrated,
  ];

  return NextResponse.json(
    {
      ok: true,
      tailoringId,
      name: resolvedName,
      pdfBase64,
      keywordAnalysis,
      tailoredLatex,
      keywords: flatKeywords,
    } satisfies TailorApiResponse,
    { status: 200 },
  );
}
