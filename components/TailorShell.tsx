/**
 * components/TailorShell.tsx
 *
 * Client component that orchestrates the three-column tailoring layout:
 *   Left   — TailorForm (inputs + submit) or loading state
 *   Center — PdfPreviewDynamic (PDF hero) or empty/loading/error state
 *   Right  — KeywordList + download + result metadata
 *
 * State machine (screen-level):
 *   "idle"   — initial; no inputs, no result
 *   "result" — successful tailoring; PDF + keywords shown
 *
 * Loading and error states live inside TailorForm and are surfaced via
 * callbacks here. The three-column grid stays rendered at all times.
 *
 * Prefill from base resume (M10):
 *   When the dashboard navigates to /tailor?from=base, TailorShellInner reads
 *   sessionStorage key "rt_prefill_base" (set by the dashboard) to populate
 *   the latex and name fields. The latex itself never appears in any URL —
 *   only the opaque "from=base" signal does.
 *
 * §8.3 additions:
 *   - "saved to history" confirmation when tailoringId is non-null
 *   - "New Tailoring" button replaces "Clear" as the post-result action
 *   - Result name displayed in the right panel
 *
 * Design intent (brief §10):
 *   - The PDF is the visual hero: large, crisp, dominant in the center column.
 *   - Controls (form) and keywords arrange around the PDF.
 *   - No purple/indigo, no glassy cards, no center-everything.
 *   - Warm paper palette, amber accent, editorial type pairing.
 */

"use client";

import { useState, useCallback, useEffect, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { TailorForm } from "./TailorForm";
import { PdfPreviewDynamic } from "./PdfPreviewDynamic";
import { KeywordScore, KeywordGroup } from "./KeywordList";
import { downloadPdf, downloadText } from "./TailorForm";
import type { TailorResult, LoadingStage } from "./TailorForm";

// ---------------------------------------------------------------------------
// sessionStorage key for the "tailor from this base" prefill mechanism.
// The dashboard writes this key before navigating; this component reads and
// immediately clears it so it doesn't persist across sessions.
// ---------------------------------------------------------------------------
const PREFILL_STORAGE_KEY = "rt_prefill_base";

interface PrefillData {
  latex: string;
  name: string;
}

// ---------------------------------------------------------------------------
// TailorShell — exported wrapper that provides Suspense for useSearchParams
// ---------------------------------------------------------------------------

export function TailorShell() {
  return (
    <Suspense fallback={<TailorShellSkeleton />}>
      <TailorShellInner />
    </Suspense>
  );
}

// ---------------------------------------------------------------------------
// TailorShellSkeleton — shown during Suspense boundary resolution
// ---------------------------------------------------------------------------

function TailorShellSkeleton() {
  return (
    <div
      style={{
        height: "calc(100dvh - 3.25rem)",
        display: "grid",
        gridTemplateColumns: "19rem 1fr 15rem",
        overflow: "hidden",
        minHeight: 0,
      }}
      aria-busy="true"
      aria-label="Loading tailoring screen"
    >
      <div style={{ backgroundColor: "var(--color-paper-dark)", borderRight: "1px solid var(--color-paper-dark)" }} />
      <div style={{ backgroundColor: "var(--color-paper)" }} />
      <div style={{ backgroundColor: "var(--color-paper-dark)", borderLeft: "1px solid var(--color-paper-dark)" }} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// TailorShellInner — the real component; uses useSearchParams
// ---------------------------------------------------------------------------

function TailorShellInner() {
  const searchParams = useSearchParams();
  const fromBase = searchParams.get("from") === "base";

  const [prefill, setPrefill] = useState<PrefillData | null>(null);
  const [result, setResult] = useState<TailorResult | null>(null);
  // Non-null while a run is in progress; drives the center PDF-area skeleton.
  const [runStage, setRunStage] = useState<LoadingStage | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const [noticeTimer, setNoticeTimer] = useState<ReturnType<typeof setTimeout> | null>(null);

  // Read sessionStorage prefill exactly once when ?from=base is present.
  useEffect(() => {
    if (!fromBase) return;
    try {
      const raw = sessionStorage.getItem(PREFILL_STORAGE_KEY);
      if (raw) {
        const data = JSON.parse(raw) as PrefillData;
        if (data.latex) {
          setPrefill(data);
        }
        // Clear immediately — don't persist across navigations
        sessionStorage.removeItem(PREFILL_STORAGE_KEY);
      }
    } catch {
      // sessionStorage may be unavailable in certain contexts; silently ignore.
    }
  }, [fromBase]);

  // Cleanup timer on unmount
  useEffect(() => {
    return () => {
      if (noticeTimer) clearTimeout(noticeTimer);
    };
  }, [noticeTimer]);

  const handleSuccess = useCallback((r: TailorResult) => {
    setResult(r);
    if (r.tailoringId !== null) {
      setSavedNotice(true);
      const t = setTimeout(() => setSavedNotice(false), 4000);
      setNoticeTimer(t);
    }
  }, []);

  const handleReset = useCallback(() => {
    setResult(null);
    setPrefill(null);
    setSavedNotice(false);
    if (noticeTimer) {
      clearTimeout(noticeTimer);
      setNoticeTimer(null);
    }
  }, [noticeTimer]);

  const handleNewTailoring = useCallback(() => {
    handleReset();
  }, [handleReset]);

  const handleLoadingChange = useCallback((loading: boolean, stage: LoadingStage) => {
    setRunStage(loading ? stage : null);
  }, []);

  const handleDownload = useCallback(() => {
    if (!result) return;
    const ts = new Date().toISOString().slice(0, 10);
    const safeName = result.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    downloadPdf(result.pdfBase64, `${safeName || "tailored-resume"}-${ts}.pdf`);
  }, [result]);

  const handleDownloadTex = useCallback(() => {
    if (!result) return;
    const ts = new Date().toISOString().slice(0, 10);
    const safeName = result.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    downloadText(result.tailoredLatex, `${safeName || "tailored-resume"}-${ts}.tex`);
  }, [result]);

  const dataUri = result ? `data:application/pdf;base64,${result.pdfBase64}` : null;

  return (
    <div
      style={{
        // Own the exact space below the 3.25rem AppNav — no page scroll.
        // flex:1 can exceed the viewport by a few px depending on browser rounding;
        // a fixed calc() height prevents that without touching the shared layout.
        height: "calc(100dvh - 3.25rem)",
        display: "grid",
        gridTemplateColumns: "19rem 1fr 15rem",
        gridTemplateRows: "1fr",
        overflow: "hidden",
        minHeight: 0,
      }}
    >
      {/* ------------------------------------------------------------------ */}
      {/* Left panel — inputs / form                                          */}
      {/* ------------------------------------------------------------------ */}
      <aside
        aria-label="Resume tailoring inputs"
        style={{
          borderRight: "1px solid var(--color-paper-dark)",
          backgroundColor: "var(--color-paper-dark)",
          overflowY: "auto",
          overflowX: "hidden",
          minWidth: 0,
          minHeight: 0,
          padding: "1.5rem",
          display: "flex",
          flexDirection: "column",
        }}
      >
        {/* Panel header */}
        <div
          style={{
            borderBottom: "1px solid var(--color-ink-faint)",
            paddingBottom: "0.875rem",
            marginBottom: "1.25rem",
          }}
        >
          <h2
            style={{
              fontFamily: "var(--font-display)",
              fontSize: "var(--text-display-sm)",
              color: "var(--color-ink)",
              margin: 0,
              fontWeight: 400,
              letterSpacing: "-0.01em",
            }}
          >
            {result ? "New run" : prefill ? "Tailor from base" : "Tailor"}
          </h2>
          {result && (
            <p
              style={{
                fontFamily: "var(--font-body)",
                fontSize: "var(--text-body-xs)",
                color: "var(--color-ink-light)",
                margin: "0.25rem 0 0",
              }}
            >
              Fill in new inputs and run again, or start a fresh tailoring below.
            </p>
          )}
        </div>

        <TailorForm
          key={prefill ? `prefill-${prefill.name}` : "blank"}
          onSuccess={handleSuccess}
          onReset={handleReset}
          hasResult={result !== null}
          initialLatex={prefill?.latex ?? ""}
          initialName={prefill ? `${prefill.name} — tailored` : ""}
          prefillName={prefill?.name ?? null}
          onLoadingChange={handleLoadingChange}
        />

        {/* "New Tailoring" — only shown after a result */}
        {result && (
          <div
            style={{
              marginTop: "1.25rem",
              paddingTop: "1rem",
              borderTop: "1px solid var(--color-ink-faint)",
            }}
          >
            <button
              type="button"
              onClick={handleNewTailoring}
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
                e.currentTarget.style.borderColor = "var(--color-ink-light)";
                e.currentTarget.style.color = "var(--color-ink)";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.borderColor = "var(--color-ink-faint)";
                e.currentTarget.style.color = "var(--color-ink-light)";
              }}
            >
              New Tailoring
            </button>
            <p
              style={{
                fontFamily: "var(--font-body)",
                fontSize: "var(--text-body-xs)",
                color: "var(--color-ink-light)",
                marginTop: "0.375rem",
                textAlign: "center",
              }}
            >
              Clears the form and resets the view.
            </p>
          </div>
        )}
      </aside>

      {/* ------------------------------------------------------------------ */}
      {/* Center — PDF preview hero                                           */}
      {/* ------------------------------------------------------------------ */}
      <main
        id="main-content"
        aria-label="Tailored resume PDF preview"
        aria-busy={runStage !== null}
        style={{
          overflowY: "auto",
          overflowX: "hidden",
          minWidth: 0,
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          padding: "2rem",
          gap: "1rem",
          backgroundColor: "var(--color-paper)",
          position: "relative",
        }}
      >
        {/* "Saved" notice */}
        {savedNotice && (
          <div
            role="status"
            aria-live="polite"
            aria-label="Tailoring saved to history"
            style={{
              position: "absolute",
              top: "1rem",
              right: "1rem",
              backgroundColor: "var(--color-success-bg)",
              border: "1px solid var(--color-success)",
              borderRadius: "var(--radius-md)",
              padding: "0.375rem 0.75rem",
              fontFamily: "var(--font-body)",
              fontSize: "var(--text-body-xs)",
              color: "var(--color-success)",
              fontWeight: 500,
              display: "flex",
              alignItems: "center",
              gap: "0.375rem",
              zIndex: 10,
            }}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M2 6L5 9L10 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            Saved to history
          </div>
        )}

        {runStage ? (
          <PdfLoadingSkeleton stage={runStage} />
        ) : dataUri ? (
          <div style={{ width: "100%", maxWidth: "44rem" }}>
            <PdfPreviewDynamic dataUri={dataUri} label="Tailored resume PDF preview" />
          </div>
        ) : (
          <EmptyState />
        )}
      </main>

      {/* ------------------------------------------------------------------ */}
      {/* Right panel — keywords + download + result info                     */}
      {/* ------------------------------------------------------------------ */}
      <aside
        aria-label="Tailored keywords and download"
        style={{
          borderLeft: "1px solid var(--color-paper-dark)",
          backgroundColor: "var(--color-paper-dark)",
          overflowY: "auto",
          overflowX: "hidden",
          minWidth: 0,
          minHeight: 0,
          padding: "1.5rem",
          display: "flex",
          flexDirection: "column",
          gap: "1.5rem",
        }}
      >
        {result ? (
          <>
            {/* Result metadata */}
            <section aria-labelledby="result-meta-heading">
              <p
                id="result-meta-heading"
                style={{
                  fontFamily: "var(--font-body)",
                  fontSize: "var(--text-body-xs)",
                  fontWeight: 600,
                  color: "var(--color-ink-light)",
                  textTransform: "uppercase",
                  letterSpacing: "0.07em",
                  marginBottom: "0.5rem",
                }}
              >
                Result
              </p>
              <p
                style={{
                  fontFamily: "var(--font-display)",
                  fontSize: "var(--text-display-sm)",
                  color: "var(--color-ink)",
                  margin: 0,
                  fontWeight: 400,
                  letterSpacing: "-0.01em",
                  lineHeight: 1.25,
                  wordBreak: "break-word",
                }}
              >
                {result.name}
              </p>
              {result.tailoringId === null && (
                <p style={{ fontFamily: "var(--font-body)", fontSize: "var(--text-body-xs)", color: "var(--color-ink-light)", marginTop: "0.375rem" }}>
                  Not saved — history unavailable right now.
                </p>
              )}
            </section>

            <hr style={{ border: "none", borderTop: "1px solid var(--color-ink-faint)", margin: 0 }} />

            {/* Keywords */}
            <section aria-labelledby="keywords-heading">
              <h2
                id="keywords-heading"
                style={{
                  fontFamily: "var(--font-body)",
                  fontSize: "var(--text-body-xs)",
                  fontWeight: 600,
                  color: "var(--color-ink-light)",
                  textTransform: "uppercase",
                  letterSpacing: "0.07em",
                  marginBottom: "0.75rem",
                  marginTop: 0,
                }}
              >
                Keywords
              </h2>

              <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
                {/* Coverage score meter */}
                <KeywordScore score={result.keywordAnalysis.score} />

                {/* Three keyword groups — each hides itself when empty */}
                <KeywordGroup
                  headingId="kw-integrated-heading"
                  label="Newly integrated"
                  keywords={result.keywordAnalysis.integrated}
                  variant="integrated"
                />
                <KeywordGroup
                  headingId="kw-present-heading"
                  label="Already in your resume"
                  keywords={result.keywordAnalysis.alreadyPresent}
                  variant="present"
                />
                <KeywordGroup
                  headingId="kw-missing-heading"
                  label="Not covered"
                  keywords={result.keywordAnalysis.missing}
                  variant="missing"
                />

                {/* Graceful empty state — all three arrays empty */}
                {result.keywordAnalysis.integrated.length === 0 &&
                  result.keywordAnalysis.alreadyPresent.length === 0 &&
                  result.keywordAnalysis.missing.length === 0 && (
                  <p
                    style={{
                      fontFamily: "var(--font-body)",
                      fontSize: "var(--text-body-sm)",
                      color: "var(--color-ink-light)",
                      margin: 0,
                    }}
                  >
                    No keywords identified.
                  </p>
                )}
              </div>
            </section>

            <hr style={{ border: "none", borderTop: "1px solid var(--color-ink-faint)", margin: 0 }} />

            {/* Download */}
            <section aria-labelledby="download-heading">
              <h2
                id="download-heading"
                style={{
                  fontFamily: "var(--font-body)",
                  fontSize: "var(--text-body-xs)",
                  fontWeight: 600,
                  color: "var(--color-ink-light)",
                  textTransform: "uppercase",
                  letterSpacing: "0.07em",
                  marginBottom: "0.75rem",
                  marginTop: 0,
                }}
              >
                Download
              </h2>
              <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
                {/* Primary: Download PDF */}
                <button
                  type="button"
                  onClick={handleDownload}
                  aria-label={`Download tailored resume "${result.name}" as PDF`}
                  style={{
                    width: "100%",
                    padding: "0.625rem 1rem",
                    backgroundColor: "var(--color-ink)",
                    color: "var(--color-paper)",
                    fontFamily: "var(--font-body)",
                    fontSize: "var(--text-body-sm)",
                    fontWeight: 500,
                    borderRadius: "var(--radius-md)",
                    border: "none",
                    cursor: "pointer",
                    letterSpacing: "0.01em",
                    transition: "background-color 0.12s",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: "0.5rem",
                  }}
                  onMouseEnter={(e) => { e.currentTarget.style.backgroundColor = "var(--color-ink-light)"; }}
                  onMouseLeave={(e) => { e.currentTarget.style.backgroundColor = "var(--color-ink)"; }}
                >
                  <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                    <path d="M7 1v8M4 7l3 3 3-3M2 11h10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  Download PDF
                </button>

                {/* Secondary: Download .tex */}
                <button
                  type="button"
                  onClick={handleDownloadTex}
                  aria-label={`Download tailored resume LaTeX source for "${result.name}"`}
                  style={{
                    width: "100%",
                    padding: "0.5rem 1rem",
                    backgroundColor: "transparent",
                    color: "var(--color-ink-light)",
                    fontFamily: "var(--font-body)",
                    fontSize: "var(--text-body-sm)",
                    fontWeight: 400,
                    borderRadius: "var(--radius-md)",
                    border: "1px solid var(--color-ink-faint)",
                    cursor: "pointer",
                    letterSpacing: "0.01em",
                    transition: "border-color 0.12s, color 0.12s",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: "0.5rem",
                  }}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.borderColor = "var(--color-ink-light)";
                    e.currentTarget.style.color = "var(--color-ink)";
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.borderColor = "var(--color-ink-faint)";
                    e.currentTarget.style.color = "var(--color-ink-light)";
                  }}
                >
                  <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                    <path d="M7 1v8M4 7l3 3 3-3M2 11h10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  Download .tex
                </button>
                <p
                  style={{
                    fontFamily: "var(--font-body)",
                    fontSize: "var(--text-body-xs)",
                    color: "var(--color-ink-light)",
                    margin: 0,
                    lineHeight: 1.4,
                  }}
                >
                  The .tex source lets you tweak formatting by hand in any LaTeX editor.
                </p>
              </div>
            </section>
          </>
        ) : (
          <section aria-labelledby="keywords-placeholder-heading">
            <h2
              id="keywords-placeholder-heading"
              style={{
                fontFamily: "var(--font-body)",
                fontSize: "var(--text-body-xs)",
                fontWeight: 600,
                color: "var(--color-ink-light)",
                textTransform: "uppercase",
                letterSpacing: "0.07em",
                marginBottom: "0.75rem",
                marginTop: 0,
              }}
            >
              Keywords
            </h2>
            <p style={{ fontFamily: "var(--font-body)", fontSize: "var(--text-body-sm)", color: "var(--color-ink-light)", lineHeight: 1.5, margin: 0 }}>
              Keywords extracted from the job description will appear here after a successful run.
            </p>
          </section>
        )}
      </aside>
    </div>
  );
}

// ---------------------------------------------------------------------------
// EmptyState — center panel before any tailoring
// ---------------------------------------------------------------------------

function EmptyState() {
  return (
    <div
      style={{
        width: "100%",
        maxWidth: "44rem",
        aspectRatio: "8.5 / 11",
        backgroundColor: "var(--color-paper)",
        border: "1px solid var(--color-ink-faint)",
        boxShadow: "var(--shadow-lift)",
        display: "flex",
        flexDirection: "column",
        alignItems: "flex-start",
        justifyContent: "flex-end",
        padding: "2.5rem",
        gap: "0.5rem",
        position: "relative",
        overflow: "hidden",
      }}
      role="img"
      aria-label="PDF preview — paste your resume and job description to get started"
    >
      {/* Decorative ruled lines */}
      <div aria-hidden="true" style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
        {[0.18, 0.26, 0.34, 0.42, 0.50, 0.56, 0.62, 0.68, 0.74, 0.80].map((frac) => (
          <div
            key={frac}
            style={{
              position: "absolute",
              top: `${frac * 100}%`,
              left: "2.5rem",
              right: "2.5rem",
              height: "1px",
              backgroundColor: "var(--color-paper-dark)",
            }}
          />
        ))}
        <div
          style={{
            position: "absolute",
            top: "2.5rem",
            left: "2.5rem",
            width: "2px",
            height: "3rem",
            backgroundColor: "var(--color-amber)",
            opacity: 0.4,
          }}
        />
      </div>

      <p
        style={{
          fontFamily: "var(--font-display)",
          fontSize: "var(--text-display-sm)",
          color: "var(--color-ink-light)",
          margin: 0,
          lineHeight: 1.2,
          letterSpacing: "-0.01em",
          position: "relative",
        }}
      >
        Your tailored resume
        <br />
        will appear here.
      </p>
      <p
        style={{
          fontFamily: "var(--font-body)",
          fontSize: "var(--text-body-sm)",
          color: "var(--color-ink-light)",
          margin: 0,
          lineHeight: 1.5,
          position: "relative",
        }}
      >
        Paste your LaTeX source and a job description, then press &ldquo;Tailor resume&rdquo;.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// PdfLoadingSkeleton — center panel while a run is in progress (§8.7)
//
// A document-shaped placeholder with a soft amber highlight sweeping across it,
// resolving into the real preview when the run completes. On-brand (paper/ink/
// amber, no glass/gradient hero). Respects prefers-reduced-motion via the
// .pdf-skeleton-shimmer rule in globals.css; announces the stage politely.
// ---------------------------------------------------------------------------

const SKELETON_STAGE_LABELS: Record<LoadingStage, string> = {
  tailoring: "Attuning your wording to the role…",
  compiling: "Building your PDF — usually 20–30 s, a touch longer on the first run.",
};

// Skeleton section shapes — same proportions as the landing-page mockup so the
// placeholder reads as a real document, not a generic spinner.
const SKELETON_SECTIONS: { label: number; lines: number[] }[] = [
  { label: 55, lines: [80, 90, 70, 85] },
  { label: 60, lines: [75, 95, 65, 80, 88] },
  { label: 50, lines: [70, 60] },
];

function PdfLoadingSkeleton({ stage }: { stage: LoadingStage }) {
  return (
    <div
      style={{
        width: "100%",
        maxWidth: "44rem",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: "1rem",
      }}
    >
      <div
        role="status"
        aria-live="polite"
        aria-label={SKELETON_STAGE_LABELS[stage]}
        style={{
          width: "100%",
          aspectRatio: "8.5 / 11",
          backgroundColor: "var(--color-paper)",
          border: "1px solid var(--color-ink-faint)",
          boxShadow: "var(--shadow-lift)",
          padding: "2.5rem",
          display: "flex",
          flexDirection: "column",
          gap: "0.875rem",
          position: "relative",
          overflow: "hidden",
        }}
      >
        {/* Sweeping highlight (animation + reduced-motion handled in globals.css) */}
        <div className="pdf-skeleton-shimmer" aria-hidden="true" />

        {/* Amber accent */}
        <div
          aria-hidden="true"
          style={{ width: "1.75rem", height: "3px", backgroundColor: "var(--color-amber)", marginBottom: "0.25rem" }}
        />
        {/* Name + contact lines */}
        <div aria-hidden="true" style={{ height: "1rem", width: "52%", backgroundColor: "var(--color-paper-dark)", borderRadius: "2px" }} />
        <div aria-hidden="true" style={{ height: "0.5rem", width: "68%", backgroundColor: "var(--color-paper-dark)", borderRadius: "2px" }} />
        <div aria-hidden="true" style={{ height: "1px", backgroundColor: "var(--color-ink-faint)", margin: "0.25rem 0" }} />

        {/* Section blocks */}
        {SKELETON_SECTIONS.map((section, si) => (
          <div key={si} aria-hidden="true" style={{ display: "flex", flexDirection: "column", gap: "0.4rem" }}>
            <div style={{ height: "0.6rem", width: `${section.label}%`, backgroundColor: "var(--color-ink-faint)", borderRadius: "1px" }} />
            {section.lines.map((w, li) => (
              <div key={li} style={{ height: "0.45rem", width: `${w}%`, backgroundColor: "var(--color-paper-dark)", borderRadius: "1px" }} />
            ))}
          </div>
        ))}
      </div>

      {/* Stage caption */}
      <p
        aria-hidden="true"
        style={{
          fontFamily: "var(--font-body)",
          fontSize: "var(--text-body-sm)",
          color: "var(--color-ink-light)",
          margin: 0,
          textAlign: "center",
          lineHeight: 1.5,
          maxWidth: "28rem",
        }}
      >
        {SKELETON_STAGE_LABELS[stage]}
      </p>
    </div>
  );
}
