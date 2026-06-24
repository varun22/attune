/**
 * lib/supabase/client.ts — Supabase browser client.
 *
 * Uses @supabase/ssr createBrowserClient so the same auth session is shared
 * with the server client (both read from the same cookie storage).
 *
 * Uses ONLY public env vars — safe to import from "use client" files.
 * Do NOT import lib/env.ts serverEnv from this file or any client component.
 */

import { createBrowserClient } from "@supabase/ssr";
import { publicEnv } from "@/lib/env.public";

/**
 * createSupabaseBrowserClient — singleton browser client.
 * Call at the top of a client component or a custom hook; the underlying
 * createBrowserClient already de-duplicates the instance.
 */
export function createSupabaseBrowserClient() {
  return createBrowserClient(
    publicEnv.NEXT_PUBLIC_SUPABASE_URL,
    publicEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  );
}
