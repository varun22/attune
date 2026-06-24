/**
 * components/PdfViewer.tsx
 *
 * Client-only PDF preview component using react-pdf.
 *
 * D3 gotcha handled here:
 *   react-pdf ships `pdfjs.GlobalWorkerOptions.workerSrc = 'pdf.worker.mjs'` as
 *   its default, which is a relative URL that resolves to nothing under the Next.js
 *   App Router's asset pipeline. Without an explicit absolute worker URL, pdf.js
 *   silently fails to spawn the worker and rendering no-ops.
 *
 *   Fix: we re-set workerSrc to the unpkg CDN URL for the exact installed version
 *   of pdfjs-dist BEFORE the first Document render. We use `pdfjs` exported from
 *   `react-pdf` itself so we override the same singleton the library uses — not a
 *   separately imported copy.
 *
 *   The CDN URL approach:
 *     - Works in all environments (dev, prod, preview) with no build-config changes.
 *     - Does not require copying worker files to /public or webpack URL tricks
 *       that break in App Router ESM contexts.
 *     - Falls back to the inline fake worker (no-ops silently) in offline envs
 *       where the CDN is unreachable — still renders if pdfjs can work inline.
 *
 * This component is NOT imported directly. It is loaded via the dynamic() wrapper
 * in components/PdfPreviewDynamic.tsx which sets { ssr: false }.
 *
 * Props:
 *   `dataUri`  — A complete data URI: `data:application/pdf;base64,<base64>`.
 *                react-pdf / pdf.js accepts data URIs directly via the `file` prop.
 */

"use client";

import { useCallback, useState } from "react";
import { Document, Page, pdfjs } from "react-pdf";
import "react-pdf/dist/Page/AnnotationLayer.css";
import "react-pdf/dist/Page/TextLayer.css";

// ---------------------------------------------------------------------------
// Worker configuration (the D3 fix)
//
// pdfjs-dist@5.4.296 is installed (matches react-pdf@10.4.1's peer dep).
// We point workerSrc at the matching CDN build so the browser can load the
// worker as a separate script — required for pdf.js to function.
//
// `pdfjs` here is the *same singleton object* react-pdf uses internally
// (re-exported from react-pdf/dist/index.js), so overriding workerSrc here
// takes effect for every Document rendered in this session.
// ---------------------------------------------------------------------------
pdfjs.GlobalWorkerOptions.workerSrc = `https://unpkg.com/pdfjs-dist@${pdfjs.version}/build/pdf.worker.min.mjs`;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface PdfViewerProps {
  /** Full data URI: `data:application/pdf;base64,...` */
  dataUri: string;
  /** Accessible label for the embedded document */
  label?: string;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function PdfViewer({ dataUri, label = "Tailored resume PDF" }: PdfViewerProps) {
  const [numPages, setNumPages] = useState<number | null>(null);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [renderError, setRenderError] = useState<string | null>(null);

  const onLoadSuccess = useCallback(({ numPages: n }: { numPages: number }) => {
    setNumPages(n);
    setCurrentPage(1);
    setRenderError(null);
  }, []);

  const onLoadError = useCallback((error: Error) => {
    // Log category only — never the data URI contents (privacy + noise).
    console.error("[PdfViewer] pdf.js load error:", error.constructor.name);
    setRenderError("Could not load the PDF. Try downloading it instead.");
  }, []);

  const goToPrev = useCallback(() => {
    setCurrentPage((p) => Math.max(1, p - 1));
  }, []);

  const goToNext = useCallback(() => {
    setCurrentPage((p) => (numPages ? Math.min(numPages, p + 1) : p));
  }, [numPages]);

  if (renderError) {
    return (
      <div
        role="alert"
        style={{
          padding: "1.5rem",
          textAlign: "center",
          color: "var(--color-ink-light)",
          fontFamily: "var(--font-body)",
          fontSize: "var(--text-body-sm)",
        }}
      >
        {renderError}
      </div>
    );
  }

  return (
    <div
      style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "0.75rem", width: "100%" }}
    >
      {/* Page navigation */}
      {numPages !== null && numPages > 1 && (
        <div
          role="navigation"
          aria-label="PDF page navigation"
          style={{
            display: "flex",
            alignItems: "center",
            gap: "0.75rem",
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-sm)",
            color: "var(--color-ink-light)",
          }}
        >
          <button
            onClick={goToPrev}
            disabled={currentPage <= 1}
            aria-label="Previous page"
            style={{
              padding: "0.25rem 0.625rem",
              border: "1px solid var(--color-ink-faint)",
              borderRadius: "var(--radius-md)",
              backgroundColor: "var(--color-paper)",
              color: "var(--color-ink)",
              fontFamily: "var(--font-body)",
              fontSize: "var(--text-body-sm)",
              cursor: currentPage <= 1 ? "not-allowed" : "pointer",
              opacity: currentPage <= 1 ? 0.4 : 1,
            }}
          >
            Prev
          </button>
          <span aria-live="polite" aria-atomic="true">
            {currentPage} of {numPages}
          </span>
          <button
            onClick={goToNext}
            disabled={currentPage >= (numPages ?? 1)}
            aria-label="Next page"
            style={{
              padding: "0.25rem 0.625rem",
              border: "1px solid var(--color-ink-faint)",
              borderRadius: "var(--radius-md)",
              backgroundColor: "var(--color-paper)",
              color: "var(--color-ink)",
              fontFamily: "var(--font-body)",
              fontSize: "var(--text-body-sm)",
              cursor: currentPage >= (numPages ?? 1) ? "not-allowed" : "pointer",
              opacity: currentPage >= (numPages ?? 1) ? 0.4 : 1,
            }}
          >
            Next
          </button>
        </div>
      )}

      {/* PDF Document */}
      <Document
        file={dataUri}
        onLoadSuccess={onLoadSuccess}
        onLoadError={onLoadError}
        aria-label={label}
        loading={
          <div
            aria-label="Loading PDF"
            aria-busy="true"
            style={{
              width: "100%",
              aspectRatio: "8.5 / 11",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: "var(--color-paper)",
              color: "var(--color-ink-faint)",
              fontFamily: "var(--font-body)",
              fontSize: "var(--text-body-sm)",
            }}
          >
            Rendering PDF&hellip;
          </div>
        }
        error={
          <div
            role="alert"
            style={{
              padding: "1.5rem",
              textAlign: "center",
              color: "var(--color-error-red)",
              fontFamily: "var(--font-body)",
              fontSize: "var(--text-body-sm)",
            }}
          >
            Failed to render PDF.
          </div>
        }
      >
        <Page
          pageNumber={currentPage}
          // Fill the container width — the parent constrains via maxWidth
          renderTextLayer={true}
          renderAnnotationLayer={true}
        />
      </Document>
    </div>
  );
}
