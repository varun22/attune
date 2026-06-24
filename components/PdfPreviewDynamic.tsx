/**
 * components/PdfPreviewDynamic.tsx
 *
 * PDF preview using the browser's NATIVE PDF viewer (via an <iframe> over a Blob
 * object URL). This is the interim renderer.
 *
 * Why native instead of react-pdf (deferred — see DEFERRED below):
 *   react-pdf@10 pulls in pdfjs-dist@5, whose `build/pdf.mjs` is itself a
 *   pre-bundled webpack output. When Next's webpack re-bundles it, the inner
 *   runtime's `Object.defineProperty(exports, ...)` receives a non-object and
 *   throws "Object.defineProperty called on non-object" at module-init in the
 *   browser. The native viewer sidesteps the entire pdfjs dependency and gives
 *   page navigation, zoom, and download for free.
 *
 * Implementation note: we convert the base64 data URI to a Blob and render a
 * same-origin object URL. Blob URLs render reliably in every browser's PDF
 * plugin; a raw `data:application/pdf` URL is blocked or size-limited in an
 * <iframe> by some browsers (notably Chrome).
 *
 * DEFERRED (revisit at cleanup): restore the richer react-pdf viewer
 * (components/PdfViewer.tsx is kept in place) once the pdfjs-dist/webpack interop
 * is solved. next.config.ts already carries the candidate `javascript/auto`
 * webpack rule and `transpilePackages` for that effort.
 */

"use client";

import { useEffect, useState } from "react";

interface PdfPreviewDynamicProps {
  /** Full data URI: `data:application/pdf;base64,...` */
  dataUri: string;
  /** Accessible label passed through to the embedded viewer */
  label?: string;
}

export function PdfPreviewDynamic({
  dataUri,
  label = "Tailored resume PDF",
}: PdfPreviewDynamicProps) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    try {
      // Strip the `data:...;base64,` prefix, decode to bytes, wrap in a Blob.
      const commaIdx = dataUri.indexOf(",");
      const base64 = commaIdx >= 0 ? dataUri.slice(commaIdx + 1) : dataUri;
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const blob = new Blob([bytes], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      setObjectUrl(url);
      setFailed(false);
      return () => URL.revokeObjectURL(url);
    } catch {
      // Malformed base64 — never surface raw content; show a download fallback.
      setFailed(true);
      return undefined;
    }
  }, [dataUri]);

  if (failed) {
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
        Could not display the PDF.{" "}
        <a href={dataUri} download="resume.pdf">
          Download it instead
        </a>
        .
      </div>
    );
  }

  if (!objectUrl) {
    return (
      <div
        aria-label="Loading PDF viewer"
        aria-busy="true"
        style={{
          width: "100%",
          aspectRatio: "8.5 / 11",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: "var(--color-paper)",
          border: "1px solid var(--color-ink-faint)",
          boxShadow: "var(--shadow-lift)",
          color: "var(--color-ink-faint)",
          fontFamily: "var(--font-body)",
          fontSize: "var(--text-body-sm)",
        }}
      >
        Loading PDF viewer&hellip;
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "0.5rem", width: "100%" }}>
      <iframe
        src={objectUrl}
        title={label}
        style={{
          width: "100%",
          aspectRatio: "8.5 / 11",
          border: "1px solid var(--color-ink-faint)",
          boxShadow: "var(--shadow-lift)",
          backgroundColor: "var(--color-paper)",
        }}
      />
      <a
        href={objectUrl}
        download="resume.pdf"
        style={{
          fontFamily: "var(--font-body)",
          fontSize: "var(--text-body-sm)",
          color: "var(--color-ink-light)",
        }}
      >
        Download PDF
      </a>
    </div>
  );
}
