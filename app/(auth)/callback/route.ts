/**
 * app/(auth)/callback/route.ts — Supabase Auth PKCE code exchange.
 *
 * Used by the OAuth sign-in flow (deferred — see PLAN §8.7): the provider
 * redirects the browser here with a one-time `code` parameter, which we
 * exchange for a session, set the session cookies via the @supabase/ssr
 * server client, then redirect the user into the app.
 *
 * NOTE: the email + password / verification-code flow does NOT use this route
 * (the browser client sets the session cookies directly); it is kept for the
 * OAuth providers that land last in the §8.7 sequence.
 *
 * This is a route handler (not a page) so it runs server-side only.
 * The `code` is ephemeral and single-use; it is never logged.
 */

import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Only allow app-relative redirect targets. Rejects absolute URLs and
 * protocol-relative (`//host`) values so a crafted `?next=` cannot turn the
 * callback into an open redirect. Falls back to the dashboard.
 */
function safeNext(raw: string | null): string {
  if (raw && raw.startsWith("/") && !raw.startsWith("//")) return raw;
  return "/dashboard";
}

export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  // Where to land after a successful exchange (dashboard by default).
  const next = safeNext(searchParams.get("next"));

  if (!code) {
    // No code means something went wrong upstream (e.g. user denied OAuth).
    // Redirect to sign-in with an error indicator the frontend can display.
    const signInUrl = new URL("/sign-in", origin);
    signInUrl.searchParams.set("error", "auth_callback_missing_code");
    return NextResponse.redirect(signInUrl);
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.exchangeCodeForSession(code);

  if (error) {
    // Do not expose the raw error message in a URL — log only the code.
    console.error("[auth/callback] code exchange failed:", error.status);
    const signInUrl = new URL("/sign-in", origin);
    signInUrl.searchParams.set("error", "auth_callback_exchange_failed");
    return NextResponse.redirect(signInUrl);
  }

  // Successful exchange — redirect into the app.
  // Use 303 (See Other) so the browser issues a GET to the next URL.
  const redirectUrl = new URL(next, origin);
  return NextResponse.redirect(redirectUrl, { status: 303 });
}
