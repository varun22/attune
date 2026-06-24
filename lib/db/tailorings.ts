/**
 * lib/db/tailorings.ts — Data-access layer for the `tailorings` and
 * `base_resumes` tables.
 *
 * All functions in this module use the RLS-enforced anon Supabase client so
 * that users can only ever read/write their own rows. The service-role client
 * is deliberately NOT used here — RLS is the user isolation boundary.
 *
 * ## Privacy invariants (CLAUDE.md — enforced here)
 *
 * - `latex` and `source_latex` are stored server-side but never appear in
 *   log output, query strings, or error messages. Log categories only.
 * - `jd_snippet` is at most 200 characters — a display excerpt, never the
 *   full job description.
 * - `pdf_path` is a storage path, not a URL. The API generates signed URLs
 *   on demand; paths are never embedded in HTTP redirects or query strings.
 *
 * ## Error handling
 *
 * All `{ ok: false; error: string }` returns carry `error.code` (the Postgres
 * or PostgREST error code, e.g. "23503") or a short internal category string
 * (e.g. "no_id_returned"). Raw Postgres `error.message` — which can contain
 * table names, column names, and other schema details — is intentionally NOT
 * forwarded to callers. Callers map these codes to human-readable strings.
 *
 * @module lib/db/tailorings
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type { TailoringRowInsert, TailoringRow, BaseResumeRow, BaseResumeRowInsert } from "@/lib/types";

// ---------------------------------------------------------------------------
// JD snippet helper
// ---------------------------------------------------------------------------

/**
 * toJdSnippet — trim the raw JD to at most 200 characters for storage.
 * Never store the full JD; this is the display excerpt only.
 */
export function toJdSnippet(rawJd: string): string {
  const trimmed = rawJd.trim();
  if (trimmed.length <= 200) return trimmed;
  // Truncate to 197 chars and append 3 ASCII dots so the total stays ≤ 200.
  return trimmed.slice(0, 197) + "...";
}

// ---------------------------------------------------------------------------
// Naming
// ---------------------------------------------------------------------------

/**
 * resolveDisplayName — derive the tailoring display name.
 *
 * When the user supplied a non-blank name (after trim) use it directly.
 * Otherwise default to "Resume N" where N = (per-user existing count) + 1.
 *
 * The count query runs under RLS (anon client), so it only counts the calling
 * user's tailorings — no cross-user leakage.
 *
 * Returns `{ ok: true; name: string }` on success.
 * Returns `{ ok: false; name: string; error: string }` on DB error — the
 * caller should still proceed with the fallback name so persistence can continue.
 * `error` carries `error.code` only, not the raw Postgres message.
 */
export async function resolveDisplayName(
  supabase: SupabaseClient,
  userId: string,
  requestedName: string | undefined,
): Promise<{ ok: boolean; name: string; error?: string }> {
  const candidate = (requestedName ?? "").trim();
  if (candidate.length > 0) {
    return { ok: true, name: candidate };
  }

  // Count existing tailorings for this user to compute N.
  const { count, error } = await supabase
    .from("tailorings")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId);

  if (error) {
    // Degrade: use "Resume 1" as the fallback so naming never blocks the run.
    // Log the error code only — no raw Postgres message content.
    console.error("[db/tailorings] resolveDisplayName count query failed:", error.code);
    return { ok: false, name: "Resume 1", error: error.code ?? "unknown_code" };
  }

  const n = (count ?? 0) + 1;
  return { ok: true, name: `Resume ${n}` };
}

// ---------------------------------------------------------------------------
// Insert a tailoring row
// ---------------------------------------------------------------------------

/**
 * insertTailoring — insert a new row into `tailorings`.
 *
 * Uses the anon client (RLS-enforced). The `user_id` in the row payload must
 * match the authenticated user's id or the insert will be rejected by RLS.
 *
 * Returns the inserted row's `id` on success.
 * On error, `error` carries `error.code` only (not the raw Postgres message).
 */
export async function insertTailoring(
  supabase: SupabaseClient,
  row: TailoringRowInsert,
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const { data, error } = await supabase
    .from("tailorings")
    .insert(row)
    .select("id")
    .single();

  if (error) {
    // Log the Postgres error code only — no row content, no raw message.
    console.error("[db/tailorings] insertTailoring failed:", error.code);
    return { ok: false, error: error.code ?? "insert_failed" };
  }

  if (!data?.id) {
    console.error("[db/tailorings] insertTailoring returned no id");
    return { ok: false, error: "no_id_returned" };
  }

  return { ok: true, id: data.id as string };
}

// ---------------------------------------------------------------------------
// History list
// ---------------------------------------------------------------------------

/**
 * HistoryItem — the shape returned by listTailorings.
 * Excludes `latex` and `source_latex` — those are large and privacy-sensitive.
 */
export type HistoryItem = Pick<
  TailoringRow,
  "id" | "name" | "created_at" | "jd_snippet" | "keywords" | "pdf_path"
>;

/**
 * listTailorings — return the authenticated user's tailorings, newest first.
 *
 * Uses the anon client so RLS restricts the result to the calling user's rows
 * automatically (no explicit user_id filter needed — but we add one defensively).
 *
 * Never returns `latex` or `source_latex`.
 * On error, `error` carries `error.code` only.
 */
export async function listTailorings(
  supabase: SupabaseClient,
  userId: string,
  limit = 50,
): Promise<{ ok: true; tailorings: HistoryItem[] } | { ok: false; error: string }> {
  const { data, error } = await supabase
    .from("tailorings")
    .select("id, name, created_at, jd_snippet, keywords, pdf_path")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error) {
    console.error("[db/tailorings] listTailorings failed:", error.code);
    return { ok: false, error: error.code ?? "query_failed" };
  }

  // Supabase returns `keywords` as parsed JSON (array of strings). Cast to be safe.
  const tailorings: HistoryItem[] = (data ?? []).map((row) => ({
    id: row.id as string,
    name: row.name as string,
    created_at: row.created_at as string,
    jd_snippet: row.jd_snippet as string,
    keywords: (row.keywords as string[]) ?? [],
    pdf_path: row.pdf_path as string,
  }));

  return { ok: true, tailorings };
}

// ---------------------------------------------------------------------------
// Base-resume limit check + insert
// ---------------------------------------------------------------------------

/**
 * MAX_BASE_RESUMES — hard maximum number of base resumes per user.
 * Enforced at the API layer here; also enforced at DB level via trigger so
 * neither race conditions nor direct SQL bypasses can exceed the limit.
 */
export const MAX_BASE_RESUMES = 5;

/**
 * countBaseResumes — return the number of base resumes the user currently has.
 *
 * Callers use this to enforce the ≤5 limit before attempting an insert.
 * On error, `error` carries `error.code` only.
 */
export async function countBaseResumes(
  supabase: SupabaseClient,
  userId: string,
): Promise<{ ok: true; count: number } | { ok: false; error: string }> {
  const { count, error } = await supabase
    .from("base_resumes")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId);

  if (error) {
    console.error("[db/tailorings] countBaseResumes failed:", error.code);
    return { ok: false, error: error.code ?? "count_failed" };
  }

  return { ok: true, count: count ?? 0 };
}

/**
 * insertBaseResume — API-level guarded insert into `base_resumes`.
 *
 * Steps:
 *  1. Count the user's existing base resumes under RLS.
 *  2. If count >= MAX_BASE_RESUMES, return `{ ok: false; kind: "limit_exceeded" }`.
 *     The DB trigger is a second-layer backstop but the API check runs first.
 *  3. Otherwise insert the row and return the new id.
 *
 * Return variants:
 *   `{ ok: true; id: string }` — success.
 *   `{ ok: false; kind: "limit_exceeded"; error: string }` — ≤5 limit reached.
 *   `{ ok: false; kind: "count_error" | "insert_error"; error: string }` — DB error.
 *
 * `error` always carries an error code or short category, never a raw Postgres message.
 */
export async function insertBaseResume(
  supabase: SupabaseClient,
  row: BaseResumeRowInsert,
): Promise<
  | { ok: true; id: string }
  | { ok: false; kind: "limit_exceeded" | "count_error" | "insert_error"; error: string }
> {
  // Step 1: Count existing base resumes for this user.
  const countResult = await countBaseResumes(supabase, row.user_id);
  if (!countResult.ok) {
    return { ok: false, kind: "count_error", error: countResult.error };
  }

  // Step 2: Enforce the ≤5 limit at the API layer.
  if (countResult.count >= MAX_BASE_RESUMES) {
    return {
      ok: false,
      kind: "limit_exceeded",
      error: `limit_exceeded: user already has ${countResult.count} base resumes (max ${MAX_BASE_RESUMES})`,
    };
  }

  // Step 3: Insert the new row.
  const { data, error } = await supabase
    .from("base_resumes")
    .insert(row)
    .select("id")
    .single();

  if (error) {
    console.error("[db/tailorings] insertBaseResume failed:", error.code);
    return { ok: false, kind: "insert_error", error: error.code ?? "insert_failed" };
  }

  if (!data?.id) {
    console.error("[db/tailorings] insertBaseResume returned no id");
    return { ok: false, kind: "insert_error", error: "no_id_returned" };
  }

  return { ok: true, id: data.id as string };
}

// ---------------------------------------------------------------------------
// List base resumes
// ---------------------------------------------------------------------------

/**
 * listBaseResumes — return all base resumes for the authenticated user.
 *
 * Includes the `latex` field because the dashboard needs it both for display
 * and for prefilling the tailor form ("tailor from this base") without a
 * second round-trip. The ≤5 cap keeps the total payload manageable.
 *
 * Uses the anon client so RLS restricts the result to the calling user's rows.
 * A defensive `eq("user_id", userId)` filter is also applied.
 *
 * On error, `error` carries `error.code` only (not the raw Postgres message).
 */
export async function listBaseResumes(
  supabase: SupabaseClient,
  userId: string,
): Promise<{ ok: true; baseResumes: BaseResumeRow[] } | { ok: false; error: string }> {
  const { data, error } = await supabase
    .from("base_resumes")
    .select("id, user_id, name, latex, created_at")
    .eq("user_id", userId)
    .order("created_at", { ascending: false });

  if (error) {
    console.error("[db/tailorings] listBaseResumes failed:", error.code);
    return { ok: false, error: error.code ?? "query_failed" };
  }

  const baseResumes: BaseResumeRow[] = (data ?? []).map((row) => ({
    id: row.id as string,
    user_id: row.user_id as string,
    name: row.name as string,
    latex: row.latex as string,
    created_at: row.created_at as string,
  }));

  return { ok: true, baseResumes };
}

// ---------------------------------------------------------------------------
// Delete a base resume
// ---------------------------------------------------------------------------

/**
 * deleteBaseResume — delete a single base resume owned by the given user.
 *
 * Uses the anon client (RLS-enforced). The explicit `eq("user_id", userId)`
 * filter provides a second isolation layer — a cross-user delete is a no-op
 * at the DB level even if RLS were relaxed. The route then checks whether any
 * row was actually deleted and returns 404 vs 200 honestly.
 *
 * Returns:
 *   `{ ok: true; deleted: true }` — row found and deleted.
 *   `{ ok: true; deleted: false }` — row not found (or owned by another user).
 *   `{ ok: false; error: string }` — DB error; `error` is an error code only.
 */
export async function deleteBaseResume(
  supabase: SupabaseClient,
  id: string,
  userId: string,
): Promise<
  | { ok: true; deleted: boolean }
  | { ok: false; error: string }
> {
  // First, verify ownership under RLS so we can return 404 vs 200 honestly.
  const { data: existing, error: fetchError } = await supabase
    .from("base_resumes")
    .select("id")
    .eq("id", id)
    .eq("user_id", userId)
    .maybeSingle();

  if (fetchError) {
    console.error("[db/tailorings] deleteBaseResume fetch failed:", fetchError.code);
    return { ok: false, error: fetchError.code ?? "fetch_failed" };
  }

  if (!existing) {
    // Row does not exist or belongs to another user — report as not found.
    return { ok: true, deleted: false };
  }

  // Row is confirmed owned — proceed with the delete.
  const { error: deleteError } = await supabase
    .from("base_resumes")
    .delete()
    .eq("id", id)
    .eq("user_id", userId);

  if (deleteError) {
    console.error("[db/tailorings] deleteBaseResume delete failed:", deleteError.code);
    return { ok: false, error: deleteError.code ?? "delete_failed" };
  }

  return { ok: true, deleted: true };
}

// ---------------------------------------------------------------------------
// Fetch a tailoring's pdf_path for PDF signed-URL generation
// ---------------------------------------------------------------------------

/**
 * getTailoringPdfPath — load the `pdf_path` for a single tailoring the user owns.
 *
 * Used by GET /api/tailorings/[id]/pdf to look up the storage path before
 * generating a signed URL. The path itself is never returned in a URL or
 * query string — it is used only server-side to call createSignedUrl.
 *
 * Returns:
 *   `{ ok: true; pdf_path: string }` — ownership confirmed, path available.
 *   `{ ok: true; pdf_path: null }` — row not found or not owned by this user.
 *   `{ ok: false; error: string }` — DB error; `error` is an error code only.
 */
export async function getTailoringPdfPath(
  supabase: SupabaseClient,
  id: string,
  userId: string,
): Promise<
  | { ok: true; pdf_path: string | null }
  | { ok: false; error: string }
> {
  const { data, error } = await supabase
    .from("tailorings")
    .select("pdf_path")
    .eq("id", id)
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    console.error("[db/tailorings] getTailoringPdfPath failed:", error.code);
    return { ok: false, error: error.code ?? "query_failed" };
  }

  if (!data) {
    // Row not found or belongs to another user.
    return { ok: true, pdf_path: null };
  }

  return { ok: true, pdf_path: (data.pdf_path as string | null) ?? null };
}
