/**
 * lib/supabase/server.ts — Supabase client for server-side use.
 *
 * Uses @supabase/ssr createServerClient with Next.js cookie storage.
 * Always reads secrets through lib/env.ts so the zod gate fires on boot.
 *
 * For most API routes and server components that act on behalf of the
 * authenticated user, prefer the anon key (RLS enforces row-level isolation).
 * For admin/service operations (e.g. inserting rows in migrations), use
 * createServiceClient() which bypasses RLS — call it only where documented.
 *
 * Import this file only from server code. It references serverEnv which
 * contains secrets that must never reach the client bundle.
 */

import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { serverEnv, publicEnv } from "@/lib/env";

/**
 * createSupabaseServerClient — anon key, reads/writes session cookies.
 * Call once per request; do NOT cache across requests.
 */
export async function createSupabaseServerClient() {
  const cookieStore = await cookies();

  return createServerClient(
    publicEnv.NEXT_PUBLIC_SUPABASE_URL,
    publicEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options),
            );
          } catch {
            // setAll is called from Server Components where cookies are
            // read-only. The middleware handles the actual session refresh,
            // so this catch is safe — the session will be valid on the next
            // request anyway.
          }
        },
      },
    },
  );
}

/**
 * createSupabaseServiceClient — service role key, bypasses RLS.
 * Use ONLY for privileged server-side operations (e.g. admin tasks).
 * Never expose the result or its token to the client.
 */
export function createSupabaseServiceClient() {
  // Service role clients are stateless — no cookie storage needed.
  return createServerClient(
    publicEnv.NEXT_PUBLIC_SUPABASE_URL,
    serverEnv.SUPABASE_SERVICE_ROLE_KEY,
    {
      cookies: {
        getAll() {
          return [];
        },
        setAll() {
          // no-op: service client doesn't manage session cookies
        },
      },
    },
  );
}
