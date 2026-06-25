/**
 * lib/env.public.ts — Parsed public (browser-safe) environment variables.
 *
 * Safe to import from "use client" files and browser-side code. Contains ONLY
 * NEXT_PUBLIC_ vars — no server-only secret names, no serverEnv, no lib/env.ts
 * import. Pulling this into the client bundle is safe by design.
 *
 * Schema definitions and parseEnv live in lib/env.schemas.ts (side-effect-free).
 * This module adds the single eager module-load parse and exports publicEnv.
 *
 * "use client" files: import publicEnv from "@/lib/env.public".
 * Server files:       may import from "@/lib/env" (which re-exports publicEnv).
 */

export { publicSchema, parseEnv } from "@/lib/env.schemas";
import { publicSchema, parseEnv } from "@/lib/env.schemas";

// ---------------------------------------------------------------------------
// Parsed export — runs at module load; throws on missing/malformed vars.
//
// IMPORTANT: each NEXT_PUBLIC_ var is read as a *direct, literal* member access
// (process.env.NEXT_PUBLIC_X) so Next.js/webpack statically inlines the value
// into the browser bundle. Passing the whole `process.env` object here would
// leave these `undefined` in the client (webpack does not materialize a full
// process.env object for the browser), reintroducing the env-validation crash.
// ---------------------------------------------------------------------------

export const publicEnv = parseEnv(
  publicSchema,
  {
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  },
  "public",
);
