/**
 * app/api/base-resumes/route.ts — POST /api/base-resumes
 *
 * Saves a new base resume (LaTeX source + name) to the `base_resumes` table.
 *
 * ## Limit enforcement
 *
 * A user may store at most 5 base resumes (MAX_BASE_RESUMES = 5). This is
 * enforced at the API layer in `insertBaseResume` (lib/db/tailorings.ts), which
 * calls `countBaseResumes` before attempting the insert and returns a typed
 * `limit_exceeded` error. The DB trigger is a second-layer backstop.
 *
 * ## Privacy invariants (CLAUDE.md — enforced here)
 *
 * - `latex` content is NEVER written to logs, response error messages, or
 *   query strings. Only lengths and error codes are logged.
 * - `name` is user-controlled display text (shown in history UI); it is
 *   included in success responses but not in error messages.
 *
 * @module app/api/base-resumes/route
 */

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { insertBaseResume, MAX_BASE_RESUMES } from "@/lib/db/tailorings";
import type { BaseResumeApiResponse } from "@/lib/types";

// ---------------------------------------------------------------------------
// Input validation schema
// ---------------------------------------------------------------------------

/**
 * MAX_LATEX_CHARS — same ceiling as the tailor route; a base resume LaTeX
 * source should be at most 200 KB.
 */
const MAX_LATEX_CHARS = 200_000;

const requestSchema = z.object({
  name: z
    .string()
    .min(1, "name is required")
    .max(120, "name must be at most 120 characters"),
  latex: z
    .string()
    .min(1, "latex is required")
    .max(MAX_LATEX_CHARS, `latex must be at most ${MAX_LATEX_CHARS} characters`),
});

// ---------------------------------------------------------------------------
// POST handler
// ---------------------------------------------------------------------------

export async function POST(request: NextRequest): Promise<NextResponse> {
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
        { ok: false, error: "Authentication required." } satisfies BaseResumeApiResponse,
        { status: 401 },
      );
    }
    userId = user.id;
  } catch {
    return NextResponse.json(
      { ok: false, error: "Authentication service unavailable." } satisfies BaseResumeApiResponse,
      { status: 503 },
    );
  }

  // -------------------------------------------------------------------------
  // Step 2: Parse and validate the request body
  // -------------------------------------------------------------------------

  let name: string;
  let latex: string;

  try {
    const raw: unknown = await request.json();
    const parsed = requestSchema.safeParse(raw);
    if (!parsed.success) {
      const messages = parsed.error.issues
        .map((i) => i.message)
        .join("; ");
      return NextResponse.json(
        {
          ok: false,
          // Validation messages describe field constraints only — safe to surface.
          error: `Invalid request: ${messages}`,
        } satisfies BaseResumeApiResponse,
        { status: 422 },
      );
    }
    name = parsed.data.name;
    latex = parsed.data.latex;
  } catch {
    return NextResponse.json(
      {
        ok: false,
        error: "Request body must be valid JSON with name and latex fields.",
      } satisfies BaseResumeApiResponse,
      { status: 400 },
    );
  }

  // -------------------------------------------------------------------------
  // Step 3: Insert with API-level ≤5 limit check
  // -------------------------------------------------------------------------

  const result = await insertBaseResume(supabaseClient, {
    user_id: userId,
    name,
    latex,
  });

  if (!result.ok) {
    if (result.kind === "limit_exceeded") {
      return NextResponse.json(
        {
          ok: false,
          error: `You can save at most ${MAX_BASE_RESUMES} base resumes. Delete one before adding another.`,
          limitExceeded: true,
        } satisfies BaseResumeApiResponse,
        { status: 409 },
      );
    }

    // count_error or insert_error — DB is unavailable or RLS rejected the insert.
    console.error("[base-resumes] insertBaseResume failed:", result.kind);
    return NextResponse.json(
      {
        ok: false,
        error: "Failed to save base resume. Please try again.",
      } satisfies BaseResumeApiResponse,
      { status: 500 },
    );
  }

  return NextResponse.json(
    { ok: true, id: result.id, name } satisfies BaseResumeApiResponse,
    { status: 201 },
  );
}
