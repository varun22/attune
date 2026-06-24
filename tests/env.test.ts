/**
 * tests/env.test.ts — M1 verification gate: "env schema rejects missing vars".
 *
 * Imports serverSchema, publicSchema, and parseEnv from the SHIPPED module
 * lib/env.schemas.ts — the same code that lib/env.ts and lib/env.public.ts use
 * internally. No inline duplicates. This proves the real schemas reject bad
 * inputs, not a test-only copy.
 *
 * lib/env.schemas.ts is side-effect-free (no eager process.env parse), so
 * importing from it in a test environment with no real env vars is safe.
 *
 * Note: Zod v4 uses `.issues` (not `.errors`) on the ZodError object.
 */

import { describe, it, expect } from "vitest";
import { serverSchema, publicSchema, parseEnv } from "@/lib/env.schemas";

// ---------------------------------------------------------------------------
// Fixture data
// ---------------------------------------------------------------------------

const VALID_SERVER_ENV = {
  GEMINI_API_KEY: "key-abc",
  SUPABASE_SERVICE_ROLE_KEY: "svc-key",
  COMPILE_SERVICE_URL: "https://compile.example.com",
  COMPILE_SERVICE_TOKEN: "tok-xyz",
};

const VALID_PUBLIC_ENV = {
  NEXT_PUBLIC_SUPABASE_URL: "https://project.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-key",
};

// ---------------------------------------------------------------------------
// Server schema tests
// ---------------------------------------------------------------------------

describe("serverSchema (shipped schema from lib/env.schemas.ts)", () => {
  it("accepts a fully populated env", () => {
    expect(() => serverSchema.parse(VALID_SERVER_ENV)).not.toThrow();
  });

  it("rejects a missing GEMINI_API_KEY", () => {
    const env = { ...VALID_SERVER_ENV, GEMINI_API_KEY: undefined };
    const result = serverSchema.safeParse(env);
    expect(result.success).toBe(false);
    if (!result.success) {
      const paths = result.error.issues.map((issue) => issue.path[0]);
      expect(paths).toContain("GEMINI_API_KEY");
    }
  });

  it("rejects a missing SUPABASE_SERVICE_ROLE_KEY", () => {
    const env = { ...VALID_SERVER_ENV, SUPABASE_SERVICE_ROLE_KEY: undefined };
    const result = serverSchema.safeParse(env);
    expect(result.success).toBe(false);
    if (!result.success) {
      const paths = result.error.issues.map((issue) => issue.path[0]);
      expect(paths).toContain("SUPABASE_SERVICE_ROLE_KEY");
    }
  });

  it("rejects a missing COMPILE_SERVICE_URL", () => {
    const env = { ...VALID_SERVER_ENV, COMPILE_SERVICE_URL: undefined };
    const result = serverSchema.safeParse(env);
    expect(result.success).toBe(false);
    if (!result.success) {
      const paths = result.error.issues.map((issue) => issue.path[0]);
      expect(paths).toContain("COMPILE_SERVICE_URL");
    }
  });

  it("rejects an invalid (non-URL) COMPILE_SERVICE_URL", () => {
    const env = { ...VALID_SERVER_ENV, COMPILE_SERVICE_URL: "not-a-url" };
    const result = serverSchema.safeParse(env);
    expect(result.success).toBe(false);
    if (!result.success) {
      const paths = result.error.issues.map((issue) => issue.path[0]);
      expect(paths).toContain("COMPILE_SERVICE_URL");
    }
  });

  it("rejects a missing COMPILE_SERVICE_TOKEN", () => {
    const env = { ...VALID_SERVER_ENV, COMPILE_SERVICE_TOKEN: undefined };
    const result = serverSchema.safeParse(env);
    expect(result.success).toBe(false);
    if (!result.success) {
      const paths = result.error.issues.map((issue) => issue.path[0]);
      expect(paths).toContain("COMPILE_SERVICE_TOKEN");
    }
  });

  it("rejects an empty string GEMINI_API_KEY", () => {
    const env = { ...VALID_SERVER_ENV, GEMINI_API_KEY: "" };
    const result = serverSchema.safeParse(env);
    expect(result.success).toBe(false);
  });

  it("shipped serverSchema rejects a missing var (real schema import proof)", () => {
    // This assertion is the gate integrity proof: we imported the actual
    // serverSchema from lib/env.schemas.ts (not a local copy), and it rejects
    // a missing required key as expected.
    const env: Record<string, string | undefined> = {
      ...VALID_SERVER_ENV,
      GEMINI_API_KEY: undefined,
    };
    const result = serverSchema.safeParse(env);
    expect(result.success).toBe(false);
    if (!result.success) {
      const paths = result.error.issues.map((issue) => issue.path[0]);
      expect(paths).toContain("GEMINI_API_KEY");
    }
  });
});

// ---------------------------------------------------------------------------
// Public schema tests
// ---------------------------------------------------------------------------

describe("publicSchema (shipped schema from lib/env.schemas.ts)", () => {
  it("accepts a fully populated env", () => {
    expect(() => publicSchema.parse(VALID_PUBLIC_ENV)).not.toThrow();
  });

  it("rejects a missing NEXT_PUBLIC_SUPABASE_URL", () => {
    const env = { ...VALID_PUBLIC_ENV, NEXT_PUBLIC_SUPABASE_URL: undefined };
    const result = publicSchema.safeParse(env);
    expect(result.success).toBe(false);
    if (!result.success) {
      const paths = result.error.issues.map((issue) => issue.path[0]);
      expect(paths).toContain("NEXT_PUBLIC_SUPABASE_URL");
    }
  });

  it("rejects an invalid (non-URL) NEXT_PUBLIC_SUPABASE_URL", () => {
    const env = { ...VALID_PUBLIC_ENV, NEXT_PUBLIC_SUPABASE_URL: "not-a-url" };
    const result = publicSchema.safeParse(env);
    expect(result.success).toBe(false);
    if (!result.success) {
      const paths = result.error.issues.map((issue) => issue.path[0]);
      expect(paths).toContain("NEXT_PUBLIC_SUPABASE_URL");
    }
  });

  it("rejects a missing NEXT_PUBLIC_SUPABASE_ANON_KEY", () => {
    const env = {
      ...VALID_PUBLIC_ENV,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: undefined,
    };
    const result = publicSchema.safeParse(env);
    expect(result.success).toBe(false);
    if (!result.success) {
      const paths = result.error.issues.map((issue) => issue.path[0]);
      expect(paths).toContain("NEXT_PUBLIC_SUPABASE_ANON_KEY");
    }
  });
});

// ---------------------------------------------------------------------------
// parseEnv throw behaviour (shipped function from lib/env.schemas.ts)
// ---------------------------------------------------------------------------

describe("parseEnv throw behaviour (shipped function from lib/env.schemas.ts)", () => {
  it("throws with a message naming the missing variable", () => {
    const badEnv = { ...VALID_SERVER_ENV, GEMINI_API_KEY: undefined };
    expect(() => parseEnv(serverSchema, badEnv, "server")).toThrow(
      "GEMINI_API_KEY",
    );
  });

  it("throw message contains [ResuTailor] prefix", () => {
    const badEnv = { ...VALID_SERVER_ENV, COMPILE_SERVICE_URL: "bad" };
    expect(() => parseEnv(serverSchema, badEnv, "server")).toThrow(
      "[ResuTailor]",
    );
  });

  it("throw message mentions .env.example", () => {
    const badEnv = { ...VALID_PUBLIC_ENV, NEXT_PUBLIC_SUPABASE_ANON_KEY: "" };
    expect(() => parseEnv(publicSchema, badEnv, "public")).toThrow(
      ".env.example",
    );
  });
});
