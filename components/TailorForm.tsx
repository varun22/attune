/**
 * components/TailorForm.tsx
 *
 * The interactive tailoring client component. Owns:
 *   - Resume LaTeX textarea + Job Description textarea
 *   - Optional name field, sourceIsOnePage toggle, targetLength selection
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
 *   (We simulate stage transitions with a timer; the API is a single POST.)
 *
 * §8.3 additions:
 *   - Name field (pre-submit): posted to /api/tailor as `name`; the server
 *     defaults to "Resume N" when blank. This is the correct placement because
 *     the name is part of the row insert that /api/tailor performs — there is no
 *     separate rename endpoint. The name input lives in the form so the user can
 *     title it before committing the run.
 *   - sourceIsOnePage: boolean toggle, optional
 *   - targetLength: "one-page" | "longer", optional
 */

"use client";

import { useState, useCallback, useRef, useEffect } from "react";
import type { TailorApiRequest, TailorApiResponse, KeywordAnalysis } from "@/lib/types";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface TailorResult {
  pdfBase64: string;
  keywordAnalysis: KeywordAnalysis;
  tailoredLatex: string;
  tailoringId: string | null;
  name: string;
}

export interface TailorFormProps {
  onSuccess: (result: TailorResult) => void;
  onReset: () => void;
  /** When true, the form-level "Clear" button is hidden — the shell's
   * "New Tailoring" button is the post-result reset action (§8.3). */
  hasResult?: boolean;
  /** Pre-populate the LaTeX field (e.g. "tailor from this base" flow). */
  initialLatex?: string;
  /** Pre-populate the name field. */
  initialName?: string;
  /** When non-null, show a "Pre-filled from <name>" hint near the LaTeX
   * field so the user sees the resume is already loaded. */
  prefillName?: string | null;
  /** Notifies the parent when a run starts/ends and which stage it's in, so
   * the center PDF panel can render an in-progress skeleton (§8.7). */
  onLoadingChange?: (loading: boolean, stage: LoadingStage) => void;
}

// ---------------------------------------------------------------------------
// Loading stages
// ---------------------------------------------------------------------------

export type LoadingStage = "tailoring" | "compiling";

const STAGE_LABELS: Record<LoadingStage, string> = {
  tailoring: "Attuning your wording…",
  compiling: "Building your PDF…",
};

const STAGE_SUBLABELS: Record<LoadingStage, string> = {
  tailoring: "Reading the job posting and reshaping your resume wording to fit it.",
  compiling: "Compiling your PDF — usually 20–30 s, a touch longer on the first run.",
};

// Switch to "compiling" label after this many ms (heuristic).
const TAILORING_LABEL_MS = 10_000;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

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

  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadText(text: string, filename = "tailored-resume.tex"): void {
  const blob = new Blob([text], { type: "text/x-tex" });
  const url = URL.createObjectURL(blob);

  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

function FieldLabel({
  htmlFor,
  children,
}: {
  htmlFor: string;
  children: React.ReactNode;
}) {
  return (
    <label
      htmlFor={htmlFor}
      style={{
        display: "block",
        fontFamily: "var(--font-body)",
        fontSize: "var(--text-body-xs)",
        fontWeight: 600,
        color: "var(--color-ink-light)",
        textTransform: "uppercase",
        letterSpacing: "0.07em",
        marginBottom: "0.375rem",
      }}
    >
      {children}
    </label>
  );
}

function FieldHint({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <p
      id={id}
      style={{
        fontFamily: "var(--font-body)",
        fontSize: "var(--text-body-xs)",
        color: "var(--color-ink-light)", // inkLight passes AA contrast; inkFaint does not
        marginTop: "0.25rem",
        lineHeight: 1.4,
      }}
    >
      {children}
    </p>
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function TailorForm({
  onSuccess,
  onReset,
  hasResult = false,
  initialLatex = "",
  initialName = "",
  prefillName = null,
  onLoadingChange,
}: TailorFormProps) {
  const [latex, setLatex] = useState(initialLatex);
  const [jd, setJd] = useState("");
  const [name, setName] = useState(initialName);
  const [sourceIsOnePage, setSourceIsOnePage] = useState<boolean | undefined>(undefined);
  const [targetLength, setTargetLength] = useState<"one-page" | "longer" | undefined>(undefined);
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

  // Surface run state to the parent (shell) so the center PDF panel can show
  // an in-progress skeleton in sync with the left-panel stage indicator (§8.7).
  useEffect(() => {
    onLoadingChange?.(loading, stage);
  }, [loading, stage, onLoadingChange]);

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

      setError(null);
      setLoading(true);
      setStage("tailoring");

      stageTimerRef.current = setTimeout(() => {
        setStage("compiling");
      }, TAILORING_LABEL_MS);

      try {
        const reqBody: TailorApiRequest = {
          latex: trimmedLatex,
          jd: trimmedJd,
        };

        // Only add optional fields when the user provided a value
        const trimmedName = name.trim();
        if (trimmedName) reqBody.name = trimmedName;
        if (sourceIsOnePage !== undefined) reqBody.sourceIsOnePage = sourceIsOnePage;
        if (targetLength !== undefined) reqBody.targetLength = targetLength;

        const res = await fetch("/api/tailor", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(reqBody),
        });

        clearStageTimer();

        let parsed: TailorApiResponse;
        try {
          parsed = (await res.json()) as TailorApiResponse;
        } catch {
          throw new Error(
            res.status === 401
              ? "You must be signed in to tailor a resume."
              : `Unexpected response from the server (HTTP ${res.status}).`,
          );
        }

        if (!parsed.ok) {
          setError(parsed.error);
          return;
        }

        onSuccess({
          pdfBase64: parsed.pdfBase64,
          keywordAnalysis: parsed.keywordAnalysis,
          tailoredLatex: parsed.tailoredLatex,
          tailoringId: parsed.tailoringId,
          name: parsed.name,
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
    [latex, jd, name, sourceIsOnePage, targetLength, loading, onSuccess, clearStageTimer],
  );

  const handleReset = useCallback(() => {
    setLatex("");
    setJd("");
    setName("");
    setSourceIsOnePage(undefined);
    setTargetLength(undefined);
    setError(null);
    setLoading(false);
    clearStageTimer();
    onReset();
  }, [onReset, clearStageTimer]);

  const isSubmitDisabled = loading || !latex.trim() || !jd.trim();

  // ---------------------------------------------------------------------------
  // Loading overlay
  // ---------------------------------------------------------------------------
  if (loading) {
    return (
      <div
        role="status"
        aria-live="polite"
        aria-label={STAGE_LABELS[stage]}
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "flex-start",
          justifyContent: "center",
          height: "100%",
          gap: "1.5rem",
          padding: "0.5rem 0",
        }}
      >
        {/* Staged progress */}
        <div style={{ width: "100%" }}>
          {/* Step indicators */}
          <div style={{ display: "flex", flexDirection: "column", gap: "1.25rem" }}>
            <StepIndicator
              step={1}
              label="Attuning wording"
              active={stage === "tailoring"}
              done={stage === "compiling"}
            />
            <StepIndicator
              step={2}
              label="Building PDF"
              active={stage === "compiling"}
              done={false}
            />
          </div>

          {/* Current stage sublabel */}
          <p
            style={{
              fontFamily: "var(--font-body)",
              fontSize: "var(--text-body-xs)",
              color: "var(--color-ink-faint)",
              marginTop: "1.5rem",
              lineHeight: 1.5,
            }}
          >
            {STAGE_SUBLABELS[stage]}
          </p>
        </div>

        {/* Animated bar */}
        <div
          aria-hidden="true"
          style={{
            width: "100%",
            height: "2px",
            backgroundColor: "var(--color-paper-dark)",
            borderRadius: "1px",
            overflow: "hidden",
            position: "relative",
          }}
        >
          <div
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              height: "100%",
              width: "40%",
              backgroundColor: "var(--color-amber)",
              borderRadius: "1px",
              animation: "progress-sweep 2s ease-in-out infinite",
            }}
          />
        </div>
      </div>
    );
  }

  return (
    <form
      onSubmit={handleSubmit}
      noValidate
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "1.25rem",
        height: "100%",
      }}
    >
      {/* Name */}
      <div>
        <FieldLabel htmlFor="name-input">Name this tailoring</FieldLabel>
        <input
          id="name-input"
          type="text"
          name="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Google SWE – June 2026"
          maxLength={120}
          autoComplete="off"
          style={{
            width: "100%",
            padding: "0.5rem 0.625rem",
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-sm)",
            color: "var(--color-ink)",
            backgroundColor: "var(--color-paper)",
            border: "1px solid var(--color-ink-faint)",
            borderRadius: "var(--radius-md)",
            outline: "none",
            transition: "border-color 0.12s",
          }}
          onFocus={(e) => { e.target.style.borderColor = "var(--color-amber)"; }}
          onBlur={(e) => { e.target.style.borderColor = "var(--color-ink-faint)"; }}
        />
        <FieldHint id="name-hint">Optional — defaults to &ldquo;Resume N&rdquo; if left blank.</FieldHint>
      </div>

      {/* Resume LaTeX */}
      <section aria-labelledby="resume-section-heading" style={{ display: "flex", flexDirection: "column" }}>
        <FieldLabel htmlFor="latex-input">Resume LaTeX source</FieldLabel>
        <textarea
          id="latex-input"
          name="latex"
          value={latex}
          onChange={(e) => setLatex(e.target.value)}
          placeholder={"\\documentclass{article}\n\\begin{document}\n% paste your full .tex source here\n\\end{document}"}
          aria-required="true"
          aria-describedby={prefillName ? "latex-prefill-hint" : "latex-hint"}
          spellCheck={false}
          autoComplete="off"
          style={{
            width: "100%",
            minHeight: "9rem",
            resize: "vertical",
            padding: "0.5rem 0.625rem",
            fontFamily: '"Courier New", Courier, monospace',
            fontSize: "0.7rem",
            lineHeight: 1.55,
            color: "var(--color-ink)",
            backgroundColor: "var(--color-paper)",
            border: "1px solid var(--color-ink-faint)",
            borderRadius: "var(--radius-md)",
            outline: "none",
            transition: "border-color 0.12s",
          }}
          onFocus={(e) => { e.target.style.borderColor = "var(--color-amber)"; }}
          onBlur={(e) => { e.target.style.borderColor = "var(--color-ink-faint)"; }}
        />
        {prefillName ? (
          <p
            id="latex-prefill-hint"
            style={{
              fontFamily: "var(--font-body)",
              fontSize: "var(--text-body-xs)",
              color: "var(--color-ink-light)",
              marginTop: "0.25rem",
              lineHeight: 1.4,
            }}
          >
            Pre-filled from &ldquo;{prefillName}&rdquo; — paste a job description and tailor.
          </p>
        ) : (
          <FieldHint id="latex-hint">Paste the full .tex source of your resume.</FieldHint>
        )}
      </section>

      {/* Job description */}
      <section aria-labelledby="jd-section-heading" style={{ display: "flex", flexDirection: "column" }}>
        <FieldLabel htmlFor="jd-input">Job description</FieldLabel>
        <textarea
          id="jd-input"
          name="jd"
          value={jd}
          onChange={(e) => setJd(e.target.value)}
          placeholder="Paste the full job posting here."
          aria-required="true"
          aria-describedby="jd-hint"
          style={{
            width: "100%",
            minHeight: "7rem",
            resize: "vertical",
            padding: "0.5rem 0.625rem",
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-sm)",
            lineHeight: 1.6,
            color: "var(--color-ink)",
            backgroundColor: "var(--color-paper)",
            border: "1px solid var(--color-ink-faint)",
            borderRadius: "var(--radius-md)",
            outline: "none",
            transition: "border-color 0.12s",
          }}
          onFocus={(e) => { e.target.style.borderColor = "var(--color-amber)"; }}
          onBlur={(e) => { e.target.style.borderColor = "var(--color-ink-faint)"; }}
        />
        <FieldHint id="jd-hint">Full text of the job posting — no URL support yet.</FieldHint>
      </section>

      {/* Length options */}
      <section aria-labelledby="length-heading" style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
        <p
          id="length-heading"
          style={{
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-xs)",
            fontWeight: 600,
            color: "var(--color-ink-light)",
            textTransform: "uppercase",
            letterSpacing: "0.07em",
            margin: 0,
          }}
        >
          Length
        </p>

        {/* sourceIsOnePage */}
        <fieldset
          style={{ border: "none", padding: 0, margin: 0 }}
          aria-describedby="source-page-hint"
        >
          <legend
            style={{
              fontFamily: "var(--font-body)",
              fontSize: "var(--text-body-xs)",
              color: "var(--color-ink-light)",
              marginBottom: "0.375rem",
              display: "block",
              width: "100%",
            }}
          >
            Is your current resume one page?
          </legend>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "0.625rem", marginTop: "0.375rem" }}>
            <RadioOption
              name="sourceIsOnePage"
              id="source-one-page-yes"
              value="yes"
              label="Yes"
              checked={sourceIsOnePage === true}
              onChange={() => setSourceIsOnePage(true)}
            />
            <RadioOption
              name="sourceIsOnePage"
              id="source-one-page-no"
              value="no"
              label="No"
              checked={sourceIsOnePage === false}
              onChange={() => setSourceIsOnePage(false)}
            />
            <RadioOption
              name="sourceIsOnePage"
              id="source-one-page-skip"
              value="skip"
              label="Not sure"
              checked={sourceIsOnePage === undefined}
              onChange={() => setSourceIsOnePage(undefined)}
            />
          </div>
          <FieldHint id="source-page-hint">Helps the model calibrate wording density.</FieldHint>
        </fieldset>

        {/* targetLength */}
        <fieldset
          style={{ border: "none", padding: 0, margin: 0 }}
          aria-describedby="target-length-hint"
        >
          <legend
            style={{
              fontFamily: "var(--font-body)",
              fontSize: "var(--text-body-xs)",
              color: "var(--color-ink-light)",
              marginBottom: "0.375rem",
              display: "block",
              width: "100%",
            }}
          >
            Should the output be one page or longer?
          </legend>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "0.625rem", marginTop: "0.375rem" }}>
            <RadioOption
              name="targetLength"
              id="target-one-page"
              value="one-page"
              label="One page"
              checked={targetLength === "one-page"}
              onChange={() => setTargetLength("one-page")}
            />
            <RadioOption
              name="targetLength"
              id="target-longer"
              value="longer"
              label="Longer"
              checked={targetLength === "longer"}
              onChange={() => setTargetLength("longer")}
            />
            <RadioOption
              name="targetLength"
              id="target-length-skip"
              value="skip"
              label="No preference"
              checked={targetLength === undefined}
              onChange={() => setTargetLength(undefined)}
            />
          </div>
          <FieldHint id="target-length-hint">
            Influences how tightly the model writes each bullet.
          </FieldHint>
        </fieldset>
      </section>

      {/* Error */}
      {error && (
        <div
          role="alert"
          aria-live="assertive"
          style={{
            backgroundColor: "var(--color-error-bg)",
            border: "1px solid var(--color-error-red)",
            borderLeft: "3px solid var(--color-error-red)",
            borderRadius: "var(--radius-md)",
            padding: "0.625rem 0.875rem",
            color: "var(--color-error-red)",
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-sm)",
            lineHeight: 1.5,
          }}
        >
          {error}
        </div>
      )}

      {/* Actions */}
      <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem", marginTop: "auto" }}>
        <button
          type="submit"
          disabled={isSubmitDisabled}
          aria-label="Tailor resume"
          style={{
            width: "100%",
            padding: "0.625rem 1rem",
            // Disabled: ink-faint bg + paper text (disabled states exempt from contrast AA).
            // Enabled: amber bg + ink text — contrast 5.5:1, passes AA.
            backgroundColor: isSubmitDisabled ? "var(--color-ink-faint)" : "var(--color-amber)",
            color: isSubmitDisabled ? "var(--color-paper)" : "var(--color-ink)",
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-md)",
            fontWeight: 500,
            borderRadius: "var(--radius-md)",
            border: "none",
            cursor: isSubmitDisabled ? "not-allowed" : "pointer",
            transition: "background-color 0.12s",
            letterSpacing: "0.01em",
          }}
          onMouseEnter={(e) => {
            if (!isSubmitDisabled)
              // amber-light + ink text — contrast 7.75:1, passes AA.
              (e.currentTarget as HTMLButtonElement).style.backgroundColor = "var(--color-amber-light)";
          }}
          onMouseLeave={(e) => {
            if (!isSubmitDisabled)
              (e.currentTarget as HTMLButtonElement).style.backgroundColor = "var(--color-amber)";
          }}
        >
          Tailor resume
        </button>

        {/* "Clear" — shown during pre-result editing only; hidden post-result
            because the shell's "New Tailoring" button takes over that role. */}
        {!hasResult && (latex.trim() || jd.trim() || name.trim()) && (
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
              transition: "border-color 0.12s, color 0.12s",
            }}
            onMouseEnter={(e) => {
              (e.currentTarget as HTMLButtonElement).style.borderColor = "var(--color-ink-light)";
              (e.currentTarget as HTMLButtonElement).style.color = "var(--color-ink)";
            }}
            onMouseLeave={(e) => {
              (e.currentTarget as HTMLButtonElement).style.borderColor = "var(--color-ink-faint)";
              (e.currentTarget as HTMLButtonElement).style.color = "var(--color-ink-light)";
            }}
          >
            Clear
          </button>
        )}
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// StepIndicator — used inside the loading state
// ---------------------------------------------------------------------------

function StepIndicator({
  step,
  label,
  active,
  done,
}: {
  step: number;
  label: string;
  active: boolean;
  done: boolean;
}) {
  const dotColor = done
    ? "var(--color-amber)"
    : active
      ? "var(--color-amber)"
      : "var(--color-ink-faint)";

  const textColor = active || done ? "var(--color-ink)" : "var(--color-ink-faint)";

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: "0.625rem",
      }}
    >
      {/* Step dot */}
      <div
        aria-hidden="true"
        style={{
          width: "1.25rem",
          height: "1.25rem",
          borderRadius: "50%",
          border: `1.5px solid ${dotColor}`,
          backgroundColor: done ? "var(--color-amber)" : "transparent",
          flexShrink: 0,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          transition: "background-color 0.3s, border-color 0.3s",
        }}
      >
        {done && (
          <svg width="8" height="8" viewBox="0 0 8 8" fill="none" aria-hidden="true">
            <path
              d="M1.5 4L3.5 6L6.5 2"
              stroke="var(--color-paper)"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        )}
        {active && !done && (
          <div
            style={{
              width: "0.4rem",
              height: "0.4rem",
              borderRadius: "50%",
              backgroundColor: "var(--color-amber)",
              animation: "pulse-dot 1.2s ease-in-out infinite",
            }}
          />
        )}
      </div>

      {/* Label */}
      <span
        style={{
          fontFamily: "var(--font-body)",
          fontSize: "var(--text-body-sm)",
          fontWeight: active ? 500 : 400,
          color: textColor,
          transition: "color 0.3s",
        }}
      >
        {step}. {label}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// RadioOption — compact radio button with a pill label
// ---------------------------------------------------------------------------

function RadioOption({
  name,
  id,
  value,
  label,
  checked,
  onChange,
}: {
  name: string;
  id: string;
  value: string;
  label: string;
  checked: boolean;
  onChange: () => void;
}) {
  return (
    <label
      htmlFor={id}
      style={{
        display: "flex",
        alignItems: "center",
        gap: "0.3rem",
        cursor: "pointer",
        padding: "0.25rem 0.5rem",
        borderRadius: "var(--radius-md)",
        border: `1px solid ${checked ? "var(--color-amber)" : "var(--color-ink-faint)"}`,
        backgroundColor: checked ? "var(--color-paper)" : "transparent",
        fontFamily: "var(--font-body)",
        fontSize: "var(--text-body-xs)",
        color: checked ? "var(--color-amber-dim)" : "var(--color-ink-light)",
        fontWeight: checked ? 500 : 400,
        transition: "border-color 0.12s, color 0.12s, background-color 0.12s",
        userSelect: "none",
      }}
    >
      <input
        id={id}
        type="radio"
        name={name}
        value={value}
        checked={checked}
        onChange={onChange}
        className="sr-only"
      />
      {label}
    </label>
  );
}
