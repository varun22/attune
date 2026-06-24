/**
 * tests/api/history.test.ts — M7 tests for GET /api/history.
 *
 * ## Strategy
 *
 * The Supabase client is mocked so we can test:
 *   - RLS isolation: the route always filters by the authenticated user's id.
 *   - Authentication gate: unauthenticated requests return 401.
 *   - Successful response shape matches HistoryApiResponse.
 *   - Privacy: no resume/JD content appears in URLs or error messages.
 *   - DB error degrades to a clean 500.
 *
 * The test does NOT need a real Supabase instance. The RLS guarantee is
 * verified structurally: the mock captures what query the route built and
 * asserts that `eq("user_id", userId)` was called — the DB-level RLS then
 * enforces it on the real DB.
 *
 * @vitest-environment node
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import type { HistoryApiResponse } from "@/lib/types";

// ---------------------------------------------------------------------------
// Supabase auth + query mock
// ---------------------------------------------------------------------------

const { mockAuthState, mockQueryState } = vi.hoisted(() => ({
  mockAuthState: {
    user: null as { id: string } | null,
    error: null as Error | null,
  },
  mockQueryState: {
    // Controls what listTailorings returns (the .select chain result).
    data: null as unknown[] | null,
    error: null as { code: string; message: string } | null,
  },
}));

// Capture what eq() was called with for RLS assertion.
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
      void table; // "tailorings"
      return {
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockImplementation((col: string, val: string) => {
            eqCalls.push([col, val]);
            return {
              order: vi.fn().mockReturnValue({
                limit: vi.fn().mockResolvedValue({
                  data: mockQueryState.data,
                  error: mockQueryState.error,
                }),
              }),
            };
          }),
        }),
      };
    }),
  })),
}));

import { GET } from "@/app/api/history/route";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const USER_A = { id: "user-a-id-1111" };
const USER_B = { id: "user-b-id-2222" };

const SAMPLE_TAILORINGS = [
  {
    id: "tail-1",
    name: "Resume 1",
    created_at: "2026-06-24T10:00:00Z",
    jd_snippet: "Looking for a senior engineer",
    keywords: ["TypeScript", "React"],
    pdf_path: `${USER_A.id}/tail-1.pdf`,
  },
  {
    id: "tail-2",
    name: "My Custom Resume",
    created_at: "2026-06-23T09:00:00Z",
    jd_snippet: "We need a backend developer",
    keywords: ["Node.js", "PostgreSQL"],
    pdf_path: `${USER_A.id}/tail-2.pdf`,
  },
];

function makeGetRequest(): NextRequest {
  return new NextRequest("http://localhost/api/history", {
    method: "GET",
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
  setAuthUser(USER_A);
  mockQueryState.data = SAMPLE_TAILORINGS;
  mockQueryState.error = null;
  eqCalls.length = 0;
});

afterEach(() => {
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// 1. Authentication
// ---------------------------------------------------------------------------

describe("GET /api/history — authentication", () => {
  it("returns 401 when the user is not authenticated", async () => {
    setAuthUser(null);
    const res = await GET(makeGetRequest());
    expect(res.status).toBe(401);
    const body = (await res.json()) as HistoryApiResponse;
    expect(body.ok).toBe(false);
  });

  it("returns 401 when getUser returns an auth error", async () => {
    setAuthUser(null, new Error("JWT expired"));
    const res = await GET(makeGetRequest());
    expect(res.status).toBe(401);
    const body = (await res.json()) as HistoryApiResponse;
    expect(body.ok).toBe(false);
  });

  it("auth error message does not expose raw error details", async () => {
    setAuthUser(null, new Error("JWT expired: token sig mismatch"));
    const res = await GET(makeGetRequest());
    const body = (await res.json()) as HistoryApiResponse;
    if (!body.ok) {
      expect(body.error).not.toMatch(/JWT/i);
      expect(body.error.length).toBeGreaterThan(0);
    }
  });
});

// ---------------------------------------------------------------------------
// 2. RLS isolation
// ---------------------------------------------------------------------------

describe("GET /api/history — RLS isolation", () => {
  it("query is filtered by the authenticated user's id", async () => {
    setAuthUser(USER_A);
    await GET(makeGetRequest());
    // The route must call .eq("user_id", userId) so RLS and the explicit filter
    // both scope the result to the authenticated user.
    const userIdFilter = eqCalls.find(([col]) => col === "user_id");
    expect(userIdFilter).toBeDefined();
    expect(userIdFilter?.[1]).toBe(USER_A.id);
  });

  it("query for user B is filtered by user B's id, not user A's", async () => {
    setAuthUser(USER_B);
    mockQueryState.data = []; // user B has no tailorings
    await GET(makeGetRequest());
    const userIdFilter = eqCalls.find(([col]) => col === "user_id");
    expect(userIdFilter?.[1]).toBe(USER_B.id);
    // Critically: user A's id is not used in any eq call.
    const hasUserAId = eqCalls.some(([, val]) => val === USER_A.id);
    expect(hasUserAId).toBe(false);
  });

  it("pdf_path values do not contain user B's id when authenticated as user A", async () => {
    setAuthUser(USER_A);
    const res = await GET(makeGetRequest());
    const body = (await res.json()) as HistoryApiResponse;
    if (body.ok) {
      for (const t of body.tailorings) {
        expect(t.pdf_path).not.toContain(USER_B.id);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// 3. Response shape
// ---------------------------------------------------------------------------

describe("GET /api/history — response shape", () => {
  it("returns 200 with ok:true and a tailorings array", async () => {
    const res = await GET(makeGetRequest());
    expect(res.status).toBe(200);
    const body = (await res.json()) as HistoryApiResponse;
    expect(body.ok).toBe(true);
    if (body.ok) {
      expect(Array.isArray(body.tailorings)).toBe(true);
    }
  });

  it("each tailoring item includes id, name, created_at, jd_snippet, keywords, pdf_path", async () => {
    const res = await GET(makeGetRequest());
    const body = (await res.json()) as HistoryApiResponse;
    if (body.ok) {
      for (const t of body.tailorings) {
        expect(typeof t.id).toBe("string");
        expect(typeof t.name).toBe("string");
        expect(typeof t.created_at).toBe("string");
        expect(typeof t.jd_snippet).toBe("string");
        expect(Array.isArray(t.keywords)).toBe(true);
        expect(typeof t.pdf_path).toBe("string");
      }
    }
  });

  it("tailoring items do not include latex or source_latex fields", async () => {
    const res = await GET(makeGetRequest());
    const body = (await res.json()) as HistoryApiResponse;
    if (body.ok) {
      for (const t of body.tailorings) {
        expect(Object.keys(t)).not.toContain("latex");
        expect(Object.keys(t)).not.toContain("source_latex");
      }
    }
  });

  it("returns an empty array when the user has no tailorings", async () => {
    mockQueryState.data = [];
    const res = await GET(makeGetRequest());
    const body = (await res.json()) as HistoryApiResponse;
    if (body.ok) {
      expect(body.tailorings).toHaveLength(0);
    }
  });

  it("response preserves the name field from the DB row", async () => {
    const res = await GET(makeGetRequest());
    const body = (await res.json()) as HistoryApiResponse;
    if (body.ok) {
      const names = body.tailorings.map((t) => t.name);
      expect(names).toContain("Resume 1");
      expect(names).toContain("My Custom Resume");
    }
  });
});

// ---------------------------------------------------------------------------
// 4. Privacy invariants
// ---------------------------------------------------------------------------

describe("GET /api/history — privacy invariants", () => {
  it("pdf_path does not appear as a URL (no http/https scheme)", async () => {
    const res = await GET(makeGetRequest());
    const body = (await res.json()) as HistoryApiResponse;
    if (body.ok) {
      for (const t of body.tailorings) {
        expect(t.pdf_path).not.toMatch(/^https?:\/\//);
      }
    }
  });

  it("jd_snippet is present but latex content is not in the response body", async () => {
    const res = await GET(makeGetRequest());
    const responseText = await res.text();
    // The response should not contain a LaTeX document class (would indicate
    // raw latex was accidentally included).
    expect(responseText).not.toContain("\\documentclass");
  });
});

// ---------------------------------------------------------------------------
// 5. Error handling
// ---------------------------------------------------------------------------

describe("GET /api/history — error handling", () => {
  it("returns 500 when the DB query fails", async () => {
    mockQueryState.data = null;
    mockQueryState.error = { code: "PGRST116", message: "connection refused" };
    const res = await GET(makeGetRequest());
    expect(res.status).toBe(500);
    const body = (await res.json()) as HistoryApiResponse;
    expect(body.ok).toBe(false);
  });

  it("DB error message does not expose raw Postgres error in the response", async () => {
    mockQueryState.data = null;
    mockQueryState.error = { code: "42P01", message: "relation tailorings does not exist" };
    const res = await GET(makeGetRequest());
    const body = (await res.json()) as HistoryApiResponse;
    if (!body.ok) {
      // Postgres error details must not leak to the client.
      expect(body.error).not.toContain("42P01");
      expect(body.error).not.toContain("relation");
    }
  });
});
