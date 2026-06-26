/**
 * components/PdfPreviewDynamic.tsx
 *
 * Client-only dynamic wrapper around the react-pdf viewer (components/PdfViewer.tsx).
 *
 * react-pdf / pdfjs-dist must not run on the server (no DOM, no worker), so we
 * load PdfViewer via next/dynamic with { ssr: false } and show a paper-toned
 * placeholder while the chunk loads.
 *
 * The historical pdfjs/webpack crash ("Object.defineProperty called on
 * non-object" at module-init) is addressed in next.config.ts by disabling
 * webpack module concatenation (scope hoisting) for the client bundle, which
 * keeps pdfjs's pre-bundled module boundary intact. See that file for detail.
 *
 * NOTE (verification): this is a browser-runtime concern — confirm by loading
 * /tailor in a real browser, not just `next build`. The previous interim native
 * <iframe> viewer remains in git history if a fast revert is ever needed.
 */

"use client";

import dynamic from "next/dynamic";

interface PdfPreviewDynamicProps {
  /** Full data URI: `data:application/pdf;base64,...` */
  dataUri: string;
  /** Accessible label passed through to the embedded viewer */
  label?: string;
}

// Paper-toned loading placeholder, matching the document hero footprint.
function ViewerLoading() {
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
        color: "var(--color-ink-light)",
        fontFamily: "var(--font-body)",
        fontSize: "var(--text-body-sm)",
      }}
    >
      Loading PDF viewer&hellip;
    </div>
  );
}

const PdfViewer = dynamic(
  () => import("./PdfViewer").then((m) => m.PdfViewer),
  { ssr: false, loading: () => <ViewerLoading /> },
);

export function PdfPreviewDynamic({
  dataUri,
  label = "Tailored resume PDF",
}: PdfPreviewDynamicProps) {
  return <PdfViewer dataUri={dataUri} label={label} />;
}
