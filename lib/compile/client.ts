/**
 * lib/compile/client.ts — Compile service client.
 *
 * Calls the Tectonic compile service (compile-service/server.py) and returns
 * a typed CompileResult discriminated union.
 *
 * Contract (PLAN.md §3):
 *   POST /compile
 *   Authorization: Bearer <COMPILE_SERVICE_TOKEN>
 *   Body: { "tex": string }
 *   → 200 application/pdf   (raw bytes)  on success
 *   → 422 application/json  { "error", "log" }  on LaTeX failure
 *
 * Privacy invariants (CLAUDE.md):
 *   - tex content is NEVER logged here — only sizes and status codes.
 *   - The bearer token comes from server env; it is never referenced from any
 *     "use client" file.
 *
 * This module is server-side only.
 *
 * Testability: `compile` accepts an optional `CompileClientConfig` so tests
 * can inject fake URLs / tokens without touching process.env or triggering the
 * real env validation.  Production callers omit the config and the module
 * reads from the validated serverEnv.
 */

import type { CompileResult } from "@/lib/types";

// ---------------------------------------------------------------------------
// Config type — injectable for tests, read from env in production
// ---------------------------------------------------------------------------

export interface CompileClientConfig {
  serviceUrl: string;
  serviceToken: string;
}

/**
 * Resolve the compile service config.  If a config is injected (test path)
 * use it directly.  Otherwise read from the validated server env.
 *
 * The dynamic import of lib/env is deferred to call time so this module can
 * be imported in test files without triggering env validation at module load.
 */
async function resolveConfig(
  override?: CompileClientConfig
): Promise<CompileClientConfig> {
  if (override) return override;
  // Lazy import so tests that inject config never pull in lib/env.
  const { serverEnv } = await import("@/lib/env");
  return {
    serviceUrl: serverEnv.COMPILE_SERVICE_URL,
    serviceToken: serverEnv.COMPILE_SERVICE_TOKEN,
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * compile — send LaTeX source to the compile service and return a
 * CompileResult.
 *
 * On success: { ok: true, pdfBytes: Uint8Array } — the caller stores the PDF
 * bytes in Supabase Storage.
 *
 * On LaTeX failure: { ok: false, error: string, log: string } — the log is
 * the raw Tectonic output, used by the M6 repair loop to identify the error.
 *
 * On network / service error: throws — the caller (route handler / repair
 * loop) handles this as an infrastructure error distinct from a LaTeX error.
 *
 * @param tex     - Full LaTeX source to compile (not logged).
 * @param config  - Optional config override (for testing).
 */
export async function compile(
  tex: string,
  config?: CompileClientConfig
): Promise<CompileResult> {
  const { serviceUrl, serviceToken } = await resolveConfig(config);
  const endpoint = `${serviceUrl.replace(/\/$/, "")}/compile`;

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${serviceToken}`,
    },
    body: JSON.stringify({ tex }),
    // No cache: each compile is unique.
    cache: "no-store",
  });

  if (response.ok) {
    // 200 application/pdf — read raw bytes.
    const buffer = await response.arrayBuffer();
    const pdfBytes = new Uint8Array(buffer);

    // Sanity check: real PDFs start with %PDF.
    if (pdfBytes.length < 4 || !startsWithPdfMagic(pdfBytes)) {
      throw new Error(
        `Compile service returned 200 but response is not a valid PDF ` +
          `(${pdfBytes.length} bytes, missing %PDF header)`
      );
    }

    // M4: Parse the X-Page-Count header (optional — the header is only present
    // after the compile-service is redeployed with the M4 changes). When the
    // header is absent or unparseable, pageCount is left undefined and the
    // caller skips the page-count re-pass gracefully.
    const pageCount = parsePageCount(response.headers.get("X-Page-Count"));

    // Overfull re-pass: Parse the X-Overfull-Count and X-Overfull-Max-Pt
    // headers (optional — only present after the overfull-detection update is
    // deployed). When absent, both are undefined and the overfull shortening
    // re-pass is skipped gracefully (same pattern as pageCount).
    const overfullCount = parseNonNegativeInt(response.headers.get("X-Overfull-Count"));
    const overfullMaxPt = parsePositiveFloat(response.headers.get("X-Overfull-Max-Pt"));

    return { ok: true, pdfBytes, pageCount, overfullCount, overfullMaxPt };
  }

  if (response.status === 422) {
    // LaTeX compile failure — parse the error/log JSON.
    const body = (await response.json()) as { error?: string; log?: string };
    return {
      ok: false,
      error: body.error ?? "LaTeX compilation failed",
      log: body.log ?? "",
    };
  }

  // 401 / 413 / 4xx / 5xx — infrastructure errors, not LaTeX errors.
  // Throw so the caller can distinguish and not run a repair loop on a 401.
  throw new Error(
    `Compile service returned unexpected status ${response.status} from ${endpoint}`
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * startsWithPdfMagic — checks that bytes[0..3] === "%PDF".
 * Extracted to a named function so it is unit-testable without a fetch mock.
 */
export function startsWithPdfMagic(bytes: Uint8Array): boolean {
  return (
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 // F
  );
}

/**
 * parsePageCount — parse the X-Page-Count response header value.
 *
 * M4: The compile service sets this header to an integer page count on
 * successful compiles (after the M4 redeploy). The caller uses it for the
 * one-shot page-count re-pass.
 *
 * Returns undefined when:
 *   - The header is absent (before the M4 compile-service redeploy).
 *   - The value is not a finite positive integer.
 *
 * Exported for unit testing.
 */
export function parsePageCount(headerValue: string | null): number | undefined {
  if (headerValue === null) return undefined;
  const n = Number(headerValue);
  if (!Number.isFinite(n) || n < 1 || !Number.isInteger(n)) return undefined;
  return n;
}

/**
 * parseNonNegativeInt — parse a header value as a non-negative integer.
 *
 * Used for X-Overfull-Count (the number of material Overfull \hbox lines).
 * Returns undefined when the header is absent or the value is not a valid
 * non-negative finite integer (so callers can gate on `!== undefined`).
 *
 * Empty strings and whitespace-only strings are rejected (Number("") === 0
 * would be a false positive for "no header value").
 *
 * Exported for unit testing.
 */
export function parseNonNegativeInt(headerValue: string | null): number | undefined {
  if (headerValue === null) return undefined;
  // Reject empty / whitespace-only strings — Number("") is 0 which would be
  // a false positive.
  if (headerValue.trim() === "") return undefined;
  const n = Number(headerValue);
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) return undefined;
  return n;
}

/**
 * parsePositiveFloat — parse a header value as a finite positive number.
 *
 * Used for X-Overfull-Max-Pt (the largest overfull magnitude in pt).
 * Returns undefined when the header is absent or the value is not a valid
 * positive finite number.
 *
 * Empty strings and whitespace-only strings are rejected.
 *
 * Exported for unit testing.
 */
export function parsePositiveFloat(headerValue: string | null): number | undefined {
  if (headerValue === null) return undefined;
  // Reject empty / whitespace-only strings.
  if (headerValue.trim() === "") return undefined;
  const n = Number(headerValue);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return n;
}
