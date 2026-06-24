/**
 * app/api/base-resumes/[id]/route.ts — DELETE /api/base-resumes/:id
 *
 * Deletes a single base resume that the authenticated user owns.
 *
 * ## RLS / ownership
 *
 * The anon Supabase client is used throughout (RLS-enforced). The DB function
 * `deleteBaseResume` performs an explicit ownership check (SELECT with
 * user_id filter) before deleting, so:
 *   - A cross-user delete attempt returns 404 (not found / not owned).
 *   - An owned row returns 200 on success.
 *
 * This explicit 404 vs 200 distinction lets the client know whether the row
 * was actually found — a pure RLS-only delete would silently succeed
 * (0 rows affected) and the caller couldn't distinguish "deleted" from
 * "never existed or wrong user".
 *
 * ## Effect on the ≤5 cap
 *
 * A successful delete frees a slot. The POST /api/base-resumes endpoint will
 * subsequently allow a new insert where it would previously have been blocked.
 *
 * ## Privacy invariants (CLAUDE.md — enforced here)
 *
 * - The `id` param in the path is an opaque UUID — not resume content.
 * - No latex content is written to logs, error messages, or responses.
 * - Only error codes/categories are logged.
 *
 * @module app/api/base-resumes/[id]/route
 */

import { NextRequest, NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { deleteBaseResume } from "@/lib/db/tailorings";
import type { BaseResumeDeleteResponse } from "@/lib/types";

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  // -------------------------------------------------------------------------
  // Step 1: Authenticate
  // -------------------------------------------------------------------------

  let userId: string;
  let supabaseClient: Awaited<ReturnType<typeof createSupabaseServerClient>>;

  try {
    supabaseClient = await createSupabaseServerClient();
    const {
      data: { user },
      error,
    } = await supabaseClient.auth.getUser();

    if (error || !user) {
      return NextResponse.json(
        { ok: false, error: "Authentication required." } satisfies BaseResumeDeleteResponse,
        { status: 401 },
      );
    }
    userId = user.id;
  } catch {
    return NextResponse.json(
      { ok: false, error: "Authentication service unavailable." } satisfies BaseResumeDeleteResponse,
      { status: 503 },
    );
  }

  // -------------------------------------------------------------------------
  // Step 2: Extract and validate the id param
  // -------------------------------------------------------------------------

  const { id } = await params;

  if (!id || typeof id !== "string" || id.trim().length === 0) {
    return NextResponse.json(
      { ok: false, error: "Base resume id is required." } satisfies BaseResumeDeleteResponse,
      { status: 400 },
    );
  }

  // -------------------------------------------------------------------------
  // Step 3: Delete with ownership check (RLS + explicit user_id filter)
  // -------------------------------------------------------------------------

  const result = await deleteBaseResume(supabaseClient, id.trim(), userId);

  if (!result.ok) {
    console.error("[base-resumes/[id]] DELETE deleteBaseResume failed: db_error");
    return NextResponse.json(
      { ok: false, error: "Failed to delete base resume. Please try again." } satisfies BaseResumeDeleteResponse,
      { status: 500 },
    );
  }

  if (!result.deleted) {
    // Row not found or belongs to another user — return 404.
    return NextResponse.json(
      { ok: false, error: "Base resume not found." } satisfies BaseResumeDeleteResponse,
      { status: 404 },
    );
  }

  return NextResponse.json(
    { ok: true, id } satisfies BaseResumeDeleteResponse,
    { status: 200 },
  );
}
