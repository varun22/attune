/**
 * components/TailorShell.tsx
 *
 * Client component that orchestrates the three-column tailoring layout:
 *   Left  — TailorForm (inputs + submit)
 *   Center — PdfPreviewDynamic (PDF hero) or empty/loading/error state
 *   Right  — KeywordList + download button
 *
 * This component owns the result state produced by TailorForm and distributes
 * it to the preview and keyword panels. TailorForm calls onSuccess/onReset;
 * TailorShell updates state and passes the derived props down.
 *
 * Design intent (brief §10):
 *   - The PDF is the visual hero: large, crisp, dominant in the center column.
 *   - Controls (form) and keywords arrange around the PDF.
 *   - No purple/indigo, no glassy cards, no center-everything.
 *   - Warm paper palette, amber accent, editorial type pairing.
 */

"use client";

import { useState, useCallback } from "react";
import { TailorForm } from "./TailorForm";
import { PdfPreviewDynamic } from "./PdfPreviewDynamic";
import { KeywordList } from "./KeywordList";
import { downloadPdf } from "./TailorForm";
import type { TailorResult } from "./TailorForm";

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function TailorShell() {
  const [result, setResult] = useState<TailorResult | null>(null);

  const handleSuccess = useCallback((r: TailorResult) => {
    setResult(r);
  }, []);

  const handleReset = useCallback(() => {
    setResult(null);
  }, []);

  const handleDownload = useCallback(() => {
    if (!result) return;
    const ts = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
    downloadPdf(result.pdfBase64, `tailored-resume-${ts}.pdf`);
  }, [result]);

  const dataUri = result
    ? `data:application/pdf;base64,${result.pdfBase64}`
    : null;

  return (
    <div
      style={{
        flex: 1,
        display: "grid",
        // Three-column layout: left input panel | center PDF hero | right keywords
        // Responsive: on narrow viewports the center takes priority.
        gridTemplateColumns: "18rem 1fr 14rem",
        gridTemplateRows: "1fr",
        overflow: "hidden",
        minHeight: 0,
      }}
    >
      {/* ------------------------------------------------------------------ */}
      {/* Left panel — inputs                                                 */}
      {/* ------------------------------------------------------------------ */}
      <aside
        aria-label="Resume and job description inputs"
        style={{
          borderRight: "1px solid var(--color-paper-dark)",
          backgroundColor: "var(--color-paper-dark)",
          overflowY: "auto",
          padding: "1.5rem",
          display: "flex",
          flexDirection: "column",
        }}
      >
        <TailorForm onSuccess={handleSuccess} onReset={handleReset} />
      </aside>

      {/* ------------------------------------------------------------------ */}
      {/* Center — PDF preview hero                                           */}
      {/* ------------------------------------------------------------------ */}
      <main
        id="main-content"
        aria-label="Tailored resume PDF preview"
        style={{
          overflowY: "auto",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          padding: "2rem",
          gap: "1rem",
          backgroundColor: "var(--color-paper)",
        }}
      >
        {dataUri ? (
          <div
            style={{
              width: "100%",
              maxWidth: "44rem",
            }}
          >
            <PdfPreviewDynamic
              dataUri={dataUri}
              label="Tailored resume PDF preview"
            />
          </div>
        ) : (
          /* Empty state — before any tailoring run */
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
              alignItems: "center",
              justifyContent: "center",
              gap: "0.75rem",
            }}
            role="img"
            aria-label="PDF preview — paste your resume and job description to get started"
          >
            <div
              aria-hidden="true"
              style={{
                width: "3rem",
                height: "3rem",
                border: "1px solid var(--color-ink-faint)",
                borderRadius: "var(--radius-sm)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <svg
                width="20"
                height="20"
                viewBox="0 0 20 20"
                fill="none"
                aria-hidden="true"
              >
                <path
                  d="M4 4h8l4 4v8H4V4z"
                  stroke="var(--color-ink-faint)"
                  strokeWidth="1.25"
                  strokeLinejoin="round"
                />
                <path
                  d="M12 4v4h4"
                  stroke="var(--color-ink-faint)"
                  strokeWidth="1.25"
                  strokeLinejoin="round"
                />
                <path
                  d="M7 11h6M7 13.5h4"
                  stroke="var(--color-ink-faint)"
                  strokeWidth="1.25"
                  strokeLinecap="round"
                />
              </svg>
            </div>
            <p
              style={{
                fontFamily: "var(--font-body)",
                fontSize: "var(--text-body-sm)",
                color: "var(--color-ink-faint)",
                textAlign: "center",
                margin: 0,
                maxWidth: "18rem",
              }}
            >
              Your tailored resume will appear here after you submit.
            </p>
          </div>
        )}
      </main>

      {/* ------------------------------------------------------------------ */}
      {/* Right panel — keywords + download                                   */}
      {/* ------------------------------------------------------------------ */}
      <aside
        aria-label="Tailored keywords and download"
        style={{
          borderLeft: "1px solid var(--color-paper-dark)",
          backgroundColor: "var(--color-paper-dark)",
          overflowY: "auto",
          padding: "1.5rem",
          display: "flex",
          flexDirection: "column",
          gap: "1.5rem",
        }}
      >
        <section aria-labelledby="keywords-heading">
          <h2
            id="keywords-heading"
            style={{
              fontFamily: "var(--font-body)",
              fontSize: "var(--text-body-sm)",
              fontWeight: 600,
              color: "var(--color-ink-light)",
              textTransform: "uppercase",
              letterSpacing: "0.06em",
              marginBottom: "0.875rem",
              marginTop: 0,
            }}
          >
            Keywords
          </h2>

          {result ? (
            <KeywordList
              keywords={result.keywords}
              labelledById="keywords-heading"
            />
          ) : (
            <p
              style={{
                fontFamily: "var(--font-body)",
                fontSize: "var(--text-body-sm)",
                color: "var(--color-ink-faint)",
                margin: 0,
              }}
            >
              Keywords extracted from the job description will appear here.
            </p>
          )}
        </section>

        {/* Download button — shown only when a result is available */}
        {result && (
          <section aria-labelledby="download-heading">
            <h2
              id="download-heading"
              style={{
                fontFamily: "var(--font-body)",
                fontSize: "var(--text-body-sm)",
                fontWeight: 600,
                color: "var(--color-ink-light)",
                textTransform: "uppercase",
                letterSpacing: "0.06em",
                marginBottom: "0.875rem",
                marginTop: 0,
              }}
            >
              Download
            </h2>
            <button
              type="button"
              onClick={handleDownload}
              aria-label="Download tailored resume as PDF"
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
                transition: "background-color 0.15s",
              }}
              onMouseEnter={(e) => {
                (e.target as HTMLButtonElement).style.backgroundColor = "var(--color-ink-light)";
              }}
              onMouseLeave={(e) => {
                (e.target as HTMLButtonElement).style.backgroundColor = "var(--color-ink)";
              }}
            >
              Download PDF
            </button>
            <p
              style={{
                fontFamily: "var(--font-body)",
                fontSize: "var(--text-body-xs)",
                color: "var(--color-ink-faint)",
                marginTop: "0.375rem",
              }}
            >
              Saves as tailored-resume-[date].pdf
            </p>
          </section>
        )}
      </aside>
    </div>
  );
}
