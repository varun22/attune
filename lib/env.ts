/**
 * lib/env.ts — Server-side environment variables (server code only).
 *
 * IMPORT RULES:
 *   serverEnv — server code only (route handlers, lib/**, middleware).
 *               Next.js strips non-NEXT_PUBLIC_ vars from the client bundle so
 *               importing this from a "use client" file throws at runtime and is
 *               caught by the M9 bundle audit.
 *
 *   publicEnv — re-exported here for server convenience.
 *               "use client" code MUST import publicEnv from "@/lib/env.public"
 *               so this module (which eagerly parses server secrets) is never
 *               pulled into the client bundle.
 *
 * Schema definitions and parseEnv live in lib/env.schemas.ts (side-effect-free).
 * Tests import from lib/env.schemas.ts directly to avoid the eager parse here.
 */

import { serverSchema, parseEnv } from "@/lib/env.schemas";

// Re-export schemas and helpers so server-side consumers need only one import.
export { serverSchema, publicSchema, parseEnv } from "@/lib/env.schemas";
export { publicEnv } from "@/lib/env.public";

// ---------------------------------------------------------------------------
// Parsed server export — triggers at module load; import only from server code.
// ---------------------------------------------------------------------------

export const serverEnv = parseEnv(serverSchema, process.env, "server");
