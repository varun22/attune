/**
 * components/ProfileClient.tsx
 *
 * Profile / account settings page.
 *
 * Surfaces:
 *   - Base resume management (reuses the same add/delete flow as the dashboard)
 *   - Sign-out action
 *
 * The base resume section is intentionally the same data as on the dashboard —
 * this is the canonical "manage" surface where users free up slots.
 *
 * No secrets. Sign-out uses createSupabaseBrowserClient (NEXT_PUBLIC_* only).
 */

"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import type {
  BaseResumeListResponse,
  BaseResumeApiResponse,
  BaseResumeDeleteResponse,
  BaseResumeRow,
} from "@/lib/types";

const MAX_BASE_RESUMES = 5;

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

function BaseResumeRow_({ row, onDelete }: { row: BaseResumeRow; onDelete: (id: string) => void }) {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleDelete = useCallback(async () => {
    if (!confirm(`Delete "${row.name}"? This cannot be undone.`)) return;
    setDeleting(true);
    setError(null);
    try {
      const res = await fetch(`/api/base-resumes/${row.id}`, { method: "DELETE" });
      const data = (await res.json()) as BaseResumeDeleteResponse;
      if (!data.ok) { setError(data.error); return; }
      onDelete(row.id);
    } catch {
      setError("Could not delete. Please try again.");
    } finally {
      setDeleting(false);
    }
  }, [row, onDelete]);

  const date = new Date(row.created_at).toLocaleDateString("en-US", {
    month: "short", day: "numeric", year: "numeric",
  });

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: "1rem",
        padding: "0.875rem 1.25rem",
        backgroundColor: "var(--color-paper)",
        border: "1px solid var(--color-ink-faint)",
        borderRadius: "var(--radius-md)",
      }}
    >
      <div style={{ width: "3px", height: "2rem", backgroundColor: "var(--color-amber)", borderRadius: "2px", flexShrink: 0 }} aria-hidden="true" />
      <div style={{ flex: 1, minWidth: 0 }}>
        <p style={{ fontFamily: "var(--font-body)", fontSize: "var(--text-body-md)", fontWeight: 500, color: "var(--color-ink)", margin: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {row.name}
        </p>
        <p style={{ fontFamily: "var(--font-body)", fontSize: "var(--text-body-xs)", color: "var(--color-ink-light)", margin: "0.125rem 0 0" }}>Added {date}</p>
        {error && <p style={{ fontFamily: "var(--font-body)", fontSize: "var(--text-body-xs)", color: "var(--color-error-red)", margin: "0.25rem 0 0" }}>{error}</p>}
      </div>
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
          flexShrink: 0,
        }}
        onMouseEnter={(e) => { if (!deleting) { e.currentTarget.style.color = "var(--color-error-red)"; e.currentTarget.style.borderColor = "var(--color-error-red)"; } }}
        onMouseLeave={(e) => { e.currentTarget.style.color = "var(--color-ink-light)"; e.currentTarget.style.borderColor = "var(--color-ink-faint)"; }}
      >
        {deleting ? "Deleting…" : "Delete"}
      </button>
    </div>
  );
}

function AddForm({ onAdded, atLimit }: { onAdded: (row: BaseResumeRow) => void; atLimit: boolean }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [latex, setLatex] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = useCallback(async (e: React.FormEvent) => {
    e.preventDefault();
    const trimName = name.trim(); const trimLatex = latex.trim();
    if (!trimName || !trimLatex) { setError("Both fields are required."); return; }
    setSaving(true); setError(null);
    try {
      const res = await fetch("/api/base-resumes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimName, latex: trimLatex }),
      });
      const data = (await res.json()) as BaseResumeApiResponse;
      if (!data.ok) { setError(data.error); return; }
      onAdded({ id: data.id, user_id: "", name: data.name, latex: trimLatex, created_at: new Date().toISOString() });
      setName(""); setLatex(""); setOpen(false);
    } catch {
      setError("Could not save. Please try again.");
    } finally {
      setSaving(false);
    }
  }, [name, latex, onAdded]);

  if (atLimit) return (
    <p style={{ fontFamily: "var(--font-body)", fontSize: "var(--text-body-sm)", color: "var(--color-ink-light)", margin: 0 }}>
      {MAX_BASE_RESUMES}-resume limit reached. Delete one to add another.
    </p>
  );

  if (!open) return (
    <button
      type="button"
      onClick={() => setOpen(true)}
      style={{
        alignSelf: "flex-start", padding: "0.5rem 1rem",
        backgroundColor: "transparent",
        border: "1px dashed var(--color-ink-faint)",
        borderRadius: "var(--radius-md)",
        fontFamily: "var(--font-body)", fontSize: "var(--text-body-sm)",
        color: "var(--color-ink-light)", cursor: "pointer",
        display: "flex", alignItems: "center", gap: "0.375rem",
      }}
      onMouseEnter={(e) => { e.currentTarget.style.borderColor = "var(--color-amber)"; e.currentTarget.style.color = "var(--color-ink)"; }}
      onMouseLeave={(e) => { e.currentTarget.style.borderColor = "var(--color-ink-faint)"; e.currentTarget.style.color = "var(--color-ink-light)"; }}
    >
      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M6 1v10M1 6h10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
      Add base resume
    </button>
  );

  return (
    <form onSubmit={handleSubmit} noValidate style={{ display: "flex", flexDirection: "column", gap: "0.75rem", padding: "1.25rem", border: "1px solid var(--color-ink-faint)", borderRadius: "var(--radius-md)", backgroundColor: "var(--color-paper)" }}>
      <div>
        <label htmlFor="prof-base-name" style={{ display: "block", fontFamily: "var(--font-body)", fontSize: "var(--text-body-xs)", fontWeight: 600, color: "var(--color-ink-light)", textTransform: "uppercase", letterSpacing: "0.07em", marginBottom: "0.3rem" }}>Name</label>
        <input id="prof-base-name" type="text" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} disabled={saving} placeholder="e.g. Software Engineer 2026" style={{ width: "100%", padding: "0.5rem 0.625rem", fontFamily: "var(--font-body)", fontSize: "var(--text-body-sm)", color: "var(--color-ink)", backgroundColor: "var(--color-paper)", border: "1px solid var(--color-ink-faint)", borderRadius: "var(--radius-md)", outline: "none" }} onFocus={(e) => { e.target.style.borderColor = "var(--color-amber)"; }} onBlur={(e) => { e.target.style.borderColor = "var(--color-ink-faint)"; }} />
      </div>
      <div>
        <label htmlFor="prof-base-latex" style={{ display: "block", fontFamily: "var(--font-body)", fontSize: "var(--text-body-xs)", fontWeight: 600, color: "var(--color-ink-light)", textTransform: "uppercase", letterSpacing: "0.07em", marginBottom: "0.3rem" }}>LaTeX source</label>
        <textarea id="prof-base-latex" value={latex} onChange={(e) => setLatex(e.target.value)} disabled={saving} rows={5} spellCheck={false} placeholder={"\\documentclass{article}\n\\begin{document}\n% paste your .tex here\n\\end{document}"} style={{ width: "100%", padding: "0.5rem 0.625rem", fontFamily: '"Courier New", Courier, monospace', fontSize: "0.7rem", lineHeight: 1.55, color: "var(--color-ink)", backgroundColor: "var(--color-paper)", border: "1px solid var(--color-ink-faint)", borderRadius: "var(--radius-md)", outline: "none", resize: "vertical" }} onFocus={(e) => { e.target.style.borderColor = "var(--color-amber)"; }} onBlur={(e) => { e.target.style.borderColor = "var(--color-ink-faint)"; }} />
      </div>
      {error && <ErrorBanner message={error} />}
      <div style={{ display: "flex", gap: "0.5rem" }}>
        <button type="submit" disabled={saving} style={{ padding: "0.5rem 1.25rem", backgroundColor: saving ? "var(--color-ink-faint)" : "var(--color-amber)", color: saving ? "var(--color-paper)" : "var(--color-ink)", fontFamily: "var(--font-body)", fontSize: "var(--text-body-sm)", fontWeight: 500, borderRadius: "var(--radius-md)", border: "none", cursor: saving ? "not-allowed" : "pointer" }}>{saving ? "Saving…" : "Save"}</button>
        <button type="button" onClick={() => { setOpen(false); setError(null); }} disabled={saving} style={{ padding: "0.5rem 1rem", backgroundColor: "transparent", color: "var(--color-ink-light)", fontFamily: "var(--font-body)", fontSize: "var(--text-body-sm)", borderRadius: "var(--radius-md)", border: "1px solid var(--color-ink-faint)", cursor: "pointer" }}>Cancel</button>
      </div>
    </form>
  );
}

export function ProfileClient() {
  const [baseResumes, setBaseResumes] = useState<BaseResumeRow[]>([]);
  const [basesLoading, setBasesLoading] = useState(true);
  const [basesError, setBasesError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const fetchedRef = useRef(false);

  useEffect(() => {
    if (fetchedRef.current) return;
    fetchedRef.current = true;
    fetch("/api/base-resumes")
      .then((r) => r.json())
      .then((data: BaseResumeListResponse) => {
        if (!data.ok) { setBasesError(data.error); return; }
        setBaseResumes(data.baseResumes);
      })
      .catch(() => setBasesError("Could not load base resumes."))
      .finally(() => setBasesLoading(false));
  }, []);

  const handleBaseAdded = useCallback((row: BaseResumeRow) => {
    setBaseResumes((prev) => [...prev, row]);
  }, []);

  const handleBaseDeleted = useCallback((id: string) => {
    setBaseResumes((prev) => prev.filter((r) => r.id !== id));
  }, []);

  const handleSignOut = useCallback(async () => {
    setSigningOut(true);
    try {
      const supabase = createSupabaseBrowserClient();
      await supabase.auth.signOut();
      window.location.href = "/sign-in";
    } catch {
      setSigningOut(false);
    }
  }, []);

  const atLimit = baseResumes.length >= MAX_BASE_RESUMES;

  return (
    <main
      id="main-content"
      style={{
        flex: 1,
        padding: "2.5rem 3rem",
        maxWidth: "44rem",
        margin: "0 auto",
        width: "100%",
        display: "flex",
        flexDirection: "column",
        gap: "2.5rem",
      }}
    >
      <div>
        <h1 style={{ fontFamily: "var(--font-display)", fontSize: "var(--text-display-md)", color: "var(--color-ink)", margin: "0 0 0.375rem", fontWeight: 400, letterSpacing: "-0.02em" }}>
          Profile
        </h1>
        <p style={{ fontFamily: "var(--font-body)", fontSize: "var(--text-body-md)", color: "var(--color-ink-light)", margin: 0, lineHeight: 1.5 }}>
          Manage your base resumes and account.
        </p>
      </div>

      {/* Base resumes */}
      <section aria-labelledby="profile-bases-heading">
        <h2 id="profile-bases-heading" style={{ fontFamily: "var(--font-display)", fontSize: "var(--text-display-sm)", color: "var(--color-ink)", margin: "0 0 1rem", fontWeight: 400, letterSpacing: "-0.01em" }}>
          Base resumes
          <span style={{ fontFamily: "var(--font-body)", fontSize: "var(--text-body-xs)", fontWeight: 600, color: "var(--color-ink-light)", textTransform: "uppercase", letterSpacing: "0.07em", marginLeft: "0.75rem" }}>
            {baseResumes.length} / {MAX_BASE_RESUMES}
          </span>
        </h2>

        {basesLoading ? (
          <div aria-busy="true" aria-label="Loading base resumes" style={{ fontFamily: "var(--font-body)", fontSize: "var(--text-body-sm)", color: "var(--color-ink-light)" }}>Loading&hellip;</div>
        ) : basesError ? (
          <ErrorBanner message={basesError} />
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "0.625rem" }}>
            {baseResumes.length === 0 && (
              <p style={{ fontFamily: "var(--font-body)", fontSize: "var(--text-body-sm)", color: "var(--color-ink-light)", margin: "0 0 0.5rem" }}>
                No base resumes saved. Add one below.
              </p>
            )}
            {baseResumes.map((row) => (
              <BaseResumeRow_ key={row.id} row={row} onDelete={handleBaseDeleted} />
            ))}
            <AddForm onAdded={handleBaseAdded} atLimit={atLimit} />
          </div>
        )}
      </section>

      <hr style={{ border: "none", borderTop: "1px solid var(--color-paper-dark)", margin: 0 }} />

      {/* Account */}
      <section aria-labelledby="account-heading">
        <h2 id="account-heading" style={{ fontFamily: "var(--font-display)", fontSize: "var(--text-display-sm)", color: "var(--color-ink)", margin: "0 0 1rem", fontWeight: 400, letterSpacing: "-0.01em" }}>
          Account
        </h2>
        <button
          type="button"
          onClick={handleSignOut}
          disabled={signingOut}
          style={{
            padding: "0.5rem 1.25rem",
            backgroundColor: "transparent",
            color: signingOut ? "var(--color-ink-faint)" : "var(--color-ink-light)",
            fontFamily: "var(--font-body)",
            fontSize: "var(--text-body-sm)",
            borderRadius: "var(--radius-md)",
            border: "1px solid var(--color-ink-faint)",
            cursor: signingOut ? "not-allowed" : "pointer",
            transition: "color 0.12s, border-color 0.12s",
          }}
          onMouseEnter={(e) => { if (!signingOut) { e.currentTarget.style.color = "var(--color-ink)"; e.currentTarget.style.borderColor = "var(--color-ink-light)"; } }}
          onMouseLeave={(e) => { e.currentTarget.style.color = "var(--color-ink-light)"; e.currentTarget.style.borderColor = "var(--color-ink-faint)"; }}
        >
          {signingOut ? "Signing out…" : "Sign out"}
        </button>
      </section>
    </main>
  );
}
