/**
 * middleware.ts — Next.js middleware for Supabase session refresh.
 *
 * @supabase/ssr requires the middleware to call supabase.auth.getUser() on
 * every matched request so it can transparently rotate the access token when
 * it's about to expire. Without this, server components that rely on the
 * session will see stale/expired auth and fail.
 *
 * The middleware also redirects unauthenticated requests to protected routes
 * to the sign-in page. Public routes (sign-in, auth callback, static assets)
 * are excluded from the matcher.
 */

import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { publicEnv } from "@/lib/env";

export async function middleware(request: NextRequest) {
  let supabaseResponse = NextResponse.next({
    request,
  });

  const supabase = createServerClient(
    publicEnv.NEXT_PUBLIC_SUPABASE_URL,
    publicEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          // Write cookies back to both the outgoing request and the response
          // so the session is available to route handlers and to the browser.
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value),
          );
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  // IMPORTANT: Do not run arbitrary code between createServerClient and
  // getUser(). A stale session between these two calls is the most common
  // source of intermittent auth bugs with @supabase/ssr.
  const {
    data: { user },
  } = await supabase.auth.getUser();

  // Redirect unauthenticated users away from protected app routes.
  // The sign-in page, auth callback, and public landing are always public.
  const { pathname } = request.nextUrl;
  const isPublicPath =
    pathname === "/" ||
    pathname.startsWith("/sign-in") ||
    // The auth callback lives at app/(auth)/callback/route.ts; the (auth) route
    // group is stripped from the URL, so the real path is /callback (NOT
    // /auth/callback). It must be public so the OAuth/magic-link code exchange
    // runs before any auth gate — otherwise the unauthenticated callback is
    // bounced to /sign-in and the session is never established.
    pathname.startsWith("/callback") ||
    pathname.startsWith("/_next") ||
    pathname.startsWith("/favicon");

  if (!user && !isPublicPath) {
    // DEV-ONLY BYPASS — skips the sign-in redirect so protected routes
    // (e.g. /tailor) can be previewed before the auth UI lands in M5/M7.
    //
    // Active ONLY when BOTH conditions hold simultaneously:
    //   1. process.env.NODE_ENV === "development"  (hard-coded guard — a
    //      production Next.js build sets NODE_ENV to "production" at build
    //      time, making this branch statically dead in the prod bundle), AND
    //   2. DEV_PREVIEW_NO_AUTH === "true" in .env.local (the opt-in flag).
    //
    // getUser() above still runs — session refresh is unchanged. Only the
    // redirect is conditionally skipped.
    //
    // IMPORTANT: this must NEVER gate-bypass in production. The NODE_ENV check
    // is the structural guarantee; do not remove it or rely solely on the flag.
    const devBypass =
      process.env.NODE_ENV === "development" &&
      process.env.DEV_PREVIEW_NO_AUTH === "true";

    if (!devBypass) {
      const signInUrl = request.nextUrl.clone();
      signInUrl.pathname = "/sign-in";
      return NextResponse.redirect(signInUrl);
    }
  }

  // Return supabaseResponse (not a plain NextResponse.next()) so that cookie
  // mutations from setAll() are preserved on the outbound response.
  return supabaseResponse;
}

export const config = {
  matcher: [
    /*
     * Match all request paths except:
     * - _next/static (static files)
     * - _next/image (Next.js image optimization)
     * - favicon.ico
     * - Files with extensions (images, fonts, etc.)
     */
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|woff|woff2|ttf|eot)$).*)",
  ],
};
