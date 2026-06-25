/**
 * lib/types.ts — Shared contract types for ResuTailor.
 *
 * CODER defines and owns this file. FRONTEND imports from here and never edits it.
 * Types are added as milestones define the contracts; nothing is fabricated ahead
 * of its milestone. All shapes here come directly from PLAN.md §3.
 */

// ---------------------------------------------------------------------------
// Database row shapes (PLAN.md §3 — `tailorings` table)
// ---------------------------------------------------------------------------

/**
 * TailoringRow — the shape of a row in the `tailorings` Postgres table.
 * `id`, `user_id`, `created_at` are set by the DB.
 * `name` is a user-facing display name (default "Resume N" when blank).
 * `pdf_path` is a Supabase Storage object path.
 * `keywords` is stored as jsonb (string array).
 * `jd_snippet` is a short excerpt for display in history; never the full JD.
 * `latex` is the tailored LaTeX source (stored server-side, never URL-exposed).
 * `source_latex` is the original resume the user submitted.
 */
export interface TailoringRow {
  id: string;
  user_id: string;
  created_at: string; // ISO-8601 timestamp
  name: string; // display name; default "Resume N" (N = per-user count + 1)
  jd_snippet: string; // ≤200 chars, display only — no full JD content stored
  keywords: string[]; // extracted keywords from the JD / tailoring pass
  pdf_path: string; // supabase storage path, e.g. "{user_id}/{tailoring_id}.pdf"
  latex: string; // tailored LaTeX source
  source_latex: string; // original resume LaTeX source
}

/**
 * TailoringRowInsert — the subset of TailoringRow that callers provide when
 * creating a new row (DB generates `id`, `created_at`).
 */
export type TailoringRowInsert = Omit<TailoringRow, "id" | "created_at">;

// ---------------------------------------------------------------------------
// M7: Base resume library (D7 §8.1)
// ---------------------------------------------------------------------------

/**
 * BaseResumeRow — the shape of a row in the `base_resumes` Postgres table.
 * A user may have at most 5 base resumes. The limit is enforced in the API
 * layer (lib/db/tailorings.ts) AND at the DB level via a trigger.
 */
export interface BaseResumeRow {
  id: string;
  user_id: string;
  name: string;
  latex: string;
  created_at: string; // ISO-8601 timestamp
}

/**
 * BaseResumeRowInsert — the subset callers provide when creating a new row.
 */
export type BaseResumeRowInsert = Omit<BaseResumeRow, "id" | "created_at">;

// ---------------------------------------------------------------------------
// M3: Resume splitting (D1 span-substitution mechanism)
// ---------------------------------------------------------------------------

/**
 * ExtractedSpan — a single natural-language text span extracted from the resume.
 * `id`    — stable token id (e.g. "S1", "S2") assigned sequentially during extraction.
 * `text`  — the raw extracted text as it appears in the source (may contain inline
 *            LaTeX markup such as \textbf{...}; backslash-encoding is M4's job).
 * `start` — inclusive JS string offset (UTF-16 code unit) of the span's first
 *            character, as used by String.slice — NOT a UTF-8 byte offset.
 *            source.slice(start, end) === text exactly.
 * `end`   — exclusive JS string offset (UTF-16 code unit, one past the last
 *            character), as used by String.slice — NOT a UTF-8 byte offset.
 *
 * These two offsets are the contract between split.ts and reassemble.ts.
 * Both values are JS string (UTF-16 code-unit) indices — the same unit that
 * String.prototype.slice, String.prototype.indexOf, and for-loop index
 * arithmetic all operate on. Do NOT derive a Buffer byte length or a
 * TextEncoder byte offset from these numbers; they will be wrong for any
 * non-ASCII character (e.g. accented letters, em-dashes, curly quotes) whose
 * UTF-8 encoding is longer than one byte.
 */
export interface ExtractedSpan {
  id: string;    // "S1", "S2", …
  text: string;  // the original text at [start, end)
  start: number; // inclusive character offset in the source string
  end: number;   // exclusive character offset in the source string
}

/**
 * SplitResult — the output of lib/latex/split.ts `extractSpans`.
 * `spans`       — ordered array of all extracted natural-language spans.
 * `usedFallback`— true when the document could not be parsed into clean spans
 *                 and the tier-2 full-document fallback path should be used
 *                 (seam for M4/repair; split.ts currently always returns false).
 */
export interface SplitResult {
  spans: ExtractedSpan[];
  usedFallback: boolean;
}

// ---------------------------------------------------------------------------
// Tailor provider seam (PLAN.md §3 — "Tailor provider (the Gemini↔Ollama seam)")
// ---------------------------------------------------------------------------

/**
 * ResumeSpan — a single natural-language text span fed to the provider seam.
 * `id` is a stable token (e.g. "S1", "S2") used to splice rewrites back in.
 * `text` is the raw extracted text (backslash-encoded before the model call).
 *
 * ## M4 reconciliation note
 *
 * `byteOffset` and `byteLength` are historical misnomers — the actual values
 * held here are JS string (UTF-16 code-unit) offsets/lengths, not UTF-8 byte
 * counts. The canonical corrected type is ExtractedSpan (from M3). Callers
 * mapping ExtractedSpan → ResumeSpan should use:
 *   byteOffset = ExtractedSpan.start
 *   byteLength = ExtractedSpan.end - ExtractedSpan.start
 *
 * ResumeSpan is retained in TailorInput because renaming the fields would be a
 * breaking change to the provider seam. A future cleanup milestone may replace
 * TailorInput["resumeSpans"] with ExtractedSpan[] directly.
 */
export interface ResumeSpan {
  id: string;
  text: string;
  byteOffset: number; // JS string offset (UTF-16 code units) — see note above
  byteLength: number; // JS string length (UTF-16 code units) — see note above
}

/**
 * TailorInput — input to the provider's `tailorResume` function.
 * Exactly one of `resumeSpans` (D1 span-substitution path) or `resumeBody`
 * (tier-2 full-doc fallback) must be provided.
 *
 * M4 additions:
 * `sourceIsOnePage` and `targetLength` are threaded from the API request into
 * the prompt builder via the provider seam. Both are optional; existing callers
 * and tests that omit them get the same behaviour as before M4.
 */
export type TailorInput =
  | {
      resumeSpans: ResumeSpan[];
      resumeBody?: never;
      jobDescription: string;
      /** M4 — optional length-control parameters. */
      sourceIsOnePage?: boolean;
      /** M4 — optional length-control parameters. */
      targetLength?: "one-page" | "longer";
    }
  | {
      resumeSpans?: never;
      resumeBody: string;
      jobDescription: string;
      /** M4 — optional length-control parameters. */
      sourceIsOnePage?: boolean;
      /** M4 — optional length-control parameters. */
      targetLength?: "one-page" | "longer";
    };

/**
 * TailorOutput — what the provider returns after a successful tailoring pass.
 * `rewritten` maps span ids → rewritten text (span-substitution path) OR
 * contains the full rewritten body (tier-2 path, same key "body").
 * `keywords` are extracted JD-relevant terms to surface in the UI.
 */
export interface TailorOutput {
  rewritten: Record<string, string>; // span id → rewritten text, or "body" → full body
  keywords: string[];
}

/**
 * RepairInput — input to the provider's optional `repairLatex` method (M6).
 *
 * Called when the initial compile fails (422) and the route wants to ask the
 * model to produce a corrected version.
 *
 * Design choice: repair is an OPTIONAL method on TailorProvider rather than a
 * separate provider type. Rationale:
 *   - Keeps the seam minimal — most providers (real or mock) can implement it.
 *   - Avoids a parallel interface hierarchy for what is a sub-capability.
 *   - The route checks `typeof provider.repairLatex === 'function'` before
 *     calling it, so providers that omit it degrade gracefully (no repair loop).
 *
 * The structural encoding invariant (§5.1) applies here too: the provider
 * encodes before the repair call and decodes after, just like tailorResume.
 *
 * `path` drives which prompt schema (spans vs. body) to use for the repair.
 * The output schema is the same as the original tailorResume call so the
 * route can parse and reassemble identically.
 */
export interface RepairInput {
  /** The raw (un-encoded) compile error log from the compile service. */
  compileLog: string;
  /**
   * The LaTeX that failed to compile.
   * Span path: the already-reassembled LaTeX (after the first tailorResume).
   * Body path: the full rewritten body from tailorResume.
   */
  failedLatex: string;
  /** Which pipeline path produced the failing LaTeX. */
  path: "span" | "body";
  /** Span path only — the original spans that were rewritten. */
  originalSpans?: ResumeSpan[];
  /** Body path only — the job description (for context in the repair prompt). */
  jobDescription?: string;
}

/**
 * RepairOutput — what the provider returns after a repair attempt.
 * Same shape as TailorOutput so reassembly logic is shared.
 */
export type RepairOutput = TailorOutput;

/**
 * ShortenInput — input to the provider's optional `shortenOverfull` method.
 *
 * Called after a successful compile that produced material Overfull \hbox
 * warnings (lines running past the right margin). The model is asked to
 * shorten the over-long rewrites in a single bounded pass.
 *
 * Privacy: the raw compile log is NEVER forwarded here — the route parses
 * only the numeric magnitude summary (count + max_pt) from the log before
 * calling this method, ensuring no resume/compile content leaks.
 *
 * `path` drives which prompt schema (spans vs. body) to use — must match
 * the path that produced the over-wide output.
 */
export interface ShortenInput {
  /** Number of lines exceeding the overfull threshold. */
  overfullCount: number;
  /** Largest overfull magnitude in pt. */
  overfullMaxPt: number;
  /** Which pipeline path produced the over-wide LaTeX. */
  path: "span" | "body";
  /** Span path only — the original spans that were rewritten. */
  originalSpans?: ResumeSpan[];
  /** Body path only — the job description (for context). */
  jobDescription?: string;
}

/**
 * ShortenOutput — what the provider returns after a shortening pass.
 * Same shape as TailorOutput so reassembly logic is shared.
 */
export type ShortenOutput = TailorOutput;

/**
 * TailorProvider — the interface every LLM backend must satisfy.
 * Gemini is the default impl; Ollama (local) is the alternate.
 * Swap by replacing the concrete module imported in lib/tailor/provider.ts.
 *
 * `repairLatex` is optional (M6). When present, the route calls it after a
 * compile failure (≤2 attempts) before surfacing an error to the user.
 * Providers that omit it are valid but disable the repair loop.
 *
 * `shortenOverfull` is optional (overfull re-pass). When present, the route
 * calls it exactly once after a successful compile that detected material
 * Overfull \hbox lines. Providers that omit it disable the overfull re-pass
 * (the user still gets their PDF — the re-pass is best-effort only).
 */
export interface TailorProvider {
  tailorResume(input: TailorInput): Promise<TailorOutput>;
  repairLatex?(input: RepairInput): Promise<RepairOutput>;
  shortenOverfull?(input: ShortenInput): Promise<ShortenOutput>;
}

// ---------------------------------------------------------------------------
// Compile service contract (PLAN.md §3 — "Compile service")
// ---------------------------------------------------------------------------

/**
 * CompileRequest — the JSON body sent to POST /compile on the compile service.
 * `tex` is the full LaTeX source to compile. The service is stateless; all
 * inputs must be self-contained (no external file references).
 */
export interface CompileRequest {
  tex: string;
}

/**
 * CompileSuccess — returned as raw PDF bytes (application/pdf) by the service.
 * This shape is for documentation / client-side bookkeeping only; the actual
 * HTTP response body is a binary stream, not JSON.
 */
export interface CompileSuccess {
  status: 200;
  pdfBytes: Uint8Array;
}

/**
 * CompileFailure — returned as JSON (application/json, 422) when Tectonic
 * cannot produce a PDF (syntax errors, missing packages, etc.).
 */
export interface CompileFailure {
  error: string;
  log: string;
}

/**
 * CompileResult — discriminated union used by lib/compile/client.ts callers.
 *
 * M4: The success branch carries an optional `pageCount` (parsed from the
 * `X-Page-Count` response header added in the M4 compile-service update).
 * It is optional so callers continue to work before the compile-service redeploy
 * brings the header live — a missing header just leaves `pageCount` undefined
 * and the page-count re-pass in /api/tailor is skipped gracefully.
 *
 * Overfull re-pass: The success branch also carries optional `overfullCount`
 * (number of Overfull \hbox warnings exceeding the magnitude threshold) and
 * `overfullMaxPt` (the largest overfull magnitude in pt). Both are parsed from
 * `X-Overfull-Count` and `X-Overfull-Max-Pt` response headers added to the
 * compile service. When absent or zero, the overfull shortening re-pass is
 * skipped gracefully (same pattern as pageCount / page-count re-pass).
 */
export type CompileResult =
  | {
      ok: true;
      pdfBytes: Uint8Array;
      pageCount?: number;
      /** Number of Overfull \hbox warnings exceeding the threshold in the compile log. */
      overfullCount?: number;
      /** Largest overfull magnitude (pt) seen in the compile log. */
      overfullMaxPt?: number;
    }
  | { ok: false; error: string; log: string };

// ---------------------------------------------------------------------------
// JD boundary (PLAN.md §3 — "JD boundary (the v2 URL seam)")
// ---------------------------------------------------------------------------

/**
 * GetJobDescriptionInput — v1 accepts a raw text paste; v2 will add a URL.
 * The boundary function signature is:
 *   getJobDescription(input: GetJobDescriptionInput): Promise<string>
 */
export type GetJobDescriptionInput =
  | { type: "text"; content: string }
  | { type: "url"; url: string }; // v2 — not implemented in v1

// ---------------------------------------------------------------------------
// API route request/response shapes (consumed by the frontend via fetch)
// ---------------------------------------------------------------------------

/**
 * TailorApiRequest — the JSON body POSTed to /api/tailor.
 *
 * `latex`           — the full LaTeX source of the user's resume.
 * `jd`              — the raw job description text (v1: text-only; v2 will add URL).
 * `name`            — optional display name for this tailoring. When blank or absent
 *                    the route defaults to "Resume N" where N = per-user count + 1.
 * `sourceIsOnePage` — (M4) true if the user's current resume fits on one page.
 *                    Threads into the prompt to guide wording density.
 * `targetLength`    — (M4) desired output length. "one-page" instructs the model to
 *                    tighten prose; "longer" instructs it to expand. When absent the
 *                    model makes no specific length adjustment. Also gates the M4
 *                    post-compile page-count re-pass (skipped when absent).
 *
 * All fields are validated server-side with zod before use. Neither latex nor
 * jd is ever written to logs, URLs, query strings, or analytics (privacy).
 *
 * `sourceIsOnePage` and `targetLength` are OPTIONAL so existing callers/tests
 * that omit them continue to work without modification.
 */
export interface TailorApiRequest {
  latex: string;
  jd: string;
  name?: string;
  sourceIsOnePage?: boolean;
  targetLength?: "one-page" | "longer";
}

/**
 * KeywordAnalysis — deterministic classification of the JD's relevant keywords
 * after a tailoring run, computed by comparing the original resume text against
 * the final tailored text. `score` is a 0–100 coverage percentage.
 *
 * Classification is done server-side by lib/tailor/keywordAnalysis.ts using
 * plain-text views of both resumes (LaTeX stripped). It is NOT self-reported by
 * the model — the model's keyword output is only the candidate list.
 */
export interface KeywordAnalysis {
  /** JD keywords newly introduced by tailoring (present in tailored, absent in base). */
  integrated: string[];
  /** JD keywords already in the base resume before tailoring (not "new" wins). */
  alreadyPresent: string[];
  /** Relevant JD keywords still absent from the tailored resume (gaps). */
  missing: string[];
  /** Coverage score 0–100 = round(100 * (integrated + alreadyPresent) / total). 0 when total is 0. */
  score: number;
}

/**
 * TailorApiResponse — shape of the JSON envelope from POST /api/tailor.
 *
 * ## Shape rationale (M5 decision)
 *
 * On success the response is a JSON envelope containing:
 *   - `pdfBase64`: the compiled PDF as a base64-encoded string.
 *   - `keywordAnalysis`: deterministic classification of JD keywords vs. base
 *     and tailored resume text. Replaces the flat `keywords` array so the UI
 *     can show what was newly integrated vs already present vs still missing.
 *   - `tailoredLatex`: the final, fully-decoded, compile-ready .tex source —
 *     the exact source that produced the returned PDF. Returned so the user
 *     can download the .tex directly. Never logged.
 *   - `tailoringId`: null in M5 (no persistence yet); M7 will fill this in.
 *
 * Why base64 JSON envelope (not raw binary body + headers):
 *   1. react-pdf / pdf.js accepts base64 data URIs directly — no extra
 *      ArrayBuffer handling on the client for the happy path.
 *   2. A single fetch() call returns the PDF AND keywords together, so the
 *      frontend never needs to correlate two parallel responses.
 *   3. Simpler to test: JSON.parse is predictable; multipart is not.
 *   4. No custom fetch logic needed for error vs. success — both branches
 *      are JSON with the same discriminant `ok` field.
 *
 * Trade-off: ~33 % size overhead vs. raw binary. For PDF resume sizes
 * (typically < 200 KB), this is < 70 KB of overhead — acceptable for v1.
 * A streaming binary response with keywords in a response header is a v2
 * optimisation if profiling shows it is necessary.
 *
 * M7 note: when persistence is added, `tailoringId` will be a non-null UUID
 * and `pdfBase64` may be replaced by a short-lived signed Supabase Storage
 * URL (`pdfUrl`). The frontend should guard on `tailoringId !== null` before
 * treating the PDF as persisted.
 *
 * The frontend renders via react-pdf (never a redirect — D3).
 */
export type TailorApiResponse =
  | {
      ok: true;
      tailoringId: string | null; // null if persistence failed (graceful degrade); non-null UUID when persisted
      name: string;               // resolved display name ("Resume N" or the user-supplied name)
      pdfBase64: string;          // base64-encoded PDF bytes (starts with "JVBE...")
      keywordAnalysis: KeywordAnalysis; // deterministic keyword classification (server-computed)
      tailoredLatex: string;           // final decoded .tex that produced the PDF; never logged
      /**
       * Flat list of covered keywords (union of keywordAnalysis.integrated and
       * keywordAnalysis.alreadyPresent). Retained for backward compatibility while
       * the frontend migrates to `keywordAnalysis`. Use `keywordAnalysis` for new
       * UI features that need bucket-level detail.
       */
      keywords: string[];
    }
  | {
      ok: false;
      error: string; // human-readable, never a raw compiler trace or log
    };

/**
 * HistoryApiResponse — shape of the JSON envelope from GET /api/history.
 *
 * Returns per-tailoring metadata needed for the history UI.
 * Never includes `latex` or `source_latex` — those are large and privacy-sensitive.
 * `pdf_path` is a Supabase Storage path (not a direct URL) — the client requests
 * a signed URL server-side, never embeds the path in a query string.
 */
export type HistoryApiResponse =
  | {
      ok: true;
      tailorings: Pick<
        TailoringRow,
        "id" | "name" | "created_at" | "jd_snippet" | "keywords" | "pdf_path"
      >[];
    }
  | {
      ok: false;
      error: string;
    };

// ---------------------------------------------------------------------------
// Base-resume API (M7 §8.1 — write path + limit enforcement)
// ---------------------------------------------------------------------------

/**
 * BaseResumeApiRequest — body for POST /api/base-resumes.
 *
 * `name`  — display name for this base resume (required, max 120 chars).
 * `latex` — the full LaTeX source to store (required, max 200 000 chars).
 *
 * Both fields are validated server-side with zod. `latex` is never logged,
 * URL-embedded, or echoed in error messages.
 */
export interface BaseResumeApiRequest {
  name: string;
  latex: string;
}

/**
 * BaseResumeApiResponse — shape of the JSON envelope from POST /api/base-resumes.
 *
 * On success: the new row's `id` and `name`.
 * On limit_exceeded: `ok: false` with a human-readable message and
 *   `limitExceeded: true` so the client can show a specific UI state.
 * On other error: `ok: false` with a generic message.
 */
export type BaseResumeApiResponse =
  | {
      ok: true;
      id: string;
      name: string;
    }
  | {
      ok: false;
      error: string;
      limitExceeded?: true; // present and true when the ≤5 limit was the cause
    };

/**
 * BaseResumeListResponse — shape of the JSON envelope from GET /api/base-resumes.
 *
 * Returns the full BaseResumeRow (including `latex`) for each saved resume.
 * The ≤5 cap means the total payload is small (at most 5 × ≤200 KB).
 * Including `latex` avoids a second round-trip when the dashboard wants to
 * prefill the tailor form with "tailor from this base".
 *
 * Never exposed via URL or query string — returned only in a JSON response body.
 */
export type BaseResumeListResponse =
  | {
      ok: true;
      baseResumes: BaseResumeRow[];
    }
  | {
      ok: false;
      error: string;
    };

/**
 * BaseResumeDeleteResponse — shape of the JSON envelope from
 * DELETE /api/base-resumes/[id].
 *
 * On success (`ok: true`): the deleted row's `id` is echoed back.
 * On not-found/cross-user: `ok: false` with a 404-appropriate message.
 * On other error: `ok: false` with a generic message.
 */
export type BaseResumeDeleteResponse =
  | {
      ok: true;
      id: string;
    }
  | {
      ok: false;
      error: string;
    };

/**
 * TailoringPdfResponse — shape of the JSON envelope from
 * GET /api/tailorings/[id]/pdf.
 *
 * Returns a short-lived (60 s) signed Supabase Storage URL for the PDF.
 *
 * Design choice — signed URL rather than streaming bytes:
 *   1. The compile pipeline already stores the PDF in Supabase Storage, so
 *      re-streaming bytes through the API server would add latency and waste
 *      Vercel compute for large blobs.
 *   2. A signed URL lets the browser download directly from the Storage CDN,
 *      keeping the API response tiny (just a URL string).
 *   3. The UUID-only path (`/api/tailorings/{id}/pdf`) is opaque — no resume
 *      content in the URL. The signed URL itself contains an opaque token, not
 *      resume text.
 *   4. Short TTL (60 s) limits exposure if the URL is accidentally logged
 *      elsewhere; the client must re-request for repeat opens.
 *
 * The tailoring UUID in the API path is not resume content (it is an opaque
 * identifier), so it satisfies the "no resume/JD content in URLs" invariant.
 */
export type TailoringPdfResponse =
  | {
      ok: true;
      url: string; // short-lived signed Supabase Storage URL (~60 s TTL)
    }
  | {
      ok: false;
      error: string;
    };
