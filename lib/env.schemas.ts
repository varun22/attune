/**
 * lib/env.schemas.ts — Pure Zod schema definitions and the parseEnv helper.
 *
 * This module is intentionally side-effect-free (no module-level process.env
 * reads, no eager parses). It exists so tests and other modules can import the
 * REAL shipped schemas without triggering any env validation at import time.
 *
 * lib/env.public.ts  — imports from here, adds the eager publicEnv parse.
 * lib/env.ts         — imports from here + env.public, adds eager serverEnv parse.
 * tests/env.test.ts  — imports from here directly (no side effects, no throws).
 */

import { z } from "zod";

// ---------------------------------------------------------------------------
// Public schema — NEXT_PUBLIC_ vars, browser-safe.
// ---------------------------------------------------------------------------

export const publicSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z
    .string()
    .url("NEXT_PUBLIC_SUPABASE_URL must be a valid URL"),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z
    .string()
    .min(1, "NEXT_PUBLIC_SUPABASE_ANON_KEY is required"),
});

// ---------------------------------------------------------------------------
// Server-only schema — secrets, never NEXT_PUBLIC_.
// ---------------------------------------------------------------------------

export const serverSchema = z.object({
  GEMINI_API_KEY: z.string().min(1, "GEMINI_API_KEY is required"),
  SUPABASE_SERVICE_ROLE_KEY: z
    .string()
    .min(1, "SUPABASE_SERVICE_ROLE_KEY is required"),
  COMPILE_SERVICE_URL: z
    .string()
    .url("COMPILE_SERVICE_URL must be a valid URL"),
  COMPILE_SERVICE_TOKEN: z
    .string()
    .min(1, "COMPILE_SERVICE_TOKEN is required"),
});

// ---------------------------------------------------------------------------
// Pure parse helper — throws a descriptive [ResuTailor]-prefixed error on
// validation failure, naming the missing variable and referencing .env.example.
// ---------------------------------------------------------------------------

export function parseEnv<T extends z.ZodTypeAny>(
  schema: T,
  source: Record<string, string | undefined>,
  label: string,
): z.infer<T> {
  const result = schema.safeParse(source);
  if (!result.success) {
    const messages = result.error.issues
      .map((issue) => `  ${issue.path.join(".")}: ${issue.message}`)
      .join("\n");
    throw new Error(
      `[ResuTailor] ${label} env validation failed:\n${messages}\n` +
        `Check .env.example for the required variable names.`,
    );
  }
  return result.data as z.infer<T>;
}
