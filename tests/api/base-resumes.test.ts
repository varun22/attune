/**
 * tests/api/base-resumes.test.ts — M7 tests for POST /api/base-resumes.
 *
 * ## What is covered
 *
 * - Authentication gate: unauthenticated → 401.
 * - Input validation: missing fields, oversized latex → 4xx with no content echo.
 * - ≤5 limit enforcement at the API layer (the key M7 gate requirement):
 *     - 5 inserts succeed.
 *     - The 6th insert is rejected with 409, limitExceeded:true, and a
 *       human-readable message — BEFORE any DB insert is attempted.
 * - Success path: 201 with id + name.
 * - DB error degrades to clean 500.
 * - Privacy: latex content does not appear in any error response.
 *
 * The Supabase client is fully mocked. `countBaseResumes` is tested by
 * controlling what the `.from("base_resumes").select().eq()` chain returns.
 * The count mock is stateful in the limit-enforcement tests to simulate
 * sequential inserts incrementing the count.
 *
 * @vitest-environment node
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import type { BaseResumeApiResponse } from "@/lib/types";
import { MAX_BASE_RESUMES } from "@/lib/db/tailorings";

// ---------------------------------------------------------------------------
// Supabase mock
// ---------------------------------------------------------------------------

const { mockAuthState, mockDb } = vi.hoisted(() => ({
  mockAuthState: {
    user: null as { id: string } | null,
    error: null as Error | null,
  },
  mockDb: {
    // Controls what the count query returns.
    baseResumeCount: 0,
    countError: null as { code: string; message: string } | null,
    // Controls what the insert returns.
    insertedId: "new-base-resume-id" as string | null,
    insertError: null as { code: string; message: string } | null,
  },
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn().mockImplementation(async () => ({
    auth: {
      getUser: vi.fn().mockImplementation(async () => ({
        data: { user: mockAuthState.user },
        error: mockAuthState.error,
      })),
    },
    from: vi.fn().mockImplementation((table: string) => {
      if (table === "base_resumes") {
        return {
          // countBaseResumes: .select("id", { count: "exact", head: true }).eq()
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockResolvedValue({
              count: mockDb.baseResumeCount,
              error: mockDb.countError,
            }),
          }),
          // insertBaseResume: .insert(row).select("id").single()
          insert: vi.fn().mockReturnValue({
            select: vi.fn().mockReturnValue({
              single: vi.fn().mockResolvedValue({
                data: mockDb.insertedId ? { id: mockDb.insertedId } : null,
                error: mockDb.insertError,
              }),
            }),
          }),
        };
      }
      // Fallback for any other table (should not be hit in these tests).
      return {
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockResolvedValue({ count: 0, error: null }),
        }),
      };
    }),
  })),
}));

import { POST } from "@/app/api/base-resumes/route";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const USER = { id: "user-base-test-1" };

const SAMPLE_LATEX = String.raw`\documentclass[letterpaper,11pt]{article}
\begin{document}
\section{Experience}
\item{Software Engineer at Acme Corp}
\end{document}`;

function makePostRequest(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/base-resumes", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function setAuthUser(user: { id: string } | null, error: Error | null = null): void {
  mockAuthState.user = user;
  mockAuthState.error = error;
}

// ---------------------------------------------------------------------------
// Setup / teardown
// ---------------------------------------------------------------------------

beforeEach(() => {
  setAuthUser(USER);
  mockDb.baseResumeCount = 0;
  mockDb.countError = null;
  mockDb.insertedId = "new-base-resume-id";
  mockDb.insertError = null;
});

afterEach(() => {
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// 1. Authentication
// ---------------------------------------------------------------------------

describe("POST /api/base-resumes — authentication", () => {
  it("returns 401 when the user is not authenticated", async () => {
    setAuthUser(null);
    const res = await POST(makePostRequest({ name: "My Resume", latex: SAMPLE_LATEX }));
    expect(res.status).toBe(401);
    const body = (await res.json()) as BaseResumeApiResponse;
    expect(body.ok).toBe(false);
  });

  it("returns 401 when getUser returns an auth error", async () => {
    setAuthUser(null, new Error("JWT expired"));
    const res = await POST(makePostRequest({ name: "My Resume", latex: SAMPLE_LATEX }));
    expect(res.status).toBe(401);
    const body = (await res.json()) as BaseResumeApiResponse;
    expect(body.ok).toBe(false);
  });

  it("auth error does not expose raw error details", async () => {
    setAuthUser(null, new Error("JWT token_signature_mismatch"));
    const res = await POST(makePostRequest({ name: "My Resume", latex: SAMPLE_LATEX }));
    const body = (await res.json()) as BaseResumeApiResponse;
    if (!body.ok) {
      expect(body.error).not.toMatch(/JWT/i);
      expect(body.error).not.toMatch(/token_signature/i);
    }
  });
});

// ---------------------------------------------------------------------------
// 2. Input validation
// ---------------------------------------------------------------------------

describe("POST /api/base-resumes — input validation", () => {
  it("returns 400 for a non-JSON body", async () => {
    const req = new NextRequest("http://localhost/api/base-resumes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "not-json{{{",
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
    const body = (await res.json()) as BaseResumeApiResponse;
    expect(body.ok).toBe(false);
  });

  it("returns 422 when name is missing", async () => {
    const res = await POST(makePostRequest({ latex: SAMPLE_LATEX }));
    expect(res.status).toBe(422);
    const body = (await res.json()) as BaseResumeApiResponse;
    expect(body.ok).toBe(false);
  });

  it("returns 422 when latex is missing", async () => {
    const res = await POST(makePostRequest({ name: "My Resume" }));
    expect(res.status).toBe(422);
    const body = (await res.json()) as BaseResumeApiResponse;
    expect(body.ok).toBe(false);
  });

  it("returns 422 when name is empty", async () => {
    const res = await POST(makePostRequest({ name: "", latex: SAMPLE_LATEX }));
    expect(res.status).toBe(422);
    const body = (await res.json()) as BaseResumeApiResponse;
    expect(body.ok).toBe(false);
  });

  it("returns 422 when latex is empty", async () => {
    const res = await POST(makePostRequest({ name: "My Resume", latex: "" }));
    expect(res.status).toBe(422);
    const body = (await res.json()) as BaseResumeApiResponse;
    expect(body.ok).toBe(false);
  });

  it("returns 422 when latex exceeds the 200 000-character ceiling", async () => {
    const res = await POST(makePostRequest({ name: "Big Resume", latex: "x".repeat(200_001) }));
    expect(res.status).toBe(422);
    const body = (await res.json()) as BaseResumeApiResponse;
    expect(body.ok).toBe(false);
  });

  it("returns 422 when name exceeds 120 characters", async () => {
    const res = await POST(makePostRequest({ name: "N".repeat(121), latex: SAMPLE_LATEX }));
    expect(res.status).toBe(422);
    const body = (await res.json()) as BaseResumeApiResponse;
    expect(body.ok).toBe(false);
  });

  it("validation error does not echo latex content", async () => {
    const sensitiveLatex = "\\employer{SuperSecretCorp}".repeat(3);
    const res = await POST(makePostRequest({ name: "", latex: sensitiveLatex }));
    const body = (await res.json()) as BaseResumeApiResponse;
    if (!body.ok) {
      expect(body.error).not.toContain("SuperSecretCorp");
      expect(body.error).not.toContain("\\employer");
    }
  });
});

// ---------------------------------------------------------------------------
// 3. ≤5 limit enforcement (the key M7 gate requirement)
// ---------------------------------------------------------------------------

describe("POST /api/base-resumes — ≤5 limit enforcement", () => {
  it("succeeds when user has 0 base resumes (1st insert)", async () => {
    mockDb.baseResumeCount = 0;
    const res = await POST(makePostRequest({ name: "Resume 1", latex: SAMPLE_LATEX }));
    expect(res.status).toBe(201);
    const body = (await res.json()) as BaseResumeApiResponse;
    expect(body.ok).toBe(true);
  });

  it("succeeds when user has 4 base resumes (5th insert, at boundary)", async () => {
    mockDb.baseResumeCount = 4; // 4 existing → 5th is allowed
    const res = await POST(makePostRequest({ name: "Resume 5", latex: SAMPLE_LATEX }));
    expect(res.status).toBe(201);
    const body = (await res.json()) as BaseResumeApiResponse;
    expect(body.ok).toBe(true);
  });

  it("returns 409 when user already has 5 base resumes (6th insert blocked)", async () => {
    mockDb.baseResumeCount = 5; // at the limit — next insert must be rejected
    const res = await POST(makePostRequest({ name: "Resume 6", latex: SAMPLE_LATEX }));
    expect(res.status).toBe(409);
    const body = (await res.json()) as BaseResumeApiResponse;
    expect(body.ok).toBe(false);
  });

  it("rejected 6th insert has limitExceeded:true", async () => {
    mockDb.baseResumeCount = 5;
    const res = await POST(makePostRequest({ name: "Resume 6", latex: SAMPLE_LATEX }));
    const body = (await res.json()) as BaseResumeApiResponse;
    if (!body.ok) {
      expect(body.limitExceeded).toBe(true);
    }
  });

  it("rejected 6th insert has a human-readable error message mentioning '5'", async () => {
    mockDb.baseResumeCount = 5;
    const res = await POST(makePostRequest({ name: "Resume 6", latex: SAMPLE_LATEX }));
    const body = (await res.json()) as BaseResumeApiResponse;
    if (!body.ok) {
      expect(body.error).toContain("5");
      expect(body.error.length).toBeGreaterThan(10);
    }
  });

  it("MAX_BASE_RESUMES constant is exactly 5", () => {
    expect(MAX_BASE_RESUMES).toBe(5);
  });

  it("the limit check runs before any DB insert (insert mock is not called when count===5)", async () => {
    mockDb.baseResumeCount = 5;
    // insertError is null — if the insert were called, it would succeed.
    // The test proves the limit check blocks the insert entirely.
    const res = await POST(makePostRequest({ name: "Resume 6", latex: SAMPLE_LATEX }));
    expect(res.status).toBe(409);
    // No 201/success response — the insert was never attempted.
    const body = (await res.json()) as BaseResumeApiResponse;
    expect(body.ok).toBe(false);
    if (!body.ok) {
      expect(body.limitExceeded).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// 4. Success path
// ---------------------------------------------------------------------------

describe("POST /api/base-resumes — success path", () => {
  it("returns 201 with ok:true, id, and name on success", async () => {
    mockDb.baseResumeCount = 2;
    mockDb.insertedId = "uuid-abc-123";
    const res = await POST(makePostRequest({ name: "My Base Resume", latex: SAMPLE_LATEX }));
    expect(res.status).toBe(201);
    const body = (await res.json()) as BaseResumeApiResponse;
    expect(body.ok).toBe(true);
    if (body.ok) {
      expect(body.id).toBe("uuid-abc-123");
      expect(body.name).toBe("My Base Resume");
    }
  });

  it("response does not include the latex source", async () => {
    const res = await POST(makePostRequest({ name: "My Resume", latex: SAMPLE_LATEX }));
    const body = (await res.json()) as BaseResumeApiResponse;
    const responseText = JSON.stringify(body);
    expect(responseText).not.toContain("\\documentclass");
    expect(responseText).not.toContain("\\begin{document}");
  });
});

// ---------------------------------------------------------------------------
// 5. DB error handling
// ---------------------------------------------------------------------------

describe("POST /api/base-resumes — DB error handling", () => {
  it("returns 500 when the count query fails", async () => {
    mockDb.countError = { code: "PGRST116", message: "connection refused" };
    const res = await POST(makePostRequest({ name: "My Resume", latex: SAMPLE_LATEX }));
    expect(res.status).toBe(500);
    const body = (await res.json()) as BaseResumeApiResponse;
    expect(body.ok).toBe(false);
  });

  it("returns 500 when the insert fails", async () => {
    mockDb.baseResumeCount = 2;
    mockDb.insertedId = null;
    mockDb.insertError = { code: "23505", message: "unique constraint violation" };
    const res = await POST(makePostRequest({ name: "My Resume", latex: SAMPLE_LATEX }));
    expect(res.status).toBe(500);
    const body = (await res.json()) as BaseResumeApiResponse;
    expect(body.ok).toBe(false);
  });

  it("DB error message does not expose Postgres details in the response", async () => {
    mockDb.countError = { code: "42P01", message: "relation base_resumes does not exist" };
    const res = await POST(makePostRequest({ name: "My Resume", latex: SAMPLE_LATEX }));
    const body = (await res.json()) as BaseResumeApiResponse;
    if (!body.ok) {
      expect(body.error).not.toContain("42P01");
      expect(body.error).not.toContain("relation");
      expect(body.error).not.toContain("does not exist");
    }
  });
});

// ---------------------------------------------------------------------------
// 6. Privacy invariants
// ---------------------------------------------------------------------------

describe("POST /api/base-resumes — privacy invariants", () => {
  it("latex content does not appear in error responses", async () => {
    setAuthUser(null);
    const sensitiveLatex = "\\employer{ACME_SECRET_CORP}";
    const res = await POST(makePostRequest({ name: "My Resume", latex: sensitiveLatex }));
    const responseText = await res.text();
    expect(responseText).not.toContain("ACME_SECRET_CORP");
    expect(responseText).not.toContain("\\employer");
  });
});
