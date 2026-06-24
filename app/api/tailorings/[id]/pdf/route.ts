/**
 * app/api/tailorings/[id]/pdf/route.ts — GET /api/tailorings/:id/pdf
 *
 * Returns a short-lived (60 s) signed Supabase Storage URL for the compiled
 * PDF associated with a past tailoring the authenticated user owns.
 *
 * ## Why a signed URL rather than streaming bytes
 *
 * 1. The PDF is already persisted in Supabase Storage (private `pdfs` bucket).
 *    Streaming it through Vercel would consume serverless compute and add
 *    latency for a binary blob that the Storage CDN can serve directly.
 * 2. A signed URL lets the browser open/download the PDF directly from the
 *    CDN — faster, zero additional API-server bandwidth.
 * 3. The API response stays tiny: just a short URL string in JSON.
 * 4. Short TTL (60 s) limits exposure — if the URL were accidentally logged
 *    by the client, it expires quickly. The client requests a fresh URL each
 *    time the user opens a tailoring.
 *
 * ## RLS / ownership
 *
 * `getTailoringPdfPath` queries `tailorings` with both `id` and `user_id`
 * filters under the anon (RLS-enforced) client. If the row does not exist or
 * belongs to another user, the function returns `{ pdf_path: null }` and this
 * route returns 404 — the caller cannot distinguish "not found" from
 * "wrong user", which is the correct information-hiding behaviour.
 *
 * ## Privacy invariants (CLAUDE.md — enforced here)
 *
 * - The `:id` param is an opaque UUID — not resume content.
 * - `pdf_path` (the storage object key) is used server-side only to call
 *   createSignedUrl; it is never echoed in a response body or URL param.
 * - No latex or JD content appears anywhere in this flow.
 * - Only error codes/categories are logged.
 *
 * @module app/api/tailorings/[id]/pdf/route
 */

import { NextRequest, NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getTailoringPdfPath } from "@/lib/db/tailorings";
import type { TailoringPdfResponse } from "@/lib/types";

/** Signed URL lifetime in seconds. 60 s is long enough for the UI to open
 *  the browser's download/viewer but short enough to limit accidental exposure. */
const SIGNED_URL_TTL_SECONDS = 60;

/** The Supabase Storage bucket that holds compiled PDFs (set in the M7 migration). */
const PDF_BUCKET = "pdfs";

export async function GET(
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
        { ok: false, error: "Authentication required." } satisfies TailoringPdfResponse,
        { status: 401 },
      );
    }
    userId = user.id;
  } catch {
    return NextResponse.json(
      { ok: false, error: "Authentication service unavailable." } satisfies TailoringPdfResponse,
      { status: 503 },
    );
  }

  // -------------------------------------------------------------------------
  // Step 2: Extract and validate the id param
  // -------------------------------------------------------------------------

  const { id } = await params;

  if (!id || typeof id !== "string" || id.trim().length === 0) {
    return NextResponse.json(
      { ok: false, error: "Tailoring id is required." } satisfies TailoringPdfResponse,
      { status: 400 },
    );
  }

  // -------------------------------------------------------------------------
  // Step 3: Load the pdf_path, confirming ownership (RLS + user_id filter)
  // -------------------------------------------------------------------------

  const pathResult = await getTailoringPdfPath(supabaseClient, id.trim(), userId);

  if (!pathResult.ok) {
    console.error("[tailorings/[id]/pdf] getTailoringPdfPath failed: db_error");
    return NextResponse.json(
      { ok: false, error: "Failed to retrieve tailoring. Please try again." } satisfies TailoringPdfResponse,
      { status: 500 },
    );
  }

  if (pathResult.pdf_path === null) {
    // Tailoring not found or belongs to another user — return 404.
    return NextResponse.json(
      { ok: false, error: "Tailoring not found." } satisfies TailoringPdfResponse,
      { status: 404 },
    );
  }

  // -------------------------------------------------------------------------
  // Step 4: Generate a short-lived signed URL for the PDF object
  //
  // `pdf_path` is an opaque storage object key (e.g. "{user_id}/{id}.pdf").
  // It is used only here, server-side, to call createSignedUrl.
  // The path is never echoed in any response body or URL query string.
  // -------------------------------------------------------------------------

  const { data: signedData, error: signedError } = await supabaseClient.storage
    .from(PDF_BUCKET)
    .createSignedUrl(pathResult.pdf_path, SIGNED_URL_TTL_SECONDS);

  if (signedError || !signedData?.signedUrl) {
    // Log the category only — no storage path, no object key, no resume content.
    console.error("[tailorings/[id]/pdf] createSignedUrl failed: storage_error");
    return NextResponse.json(
      { ok: false, error: "Failed to generate PDF link. Please try again." } satisfies TailoringPdfResponse,
      { status: 500 },
    );
  }

  return NextResponse.json(
    { ok: true, url: signedData.signedUrl } satisfies TailoringPdfResponse,
    { status: 200 },
  );
}
