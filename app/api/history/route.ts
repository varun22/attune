/**
 * app/api/history/route.ts — GET /api/history
 *
 * Returns the authenticated user's past tailorings, newest first.
 *
 * ## Shape
 *
 * Response matches HistoryApiResponse from lib/types.ts:
 *   { ok: true; tailorings: HistoryItem[] }
 *
 * Each HistoryItem contains: id, name, created_at, jd_snippet, keywords, pdf_path.
 * `latex` and `source_latex` are deliberately excluded — they are large and
 * privacy-sensitive and not needed by the history UI.
 *
 * ## Privacy invariants (CLAUDE.md — enforced here)
 *
 * - No resume or JD content appears in the HTTP response URL, query strings,
 *   or error messages. `pdf_path` is a Supabase Storage path (not a URL);
 *   the frontend requests signed URLs server-side, never embedding paths in
 *   query strings.
 * - Only metadata logged: request method, user-id existence (not value),
 *   and error categories.
 *
 * ## RLS
 *
 * The anon Supabase client is used. RLS on the `tailorings` table ensures the
 * query only returns rows where `user_id = auth.uid()`. A second `eq("user_id")`
 * filter is added defensively.
 *
 * @module app/api/history/route
 */

import { NextRequest, NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { listTailorings } from "@/lib/db/tailorings";
import type { HistoryApiResponse } from "@/lib/types";

export async function GET(_request: NextRequest): Promise<NextResponse> {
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
        { ok: false, error: "Authentication required." } satisfies HistoryApiResponse,
        { status: 401 },
      );
    }
    userId = user.id;
  } catch {
    return NextResponse.json(
      { ok: false, error: "Authentication service unavailable." } satisfies HistoryApiResponse,
      { status: 503 },
    );
  }

  // -------------------------------------------------------------------------
  // Step 2: Fetch tailoring history
  // -------------------------------------------------------------------------

  const result = await listTailorings(supabaseClient, userId);

  if (!result.ok) {
    console.error("[history] listTailorings failed: db_error");
    return NextResponse.json(
      { ok: false, error: "Failed to load history. Please try again." } satisfies HistoryApiResponse,
      { status: 500 },
    );
  }

  return NextResponse.json(
    { ok: true, tailorings: result.tailorings } satisfies HistoryApiResponse,
    { status: 200 },
  );
}
