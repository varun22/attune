/**
 * components/DashboardClient.tsx
 *
 * Client component for the behind-auth dashboard.
 *
 * Displays:
 *   - Base resume library (up to 5): add, delete, "Tailor from this base"
 *   - Recent tailorings: name, date, jd_snippet, open/download PDF
 *
 * API calls:
 *   GET  /api/base-resumes          → BaseResumeListResponse
 *   POST /api/base-resumes          → BaseResumeApiResponse
 *   DELETE /api/base-resumes/[id]   → BaseResumeDeleteResponse
 *   GET  /api/history               → HistoryApiResponse
 *   GET  /api/tailorings/[id]/pdf   → TailoringPdfResponse
 *
 * "Tailor from this base" flow:
 *   1. Write { latex, name } to sessionStorage["rt_prefill_base"]
 *   2. Navigate to /tailor?from=base
 *   3. TailorShell reads and clears the sessionStorage key
 *   The latex itself never appears in any URL.
 *
 * No secrets. All API calls use fetch to /api/* routes (auth enforced server-side).
 */

"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import type {
  BaseResumeListResponse,
  BaseResumeApiResponse,
  BaseResumeDeleteResponse,
  HistoryApiResponse,
  TailoringPdfResponse,
  BaseResumeRow,
} from "@/lib/types";
import { OnboardingHero, shouldShowOnboarding } from "./OnboardingHero";

const MAX_BASE_RESUMES = 5;
const PREFILL_STORAGE_KEY = "rt_prefill_base";
const ONBOARDING_DISMISSED_KEY = "rt_onboarding_dismissed";

// ---------------------------------------------------------------------------
// Tiny shared style helpers
// ---------------------------------------------------------------------------

function SectionHeading({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <h2
      id={id}
      style={{
        fontFamily: "var(--font-display)",
        fontSize: "var(--text-display-sm)",
        color: "var(--color-ink)",
        margin: "0 0 1.25rem",
        fontWeight: 400,
        letterSpacing: "-0.01em",
      }}
    >
      {children}
    </h2>
  );
}

function MetaLabel({ children }: { children: React.ReactNode }) {
  return (
    <span
      style={{
        fontFamily: "var(--font-body)",
        fontSize: "var(--text-body-xs)",
        fontWeight: 600,
        color: "var(--color-ink-light)",
        textTransform: "uppercase",
        letterSpacing: "0.07em",
      }}
    >
      {children}
    </span>
  );
}

function ErrorBanner({ message }: { message: string }) {
  return (
    <div
      role="alert"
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
      {message}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Add Base Resume form
// ---------------------------------------------------------------------------

interface AddBaseResumeFormProps {
  onAdded: (row: BaseResumeRow) => void;
  atLimit: boolean;
  /** Controlled open state — lifted so the onboarding hero can open the form. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function AddBaseResumeForm({ onAdded, atLimit, open, onOpenChange }: AddBaseResumeFormProps) {
  const [name, setName] = useState("");
  const [latex, setLatex] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    const trimName = name.trim();
    const trimLatex = latex.trim();
    if (!trimName || !trimLatex) {
      setError("Name and LaTeX source are both required.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/base-resumes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimName, latex: trimLatex }),
      });
      const data = (await res.json()) as BaseResumeApiResponse;
      if (!data.ok) {
        setError(data.error);
        return;
      }
      // Construct a partial row for optimistic update (created_at set by server)
      const newRow: BaseResumeRow = {
        id: data.id,
        user_id: "",
        name: data.name,
        latex: trimLatex,
        created_at: new Date().toISOString(),
      };
      onAdded(newRow);
      setName("");
      setLatex("");
      onOpenChange(false);
    } catch {
      setError("Could not save base resume. Please try again.");
    } finally {
      setSaving(false);
    }
  }, [name, latex, onAdded, onOpenChange]);

  if (atLimit) {
    return (
      <div
        style={{
          padding: "0.875rem 1rem",
          backgroundColor: "var(--color-paper-dark)",
          border: "1px solid var(--color-ink-faint)",
          borderRadius: "var(--radius-md)",
          fontFamily: "var(--font-body)",
          fontSize: "var(--text-body-sm)",
          color: "var(--color-ink-light)",
          lineHeight: 1.5,
        }}
      >
        You&rsquo;ve reached the {MAX_BASE_RESUMES}-resume limit. Delete one to add another.
      </div>
    );
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => onOpenChange(true)}
        style={{
          alignSelf: "flex-start",
          padding: "0.5rem 1rem",
          backgroundColor: "transparent",
          border: "1px dashed var(--color-ink-faint)",
          borderRadius: "var(--radius-md)",
          fontFamily: "var(--font-body)",
          fontSize: "var(--text-body-sm)",
          color: "var(--color-ink-light)",
          cursor: "pointer",
          transition: "border-color 0.12s, color 0.12s",
          display: "flex",
          alignItems: "center",
          gap: "0.375rem",
        }}
        onMouseEnter={(e) => {
          e.currentTarget.style.borderColor = "var(--color-amber)";
          e.currentTarget.style.color = "var(--color-ink)";
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.borderColor = "var(--color-ink-faint)";
          e.currentTarget.style.color = "var(--color-ink-light)";
        }}
      >
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <path d="M6 1v10M1 6h10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
        Add base resume
      </button>
    );
  }

  return (
    <form
      onSubmit={handleSubmit}
      noValidate
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "0.875rem",
        padding: "1.25rem",
        backgroundColor: "var(--color-paper)",
        border: "1px solid var(--color-ink-faint)",
        borderRadius: "var(--radius-md)",
      }}
    >
      <p
        style={{
          fontFamily: "var(--font-body)",
          fontSize: "var(--text-body-sm)",
          fontWeight: 600,
          color: "var(--color-ink)",
          margin: 0,
        }}
      >
        Add base resume
      </p>

      <div>
        <label
          htmlFor="base-name"
          style={{ display: "block", fontFamily: "var(--font-body)", fontSize: "var(--text-body-xs)", fontWeight: 600, color: "var(--color-ink-light)", textTransform: "uppercase", letterSpacing: "0.07em", marginBottom: "0.3rem" }}
        >
          Name
        </label>
        <input
          id="base-name"
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Software Engineer — 2026"
          maxLength={120}
          disabled={saving}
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
          }}
          onFocus={(e) => { e.target.style.borderColor = "var(--color-amber)"; }}
          onBlur={(e) => { e.target.style.borderColor = "var(--color-ink-faint)"; }}
        />
      </div>

      <div>
        <label
          htmlFor="base-latex"
          style={{ display: "block", fontFamily: "var(--font-body)", fontSize: "var(--text-body-xs)", fontWeight: 600, color: "var(--color-ink-light)", textTransform: "uppercase", letterSpacing: "0.07em", marginBottom: "0.3rem" }}
        >
          LaTeX source
        </label>
        <textarea
          id="base-latex"
          value={latex}
          onChange={(e) => setLatex(e.target.value)}
          placeholder={"\\documentclass{article}\n\\begin{document}\n% paste your .tex here\n\\end{document}"}
          disabled={saving}
          spellCheck={false}
          rows={6}
          style={{
            width: "100%",
            padding: "0.5rem 0.625rem",
            fontFamily: '"Courier New", Courier, monospace',
            fontSize: "0.7rem",
            lineHeight: 1.55,
            color: "var(--color-ink)",
            backgroundColor: "var(--color-paper)",
            border: "1px solid var(--color-ink-faint)",
            borderRadius: "var(--radius-md)",
            outline: "none",
            resize: "vertical",
          }}
          onFocus={(e) => { e.target.style.borderColor = "var(--color-amber)"; }}
          onBlur={(e) => { e.target.style.borderColor = "var(--color-ink-faint)"; }}
        />
      </div>

      {error && <ErrorBanner message={error} />}

      <div style={{ display: "flex", gap: "0.5rem" }}>
        <button
          type="submit"
          disabled={saving}
          style={{
            padding: "0.5rem 1.25rem",
            backgroundColor: saving ? "var(--color-ink-faint)" : "var(--color-amber)",
            color: saving ? "var(--color-paper)" : "var(--color-ink)",
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-sm)",
            fontWeight: 500,
            borderRadius: "var(--radius-md)",
            border: "none",
            cursor: saving ? "not-allowed" : "pointer",
            transition: "background-color 0.12s",
          }}
        >
          {saving ? "Saving…" : "Save"}
        </button>
        <button
          type="button"
          onClick={() => { onOpenChange(false); setError(null); setName(""); setLatex(""); }}
          disabled={saving}
          style={{
            padding: "0.5rem 1rem",
            backgroundColor: "transparent",
            color: "var(--color-ink-light)",
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-sm)",
            borderRadius: "var(--radius-md)",
            border: "1px solid var(--color-ink-faint)",
            cursor: "pointer",
          }}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Base resume card
// ---------------------------------------------------------------------------

interface BaseResumeCardProps {
  row: BaseResumeRow;
  onDelete: (id: string) => void;
  onTailor: (row: BaseResumeRow) => void;
}

function BaseResumeCard({ row, onDelete, onTailor }: BaseResumeCardProps) {
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const handleDelete = useCallback(async () => {
    if (!confirm(`Delete "${row.name}"? This cannot be undone.`)) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const res = await fetch(`/api/base-resumes/${row.id}`, { method: "DELETE" });
      const data = (await res.json()) as BaseResumeDeleteResponse;
      if (!data.ok) {
        setDeleteError(data.error);
        return;
      }
      onDelete(row.id);
    } catch {
      setDeleteError("Could not delete. Please try again.");
    } finally {
      setDeleting(false);
    }
  }, [row, onDelete]);

  const date = new Date(row.created_at).toLocaleDateString("en-US", {
    month: "short", day: "numeric", year: "numeric",
  });

  return (
    <article
      aria-labelledby={`base-${row.id}-name`}
      style={{
        padding: "1rem 1.25rem",
        backgroundColor: "var(--color-paper)",
        border: "1px solid var(--color-ink-faint)",
        borderRadius: "var(--radius-md)",
        display: "flex",
        alignItems: "center",
        gap: "1rem",
      }}
    >
      {/* Amber accent bar */}
      <div
        aria-hidden="true"
        style={{ width: "3px", height: "2.5rem", backgroundColor: "var(--color-amber)", borderRadius: "2px", flexShrink: 0 }}
      />

      {/* Text */}
      <div style={{ flex: 1, minWidth: 0 }}>
        <p
          id={`base-${row.id}-name`}
          style={{
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-md)",
            fontWeight: 500,
            color: "var(--color-ink)",
            margin: 0,
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {row.name}
        </p>
        <p style={{ fontFamily: "var(--font-body)", fontSize: "var(--text-body-xs)", color: "var(--color-ink-light)", margin: "0.125rem 0 0" }}>
          Added {date}
        </p>
        {deleteError && (
          <p style={{ fontFamily: "var(--font-body)", fontSize: "var(--text-body-xs)", color: "var(--color-error-red)", margin: "0.25rem 0 0" }}>
            {deleteError}
          </p>
        )}
      </div>

      {/* Actions */}
      <div style={{ display: "flex", gap: "0.5rem", flexShrink: 0 }}>
        <button
          type="button"
          onClick={() => onTailor(row)}
          aria-label={`Tailor resume from "${row.name}"`}
          style={{
            padding: "0.375rem 0.75rem",
            backgroundColor: "var(--color-amber)",
            color: "var(--color-ink)",
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-xs)",
            fontWeight: 500,
            borderRadius: "var(--radius-md)",
            border: "none",
            cursor: "pointer",
            transition: "background-color 0.12s",
            whiteSpace: "nowrap",
          }}
          onMouseEnter={(e) => { e.currentTarget.style.backgroundColor = "var(--color-amber-light)"; }}
          onMouseLeave={(e) => { e.currentTarget.style.backgroundColor = "var(--color-amber)"; }}
        >
          Tailor from this
        </button>
        <button
          type="button"
          onClick={handleDelete}
          disabled={deleting}
          aria-label={`Delete "${row.name}"`}
          style={{
            padding: "0.375rem 0.625rem",
            backgroundColor: "transparent",
            color: deleting ? "var(--color-ink-faint)" : "var(--color-ink-light)",
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-xs)",
            borderRadius: "var(--radius-md)",
            border: "1px solid var(--color-ink-faint)",
            cursor: deleting ? "not-allowed" : "pointer",
            transition: "color 0.12s, border-color 0.12s",
          }}
          onMouseEnter={(e) => {
            if (!deleting) {
              e.currentTarget.style.color = "var(--color-error-red)";
              e.currentTarget.style.borderColor = "var(--color-error-red)";
            }
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.color = "var(--color-ink-light)";
            e.currentTarget.style.borderColor = "var(--color-ink-faint)";
          }}
        >
          {deleting ? "Deleting…" : "Delete"}
        </button>
      </div>
    </article>
  );
}

// ---------------------------------------------------------------------------
// History item card
// ---------------------------------------------------------------------------

type HistoryTailoring = Extract<HistoryApiResponse, { ok: true }>["tailorings"][number];

interface HistoryCardProps {
  item: HistoryTailoring;
}

function HistoryCard({ item }: HistoryCardProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleOpen = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/tailorings/${item.id}/pdf`);
      const data = (await res.json()) as TailoringPdfResponse;
      if (!data.ok) {
        setError(data.error);
        return;
      }
      // Open the signed URL in a new tab — short TTL, no resume content in URL
      window.open(data.url, "_blank", "noopener,noreferrer");
    } catch {
      setError("Could not load PDF. Please try again.");
    } finally {
      setLoading(false);
    }
  }, [item.id]);

  const date = new Date(item.created_at).toLocaleDateString("en-US", {
    month: "short", day: "numeric", year: "numeric",
  });

  return (
    <article
      aria-labelledby={`history-${item.id}-name`}
      style={{
        padding: "1rem 1.25rem",
        backgroundColor: "var(--color-paper)",
        border: "1px solid var(--color-ink-faint)",
        borderRadius: "var(--radius-md)",
        display: "flex",
        alignItems: "flex-start",
        gap: "1rem",
      }}
    >
      <div style={{ flex: 1, minWidth: 0 }}>
        <p
          id={`history-${item.id}-name`}
          style={{
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-md)",
            fontWeight: 500,
            color: "var(--color-ink)",
            margin: 0,
          }}
        >
          {item.name}
        </p>
        <p style={{ fontFamily: "var(--font-body)", fontSize: "var(--text-body-xs)", color: "var(--color-ink-light)", margin: "0.125rem 0 0.375rem" }}>
          {date}
        </p>
        {item.jd_snippet && (
          <p style={{
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-xs)",
            color: "var(--color-ink-light)",
            margin: 0,
            overflow: "hidden",
            display: "-webkit-box",
            WebkitLineClamp: 2,
            WebkitBoxOrient: "vertical",
          }}>
            {item.jd_snippet}
          </p>
        )}
        {error && (
          <p style={{ fontFamily: "var(--font-body)", fontSize: "var(--text-body-xs)", color: "var(--color-error-red)", margin: "0.25rem 0 0" }}>
            {error}
          </p>
        )}
      </div>
      <button
        type="button"
        onClick={handleOpen}
        disabled={loading || !item.pdf_path}
        aria-label={`Open PDF for "${item.name}"`}
        style={{
          padding: "0.375rem 0.75rem",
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
        {loading ? "Loading…" : item.pdf_path ? "Open PDF" : "No PDF"}
      </button>
    </article>
  );
}

// ---------------------------------------------------------------------------
// Main DashboardClient component
// ---------------------------------------------------------------------------

export function DashboardClient() {
  // Base resumes state
  const [baseResumes, setBaseResumes] = useState<BaseResumeRow[]>([]);
  const [basesLoading, setBasesLoading] = useState(true);
  const [basesError, setBasesError] = useState<string | null>(null);

  // History state
  const [tailorings, setTailorings] = useState<HistoryTailoring[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);

  // Prevent double-fetch in dev strict mode
  const fetchedRef = useRef(false);

  // Onboarding hero: lifted add-form open state, dismissal flag, and a ref to
  // the base-resume section so the hero's CTA can scroll the form into view.
  const [addFormOpen, setAddFormOpen] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const basesSectionRef = useRef<HTMLElement | null>(null);

  // Read the dismissal flag once on mount (client-only; guarded for environments
  // where localStorage is unavailable).
  useEffect(() => {
    try {
      if (localStorage.getItem(ONBOARDING_DISMISSED_KEY) === "1") {
        setDismissed(true);
      }
    } catch {
      // localStorage unavailable — treat as not dismissed.
    }
  }, []);

  useEffect(() => {
    if (fetchedRef.current) return;
    fetchedRef.current = true;

    // Fetch both in parallel
    const fetchBases = async () => {
      try {
        const res = await fetch("/api/base-resumes");
        const data = (await res.json()) as BaseResumeListResponse;
        if (!data.ok) { setBasesError(data.error); return; }
        setBaseResumes(data.baseResumes);
      } catch {
        setBasesError("Could not load base resumes. Please refresh.");
      } finally {
        setBasesLoading(false);
      }
    };

    const fetchHistory = async () => {
      try {
        const res = await fetch("/api/history");
        const data = (await res.json()) as HistoryApiResponse;
        if (!data.ok) { setHistoryError(data.error); return; }
        setTailorings(data.tailorings);
      } catch {
        setHistoryError("Could not load history. Please refresh.");
      } finally {
        setHistoryLoading(false);
      }
    };

    void fetchBases();
    void fetchHistory();
  }, []);

  const handleBaseAdded = useCallback((row: BaseResumeRow) => {
    setBaseResumes((prev) => [...prev, row]);
  }, []);

  const handleBaseDeleted = useCallback((id: string) => {
    setBaseResumes((prev) => prev.filter((r) => r.id !== id));
  }, []);

  const handleTailorFromBase = useCallback((row: BaseResumeRow) => {
    try {
      sessionStorage.setItem(PREFILL_STORAGE_KEY, JSON.stringify({ latex: row.latex, name: row.name }));
    } catch {
      // sessionStorage unavailable — navigate anyway, tailor page will handle missing key gracefully
    }
    window.location.href = "/tailor?from=base";
  }, []);

  const handleSkipOnboarding = useCallback(() => {
    try {
      localStorage.setItem(ONBOARDING_DISMISSED_KEY, "1");
    } catch {
      // localStorage unavailable — dismiss for this session only.
    }
    setDismissed(true);
  }, []);

  const handleStartAddResume = useCallback(() => {
    setAddFormOpen(true);
    basesSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  const atLimit = baseResumes.length >= MAX_BASE_RESUMES;
  const recentTailorings = tailorings.slice(0, 5);

  return (
    <main
      id="main-content"
      style={{
        flex: 1,
        padding: "2.5rem 3rem",
        maxWidth: "60rem",
        margin: "0 auto",
        width: "100%",
        display: "flex",
        flexDirection: "column",
        gap: "3rem",
      }}
    >
      {/* ----- First-run welcome hero (new users only) --------------- */}
      {shouldShowOnboarding({
        basesLoading,
        historyLoading,
        basesError,
        historyError,
        baseResumeCount: baseResumes.length,
        tailoringCount: tailorings.length,
        dismissed,
      }) && (
        <OnboardingHero onAddResume={handleStartAddResume} onSkip={handleSkipOnboarding} />
      )}

      {/* ----- Base resumes ------------------------------------------ */}
      <section aria-labelledby="bases-heading" ref={basesSectionRef}>
        <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: "1.25rem" }}>
          <SectionHeading id="bases-heading">Base resumes</SectionHeading>
          <MetaLabel>{baseResumes.length} / {MAX_BASE_RESUMES}</MetaLabel>
        </div>

        {basesLoading ? (
          <div aria-busy="true" aria-label="Loading base resumes" style={{ fontFamily: "var(--font-body)", fontSize: "var(--text-body-sm)", color: "var(--color-ink-light)" }}>
            Loading&hellip;
          </div>
        ) : basesError ? (
          <ErrorBanner message={basesError} />
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "0.625rem" }}>
            {baseResumes.length === 0 ? (
              <p style={{ fontFamily: "var(--font-body)", fontSize: "var(--text-body-sm)", color: "var(--color-ink-light)", margin: "0 0 0.75rem" }}>
                No base resumes saved yet. Add one below and you can tailor from it any time.
              </p>
            ) : (
              baseResumes.map((row) => (
                <BaseResumeCard
                  key={row.id}
                  row={row}
                  onDelete={handleBaseDeleted}
                  onTailor={handleTailorFromBase}
                />
              ))
            )}
            <AddBaseResumeForm onAdded={handleBaseAdded} atLimit={atLimit} open={addFormOpen} onOpenChange={setAddFormOpen} />
          </div>
        )}
      </section>

      {/* Divider */}
      <hr style={{ border: "none", borderTop: "1px solid var(--color-paper-dark)", margin: 0 }} />

      {/* ----- Recent tailorings ------------------------------------- */}
      <section aria-labelledby="recent-heading">
        <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: "1.25rem" }}>
          <SectionHeading id="recent-heading">Recent tailorings</SectionHeading>
          {tailorings.length > 5 && (
            <a
              href="/history"
              style={{
                fontFamily: "var(--font-body)",
                fontSize: "var(--text-body-sm)",
                color: "var(--color-amber)",
                textDecoration: "none",
                fontWeight: 500,
              }}
            >
              View all
            </a>
          )}
        </div>

        {historyLoading ? (
          <div aria-busy="true" aria-label="Loading tailoring history" style={{ fontFamily: "var(--font-body)", fontSize: "var(--text-body-sm)", color: "var(--color-ink-light)" }}>
            Loading&hellip;
          </div>
        ) : historyError ? (
          <ErrorBanner message={historyError} />
        ) : recentTailorings.length === 0 ? (
          <div
            style={{
              padding: "2rem",
              border: "1px dashed var(--color-ink-faint)",
              borderRadius: "var(--radius-md)",
              display: "flex",
              flexDirection: "column",
              alignItems: "flex-start",
              gap: "0.75rem",
            }}
          >
            <p style={{ fontFamily: "var(--font-body)", fontSize: "var(--text-body-sm)", color: "var(--color-ink-light)", margin: 0 }}>
              No tailorings yet. Head to the tailor screen to get started.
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
                transition: "background-color 0.12s",
              }}
            >
              Tailor a resume
            </a>
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "0.625rem" }}>
            {recentTailorings.map((item) => (
              <HistoryCard key={item.id} item={item} />
            ))}
          </div>
        )}
      </section>
    </main>
  );
}
