/**
 * components/TailorForm.tsx
 *
 * The interactive tailoring client component. Owns:
 *   - Resume LaTeX textarea + Job Description textarea
 *   - POST to /api/tailor on submit
 *   - State machine: idle → loading → result | error
 *   - Passing the result up to the page via onSuccess / onError callbacks
 *
 * No server-only imports, no env secrets. Calls the public /api/tailor route
 * via fetch (unauthenticated in dev; the API route enforces auth server-side).
 *
 * Stages communicated to parent:
 *   "tailoring"  — LLM rewrite in progress (typically 5–20 s)
 *   "compiling"  — LaTeX compile in progress (typically 5–30 s, cold start)
 *   (We can't distinguish these stages from the client — the API is a single
 *    POST that does both. We show a staged progress label anyway to set
 *    expectations correctly. M8 will refine this into a richer progress state.)
 */

"use client";

import { useState, useCallback, useRef } from "react";
import type { TailorApiRequest, TailorApiResponse } from "@/lib/types";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface TailorResult {
  pdfBase64: string;
  keywords: string[];
  tailoringId: string | null;
}

export interface TailorFormProps {
  onSuccess: (result: TailorResult) => void;
  onReset: () => void;
}

// ---------------------------------------------------------------------------
// Loading stages
// Note: these are client-side labels only; we simulate stage transitions with
// a timer. The actual work is opaque — one POST to /api/tailor.
// ---------------------------------------------------------------------------

type LoadingStage = "tailoring" | "compiling";

const STAGE_LABELS: Record<LoadingStage, string> = {
  tailoring: "Tailoring wording…",
  compiling: "Compiling PDF…",
};

// Switch to "compiling" label after this many ms (heuristic — the LLM call
// typically finishes in ~10 s; compile can take 5–30 s with a cold start).
const TAILORING_LABEL_MS = 10_000;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * downloadPdf — converts a base64 PDF string to a Blob and triggers a browser
 * download. Named with the current timestamp for a reasonable default filename.
 */
export function downloadPdf(pdfBase64: string, filename = "tailored-resume.pdf"): void {
  const byteChars = atob(pdfBase64);
  const byteNums = new Array(byteChars.length);
  for (let i = 0; i < byteChars.length; i++) {
    byteNums[i] = byteChars.charCodeAt(i);
  }
  const byteArray = new Uint8Array(byteNums);
  const blob = new Blob([byteArray], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);

  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  // Revoke the object URL after a tick so the download can initiate.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function TailorForm({ onSuccess, onReset }: TailorFormProps) {
  const [latex, setLatex] = useState("");
  const [jd, setJd] = useState("");
  const [loading, setLoading] = useState(false);
  const [stage, setStage] = useState<LoadingStage>("tailoring");
  const [error, setError] = useState<string | null>(null);
  const stageTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearStageTimer = useCallback(() => {
    if (stageTimerRef.current !== null) {
      clearTimeout(stageTimerRef.current);
      stageTimerRef.current = null;
    }
  }, []);

  const handleSubmit = useCallback(
    async (e: React.FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      if (loading) return;

      const trimmedLatex = latex.trim();
      const trimmedJd = jd.trim();

      if (!trimmedLatex) {
        setError("Please paste your LaTeX resume source.");
        return;
      }
      if (!trimmedJd) {
        setError("Please paste the job description.");
        return;
      }

      // Start loading
      setError(null);
      setLoading(true);
      setStage("tailoring");

      // After TAILORING_LABEL_MS, switch the label to "compiling"
      stageTimerRef.current = setTimeout(() => {
        setStage("compiling");
      }, TAILORING_LABEL_MS);

      try {
        const reqBody: TailorApiRequest = { latex: trimmedLatex, jd: trimmedJd };

        const res = await fetch("/api/tailor", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(reqBody),
        });

        clearStageTimer();

        // Parse the JSON envelope regardless of HTTP status — the route always
        // returns JSON (even for 401, 503, etc.).
        let parsed: TailorApiResponse;
        try {
          parsed = (await res.json()) as TailorApiResponse;
        } catch {
          // Non-JSON response (unexpected infrastructure error).
          throw new Error(
            res.status === 401
              ? "You must be signed in to tailor a resume."
              : `Unexpected response from the server (HTTP ${res.status}).`,
          );
        }

        if (!parsed.ok) {
          // Server returned a clean typed error — display it.
          // We never render `parsed.error` as HTML (textContent only).
          setError(parsed.error);
          return;
        }

        onSuccess({
          pdfBase64: parsed.pdfBase64,
          keywords: parsed.keywords,
          tailoringId: parsed.tailoringId,
        });
      } catch (err: unknown) {
        clearStageTimer();
        const message =
          err instanceof Error
            ? err.message
            : "Something went wrong. Please try again.";
        setError(message);
      } finally {
        setLoading(false);
      }
    },
    [latex, jd, loading, onSuccess, clearStageTimer],
  );

  const handleReset = useCallback(() => {
    setLatex("");
    setJd("");
    setError(null);
    setLoading(false);
    clearStageTimer();
    onReset();
  }, [onReset, clearStageTimer]);

  const isSubmitDisabled = loading || !latex.trim() || !jd.trim();

  return (
    <form
      onSubmit={handleSubmit}
      noValidate
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "1.5rem",
        height: "100%",
      }}
    >
      {/* Resume LaTeX section */}
      <section aria-labelledby="resume-section-heading">
        <label
          id="resume-section-heading"
          htmlFor="latex-input"
          style={{
            display: "block",
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-sm)",
            fontWeight: 600,
            color: "var(--color-ink-light)",
            textTransform: "uppercase",
            letterSpacing: "0.06em",
            marginBottom: "0.5rem",
          }}
        >
          Resume (LaTeX source)
        </label>
        <textarea
          id="latex-input"
          name="latex"
          value={latex}
          onChange={(e) => setLatex(e.target.value)}
          placeholder={"\\documentclass{article}\n\\begin{document}\n% paste your resume here\n\\end{document}"}
          disabled={loading}
          aria-required="true"
          aria-describedby="latex-hint"
          spellCheck={false}
          autoComplete="off"
          style={{
            width: "100%",
            minHeight: "10rem",
            resize: "vertical",
            padding: "0.625rem 0.75rem",
            fontFamily: "\"Courier New\", Courier, monospace",
            fontSize: "0.75rem",
            lineHeight: 1.5,
            color: "var(--color-ink)",
            backgroundColor: loading ? "var(--color-paper-dark)" : "var(--color-paper)",
            border: "1px solid var(--color-ink-faint)",
            borderRadius: "var(--radius-md)",
            outline: "none",
            transition: "border-color 0.15s",
            opacity: loading ? 0.6 : 1,
          }}
          onFocus={(e) => {
            e.target.style.borderColor = "var(--color-amber)";
          }}
          onBlur={(e) => {
            e.target.style.borderColor = "var(--color-ink-faint)";
          }}
        />
        <p
          id="latex-hint"
          style={{
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-xs)",
            color: "var(--color-ink-faint)",
            marginTop: "0.25rem",
          }}
        >
          Paste the full .tex source of your resume.
        </p>
      </section>

      {/* Job description section */}
      <section aria-labelledby="jd-section-heading">
        <label
          id="jd-section-heading"
          htmlFor="jd-input"
          style={{
            display: "block",
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-sm)",
            fontWeight: 600,
            color: "var(--color-ink-light)",
            textTransform: "uppercase",
            letterSpacing: "0.06em",
            marginBottom: "0.5rem",
          }}
        >
          Job Description
        </label>
        <textarea
          id="jd-input"
          name="jd"
          value={jd}
          onChange={(e) => setJd(e.target.value)}
          placeholder="Paste the job description here."
          disabled={loading}
          aria-required="true"
          aria-describedby="jd-hint"
          style={{
            width: "100%",
            minHeight: "8rem",
            resize: "vertical",
            padding: "0.625rem 0.75rem",
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-sm)",
            lineHeight: 1.6,
            color: "var(--color-ink)",
            backgroundColor: loading ? "var(--color-paper-dark)" : "var(--color-paper)",
            border: "1px solid var(--color-ink-faint)",
            borderRadius: "var(--radius-md)",
            outline: "none",
            transition: "border-color 0.15s",
            opacity: loading ? 0.6 : 1,
          }}
          onFocus={(e) => {
            e.target.style.borderColor = "var(--color-amber)";
          }}
          onBlur={(e) => {
            e.target.style.borderColor = "var(--color-ink-faint)";
          }}
        />
        <p
          id="jd-hint"
          style={{
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-xs)",
            color: "var(--color-ink-faint)",
            marginTop: "0.25rem",
          }}
        >
          Full text of the job posting.
        </p>
      </section>

      {/* Error state */}
      {error && (
        <div
          role="alert"
          aria-live="assertive"
          style={{
            backgroundColor: "var(--color-error-bg)",
            border: "1px solid var(--color-error-red)",
            borderRadius: "var(--radius-md)",
            padding: "0.75rem 1rem",
            color: "var(--color-error-red)",
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-sm)",
            lineHeight: 1.5,
          }}
        >
          {/* Rendered as text content only — no dangerouslySetInnerHTML */}
          {error}
        </div>
      )}

      {/* Action buttons */}
      <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem", marginTop: "auto" }}>
        {/* Loading stage indicator */}
        {loading && (
          <p
            aria-live="polite"
            aria-atomic="true"
            style={{
              fontFamily: "var(--font-body)",
              fontSize: "var(--text-body-sm)",
              color: "var(--color-ink-light)",
              textAlign: "center",
              margin: 0,
            }}
          >
            {STAGE_LABELS[stage]}
          </p>
        )}

        <button
          type="submit"
          disabled={isSubmitDisabled}
          aria-label={loading ? STAGE_LABELS[stage] : "Tailor resume"}
          aria-busy={loading}
          style={{
            width: "100%",
            padding: "0.625rem 1rem",
            backgroundColor: isSubmitDisabled
              ? "var(--color-ink-faint)"
              : "var(--color-amber)",
            color: "var(--color-paper)",
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-md)",
            fontWeight: 500,
            borderRadius: "var(--radius-md)",
            border: "none",
            cursor: isSubmitDisabled ? "not-allowed" : "pointer",
            transition: "background-color 0.15s",
            letterSpacing: "0.01em",
          }}
          onMouseEnter={(e) => {
            if (!isSubmitDisabled) {
              (e.target as HTMLButtonElement).style.backgroundColor = "var(--color-amber-light)";
            }
          }}
          onMouseLeave={(e) => {
            if (!isSubmitDisabled) {
              (e.target as HTMLButtonElement).style.backgroundColor = "var(--color-amber)";
            }
          }}
        >
          {loading ? STAGE_LABELS[stage] : "Tailor resume"}
        </button>

        {/* Reset / start over — only shown when not loading */}
        {!loading && (latex.trim() || jd.trim()) && (
          <button
            type="button"
            onClick={handleReset}
            style={{
              width: "100%",
              padding: "0.5rem 1rem",
              backgroundColor: "transparent",
              color: "var(--color-ink-light)",
              fontFamily: "var(--font-body)",
              fontSize: "var(--text-body-sm)",
              borderRadius: "var(--radius-md)",
              border: "1px solid var(--color-ink-faint)",
              cursor: "pointer",
              transition: "border-color 0.15s, color 0.15s",
            }}
            onMouseEnter={(e) => {
              (e.target as HTMLButtonElement).style.borderColor = "var(--color-ink-light)";
              (e.target as HTMLButtonElement).style.color = "var(--color-ink)";
            }}
            onMouseLeave={(e) => {
              (e.target as HTMLButtonElement).style.borderColor = "var(--color-ink-faint)";
              (e.target as HTMLButtonElement).style.color = "var(--color-ink-light)";
            }}
          >
            Clear
          </button>
        )}
      </div>
    </form>
  );
}
