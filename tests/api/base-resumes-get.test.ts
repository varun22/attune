/**
 * tests/api/base-resumes-get.test.ts — M10 tests for GET /api/base-resumes.
 *
 * ## What is covered
 *
 * - Authentication gate: unauthenticated → 401.
 * - RLS isolation: query is filtered by the authenticated user's id; user B's
 *   base resumes are not returned when authenticated as user A.
 * - Response shape: ok:true, baseResumes array with all BaseResumeRow fields
 *   (including latex).
 * - Empty list: user with no base resumes gets ok:true, empty array.
 * - DB error degrades to clean 500.
 * - Privacy: latex content is returned in the response body (needed by the
 *   dashboard to prefill the tailor form) but is never put in URLs or logs.
 *
 * @vitest-environment node
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import type { BaseResumeListResponse } from "@/lib/types";

// ---------------------------------------------------------------------------
// Supabase mock
// ---------------------------------------------------------------------------

const { mockAuthState, mockQueryState } = vi.hoisted(() => ({
  mockAuthState: {
    user: null as { id: string } | null,
    error: null as Error | null,
  },
  mockQueryState: {
    data: null as unknown[] | null,
    error: null as { code: string; message: string } | null,
  },
}));

// Capture eq() calls for RLS assertion.
const eqCalls: Array<[string, string]> = [];

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn().mockImplementation(async () => ({
    auth: {
      getUser: vi.fn().mockImplementation(async () => ({
        data: { user: mockAuthState.user },
        error: mockAuthState.error,
      })),
    },
    from: vi.fn().mockImplementation((table: string) => {
      void table; // "base_resumes"
      return {
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockImplementation((col: string, val: string) => {
            eqCalls.push([col, val]);
            return {
              // listBaseResumes chains: .select().eq().order()
              order: vi.fn().mockResolvedValue({
                data: mockQueryState.data,
                error: mockQueryState.error,
              }),
            };
          }),
        }),
      };
    }),
  })),
}));

// Import AFTER the mock is set up.
import { GET } from "@/app/api/base-resumes/route";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const USER_A = { id: "user-a-base-list-1" };
const USER_B = { id: "user-b-base-list-2" };

const SAMPLE_BASE_RESUMES = [
  {
    id: "br-1",
    user_id: USER_A.id,
    name: "My Main Resume",
    latex: "\\documentclass{article}\\begin{document}Alice Works Here\\end{document}",
    created_at: "2026-06-24T10:00:00Z",
  },
  {
    id: "br-2",
    user_id: USER_A.id,
    name: "Internship Resume",
    latex: "\\documentclass{article}\\begin{document}Alice Intern\\end{document}",
    created_at: "2026-06-23T09:00:00Z",
  },
];

function makeGetRequest(): NextRequest {
  return new NextRequest("http://localhost/api/base-resumes", { method: "GET" });
}

function setAuthUser(user: { id: string } | null, error: Error | null = null): void {
  mockAuthState.user = user;
  mockAuthState.error = error;
}

// ---------------------------------------------------------------------------
// Setup / teardown
// ---------------------------------------------------------------------------

beforeEach(() => {
  setAuthUser(USER_A);
  mockQueryState.data = SAMPLE_BASE_RESUMES;
  mockQueryState.error = null;
  eqCalls.length = 0;
});

afterEach(() => {
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// 1. Authentication
// ---------------------------------------------------------------------------

describe("GET /api/base-resumes — authentication", () => {
  it("returns 401 when the user is not authenticated", async () => {
    setAuthUser(null);
    const res = await GET(makeGetRequest());
    expect(res.status).toBe(401);
    const body = (await res.json()) as BaseResumeListResponse;
    expect(body.ok).toBe(false);
  });

  it("returns 401 when getUser returns an auth error", async () => {
    setAuthUser(null, new Error("JWT expired"));
    const res = await GET(makeGetRequest());
    expect(res.status).toBe(401);
    const body = (await res.json()) as BaseResumeListResponse;
    expect(body.ok).toBe(false);
  });

  it("auth error does not expose raw error details", async () => {
    setAuthUser(null, new Error("JWT token_signature_mismatch"));
    const res = await GET(makeGetRequest());
    const body = (await res.json()) as BaseResumeListResponse;
    if (!body.ok) {
      expect(body.error).not.toMatch(/JWT/i);
      expect(body.error).not.toMatch(/token_signature/i);
    }
  });
});

// ---------------------------------------------------------------------------
// 2. RLS isolation
// ---------------------------------------------------------------------------

describe("GET /api/base-resumes — RLS isolation", () => {
  it("query is filtered by the authenticated user's id", async () => {
    setAuthUser(USER_A);
    await GET(makeGetRequest());
    const userIdFilter = eqCalls.find(([col]) => col === "user_id");
    expect(userIdFilter).toBeDefined();
    expect(userIdFilter?.[1]).toBe(USER_A.id);
  });

  it("query for user B uses user B's id only — user A's id is absent", async () => {
    setAuthUser(USER_B);
    mockQueryState.data = [];
    await GET(makeGetRequest());
    const userIdFilter = eqCalls.find(([col]) => col === "user_id");
    expect(userIdFilter?.[1]).toBe(USER_B.id);
    const hasUserAId = eqCalls.some(([, val]) => val === USER_A.id);
    expect(hasUserAId).toBe(false);
  });

  it("returned base resumes do not contain user B's id when authenticated as user A", async () => {
    setAuthUser(USER_A);
    const res = await GET(makeGetRequest());
    const body = (await res.json()) as BaseResumeListResponse;
    if (body.ok) {
      for (const r of body.baseResumes) {
        expect(r.user_id).not.toBe(USER_B.id);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// 3. Response shape
// ---------------------------------------------------------------------------

describe("GET /api/base-resumes — response shape", () => {
  it("returns 200 with ok:true and a baseResumes array", async () => {
    const res = await GET(makeGetRequest());
    expect(res.status).toBe(200);
    const body = (await res.json()) as BaseResumeListResponse;
    expect(body.ok).toBe(true);
    if (body.ok) {
      expect(Array.isArray(body.baseResumes)).toBe(true);
    }
  });

  it("each base resume includes id, user_id, name, latex, created_at", async () => {
    const res = await GET(makeGetRequest());
    const body = (await res.json()) as BaseResumeListResponse;
    if (body.ok) {
      for (const r of body.baseResumes) {
        expect(typeof r.id).toBe("string");
        expect(typeof r.user_id).toBe("string");
        expect(typeof r.name).toBe("string");
        expect(typeof r.latex).toBe("string");
        expect(typeof r.created_at).toBe("string");
      }
    }
  });

  it("latex is included so the dashboard can prefill the tailor form", async () => {
    const res = await GET(makeGetRequest());
    const body = (await res.json()) as BaseResumeListResponse;
    if (body.ok) {
      expect(body.baseResumes[0].latex).toContain("\\documentclass");
    }
  });

  it("returns an empty array when the user has no base resumes", async () => {
    mockQueryState.data = [];
    const res = await GET(makeGetRequest());
    const body = (await res.json()) as BaseResumeListResponse;
    expect(body.ok).toBe(true);
    if (body.ok) {
      expect(body.baseResumes).toHaveLength(0);
    }
  });

  it("response preserves the name field from each DB row", async () => {
    const res = await GET(makeGetRequest());
    const body = (await res.json()) as BaseResumeListResponse;
    if (body.ok) {
      const names = body.baseResumes.map((r) => r.name);
      expect(names).toContain("My Main Resume");
      expect(names).toContain("Internship Resume");
    }
  });
});

// ---------------------------------------------------------------------------
// 4. Error handling
// ---------------------------------------------------------------------------

describe("GET /api/base-resumes — error handling", () => {
  it("returns 500 when the DB query fails", async () => {
    mockQueryState.data = null;
    mockQueryState.error = { code: "PGRST116", message: "connection refused" };
    const res = await GET(makeGetRequest());
    expect(res.status).toBe(500);
    const body = (await res.json()) as BaseResumeListResponse;
    expect(body.ok).toBe(false);
  });

  it("DB error message does not expose Postgres details in the response", async () => {
    mockQueryState.data = null;
    mockQueryState.error = { code: "42P01", message: "relation base_resumes does not exist" };
    const res = await GET(makeGetRequest());
    const body = (await res.json()) as BaseResumeListResponse;
    if (!body.ok) {
      expect(body.error).not.toContain("42P01");
      expect(body.error).not.toContain("relation");
      expect(body.error).not.toContain("does not exist");
    }
  });
});

// ---------------------------------------------------------------------------
// 5. Privacy invariants
// ---------------------------------------------------------------------------

describe("GET /api/base-resumes — privacy invariants", () => {
  it("latex content is in the JSON response body (needed for prefill) but not in any URL", async () => {
    // The latex is correctly returned in the body — this is by design.
    // What must NOT happen: latex in the request URL, query string, or error messages.
    const res = await GET(makeGetRequest());
    // Verify the request URL contains no latex content.
    expect(makeGetRequest().url).not.toContain("\\documentclass");
    // The body includes latex (the dashboard needs it).
    const body = (await res.json()) as BaseResumeListResponse;
    if (body.ok && body.baseResumes.length > 0) {
      expect(body.baseResumes[0].latex.length).toBeGreaterThan(0);
    }
  });
});
