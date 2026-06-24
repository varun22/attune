/**
 * components/HistoryClient.tsx
 *
 * Full tailoring history list.
 *
 * Fetches GET /api/history and renders all past tailorings with:
 *   - Name, date, jd_snippet (max 200 chars — display only)
 *   - Keyword badges
 *   - Open PDF button (fetches a signed URL via GET /api/tailorings/[id]/pdf)
 *
 * No resume/JD content in any URL. The tailoring UUID in the API path is opaque.
 */

"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import type { HistoryApiResponse, TailoringPdfResponse } from "@/lib/types";

type HistoryTailoring = Extract<HistoryApiResponse, { ok: true }>["tailorings"][number];

function KeywordBadges({ keywords }: { keywords: string[] }) {
  if (!keywords.length) return null;
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: "0.25rem", marginTop: "0.5rem" }}>
      {keywords.slice(0, 8).map((kw) => (
        <span
          key={kw}
          style={{
            padding: "0.125rem 0.375rem",
            border: "1px solid var(--color-amber)",
            borderRadius: "var(--radius-sm)",
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-xs)",
            color: "var(--color-amber-dim)",
            fontWeight: 500,
            backgroundColor: "var(--color-paper)",
          }}
        >
          {kw}
        </span>
      ))}
      {keywords.length > 8 && (
        <span style={{ fontFamily: "var(--font-body)", fontSize: "var(--text-body-xs)", color: "var(--color-ink-light)", alignSelf: "center" }}>
          +{keywords.length - 8} more
        </span>
      )}
    </div>
  );
}

function HistoryRow({ item }: { item: HistoryTailoring }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleOpen = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/tailorings/${item.id}/pdf`);
      const data = (await res.json()) as TailoringPdfResponse;
      if (!data.ok) { setError(data.error); return; }
      window.open(data.url, "_blank", "noopener,noreferrer");
    } catch {
      setError("Could not load PDF. Please try again.");
    } finally {
      setLoading(false);
    }
  }, [item.id]);

  const date = new Date(item.created_at).toLocaleDateString("en-US", {
    month: "long", day: "numeric", year: "numeric",
  });

  return (
    <article
      aria-labelledby={`h-${item.id}-name`}
      style={{
        padding: "1.25rem 1.5rem",
        backgroundColor: "var(--color-paper)",
        border: "1px solid var(--color-ink-faint)",
        borderRadius: "var(--radius-md)",
        display: "flex",
        gap: "1.25rem",
        alignItems: "flex-start",
      }}
    >
      {/* Left: amber date bar */}
      <div aria-hidden="true" style={{ display: "flex", flexDirection: "column", alignItems: "center", paddingTop: "0.125rem", flexShrink: 0 }}>
        <div style={{ width: "2px", height: "2.5rem", backgroundColor: "var(--color-amber)", opacity: 0.6 }} />
      </div>

      {/* Content */}
      <div style={{ flex: 1, minWidth: 0 }}>
        <p
          id={`h-${item.id}-name`}
          style={{
            fontFamily: "var(--font-display)",
            fontSize: "var(--text-display-sm)",
            color: "var(--color-ink)",
            margin: 0,
            fontWeight: 400,
            letterSpacing: "-0.01em",
            lineHeight: 1.2,
          }}
        >
          {item.name}
        </p>
        <p style={{ fontFamily: "var(--font-body)", fontSize: "var(--text-body-xs)", color: "var(--color-ink-light)", margin: "0.25rem 0 0" }}>
          {date}
        </p>
        {item.jd_snippet && (
          <p style={{
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-sm)",
            color: "var(--color-ink-light)",
            margin: "0.5rem 0 0",
            lineHeight: 1.5,
            overflow: "hidden",
            display: "-webkit-box",
            WebkitLineClamp: 2,
            WebkitBoxOrient: "vertical",
          }}>
            {item.jd_snippet}
          </p>
        )}
        <KeywordBadges keywords={item.keywords} />
        {error && (
          <p style={{ fontFamily: "var(--font-body)", fontSize: "var(--text-body-xs)", color: "var(--color-error-red)", margin: "0.375rem 0 0" }}>
            {error}
          </p>
        )}
      </div>

      {/* Action */}
      <button
        type="button"
        onClick={handleOpen}
        disabled={loading || !item.pdf_path}
        aria-label={`Open PDF for "${item.name}"`}
        style={{
          padding: "0.5rem 0.875rem",
          backgroundColor: "transparent",
          color: loading || !item.pdf_path ? "var(--color-ink-faint)" : "var(--color-ink-light)",
          fontFamily: "var(--font-body)",
          fontSize: "var(--text-body-xs)",
          borderRadius: "var(--radius-md)",
          border: "1px solid var(--color-ink-faint)",
          cursor: loading || !item.pdf_path ? "not-allowed" : "pointer",
          transition: "color 0.12s, border-color 0.12s",
          whiteSpace: "nowrap",
          flexShrink: 0,
          display: "flex",
          alignItems: "center",
          gap: "0.375rem",
        }}
        onMouseEnter={(e) => {
          if (!loading && item.pdf_path) {
            e.currentTarget.style.color = "var(--color-ink)";
            e.currentTarget.style.borderColor = "var(--color-ink-light)";
          }
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.color = "var(--color-ink-light)";
          e.currentTarget.style.borderColor = "var(--color-ink-faint)";
        }}
      >
        {!loading && item.pdf_path && (
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path d="M6 1v7M3.5 6L6 8.5 8.5 6M1.5 10.5h9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
        {loading ? "Loading…" : item.pdf_path ? "Open PDF" : "No PDF"}
      </button>
    </article>
  );
}

export function HistoryClient() {
  const [tailorings, setTailorings] = useState<HistoryTailoring[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const fetchedRef = useRef(false);

  useEffect(() => {
    if (fetchedRef.current) return;
    fetchedRef.current = true;
    fetch("/api/history")
      .then((r) => r.json())
      .then((data: HistoryApiResponse) => {
        if (!data.ok) { setError(data.error); return; }
        setTailorings(data.tailorings);
      })
      .catch(() => setError("Could not load history. Please refresh."))
      .finally(() => setLoading(false));
  }, []);

  return (
    <main
      id="main-content"
      style={{
        flex: 1,
        padding: "2.5rem 3rem",
        maxWidth: "52rem",
        margin: "0 auto",
        width: "100%",
      }}
    >
      <h1
        style={{
          fontFamily: "var(--font-display)",
          fontSize: "var(--text-display-md)",
          color: "var(--color-ink)",
          margin: "0 0 0.375rem",
          fontWeight: 400,
          letterSpacing: "-0.02em",
        }}
      >
        History
      </h1>
      <p style={{ fontFamily: "var(--font-body)", fontSize: "var(--text-body-md)", color: "var(--color-ink-light)", margin: "0 0 2rem", lineHeight: 1.5 }}>
        Every tailoring you&rsquo;ve run, in order.
      </p>

      {loading ? (
        <div aria-busy="true" aria-label="Loading history" style={{ fontFamily: "var(--font-body)", fontSize: "var(--text-body-sm)", color: "var(--color-ink-light)" }}>
          Loading&hellip;
        </div>
      ) : error ? (
        <div
          role="alert"
          style={{
            backgroundColor: "var(--color-error-bg)",
            border: "1px solid var(--color-error-red)",
            borderLeft: "3px solid var(--color-error-red)",
            borderRadius: "var(--radius-md)",
            padding: "0.75rem 1rem",
            color: "var(--color-error-red)",
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-sm)",
          }}
        >
          {error}
        </div>
      ) : tailorings.length === 0 ? (
        <div
          style={{
            padding: "2.5rem",
            border: "1px dashed var(--color-ink-faint)",
            borderRadius: "var(--radius-md)",
            display: "flex",
            flexDirection: "column",
            gap: "1rem",
            alignItems: "flex-start",
          }}
        >
          <p style={{ fontFamily: "var(--font-display)", fontSize: "var(--text-display-sm)", color: "var(--color-ink-light)", margin: 0, fontWeight: 400 }}>
            Nothing here yet.
          </p>
          <p style={{ fontFamily: "var(--font-body)", fontSize: "var(--text-body-sm)", color: "var(--color-ink-light)", margin: 0 }}>
            Once you tailor a resume, it will appear here.
          </p>
          <a
            href="/tailor"
            style={{
              padding: "0.5rem 1rem",
              backgroundColor: "var(--color-amber)",
              color: "var(--color-ink)",
              fontFamily: "var(--font-body)",
              fontSize: "var(--text-body-sm)",
              fontWeight: 500,
              borderRadius: "var(--radius-md)",
              textDecoration: "none",
              display: "inline-block",
            }}
          >
            Tailor a resume
          </a>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }} role="list" aria-label="Tailoring history">
          {tailorings.map((item) => (
            <div key={item.id} role="listitem">
              <HistoryRow item={item} />
            </div>
          ))}
        </div>
      )}
    </main>
  );
}
