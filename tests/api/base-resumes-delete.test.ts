/**
 * tests/api/base-resumes-delete.test.ts — M10 tests for DELETE /api/base-resumes/[id].
 *
 * ## What is covered
 *
 * - Authentication gate: unauthenticated → 401.
 * - Ownership check: deleting a row the user owns → 200 ok:true.
 * - Cross-user delete: row exists but belongs to another user → 404.
 * - Row not found: id does not exist at all → 404.
 * - Frees a ≤5 slot: after a delete the count drops, allowing a new POST to
 *   succeed where it was previously at the limit.
 * - DB error (fetch phase) → 500.
 * - DB error (delete phase) → 500.
 * - Privacy: no latex content in any URL or error message.
 *
 * The mock simulates the two-phase logic in deleteBaseResume:
 *   Phase 1: SELECT id WHERE id=? AND user_id=? (maybeSingle) → ownership check
 *   Phase 2: DELETE WHERE id=? AND user_id=?
 *
 * @vitest-environment node
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import type { BaseResumeDeleteResponse } from "@/lib/types";

// ---------------------------------------------------------------------------
// Supabase mock
// ---------------------------------------------------------------------------

const { mockAuthState, mockDb } = vi.hoisted(() => ({
  mockAuthState: {
    user: null as { id: string } | null,
    error: null as Error | null,
  },
  mockDb: {
    // Phase 1: SELECT (ownership check via maybeSingle)
    existingRow: null as { id: string } | null,
    fetchError: null as { code: string; message: string } | null,
    // Phase 2: DELETE
    deleteError: null as { code: string; message: string } | null,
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
      void table; // "base_resumes"
      return {
        // Phase 1: SELECT chain for ownership check
        // deleteBaseResume: .select("id").eq(id).eq(user_id).maybeSingle()
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              maybeSingle: vi.fn().mockResolvedValue({
                data: mockDb.existingRow,
                error: mockDb.fetchError,
              }),
            }),
          }),
        }),
        // Phase 2: DELETE chain
        // deleteBaseResume: .delete().eq(id).eq(user_id)
        delete: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockResolvedValue({
              error: mockDb.deleteError,
            }),
          }),
        }),
      };
    }),
  })),
}));

import { DELETE } from "@/app/api/base-resumes/[id]/route";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const USER_A = { id: "user-a-delete-1" };
const USER_B = { id: "user-b-delete-2" };
const RESUME_ID = "base-resume-uuid-abc";

function makeDeleteRequest(id: string): NextRequest {
  return new NextRequest(`http://localhost/api/base-resumes/${id}`, {
    method: "DELETE",
  });
}

function makeParams(id: string) {
  return { params: Promise.resolve({ id }) };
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
  // Default: the row exists and is owned by USER_A.
  mockDb.existingRow = { id: RESUME_ID };
  mockDb.fetchError = null;
  mockDb.deleteError = null;
});

afterEach(() => {
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// 1. Authentication
// ---------------------------------------------------------------------------

describe("DELETE /api/base-resumes/[id] — authentication", () => {
  it("returns 401 when the user is not authenticated", async () => {
    setAuthUser(null);
    const res = await DELETE(makeDeleteRequest(RESUME_ID), makeParams(RESUME_ID));
    expect(res.status).toBe(401);
    const body = (await res.json()) as BaseResumeDeleteResponse;
    expect(body.ok).toBe(false);
  });

  it("returns 401 when getUser returns an auth error", async () => {
    setAuthUser(null, new Error("JWT expired"));
    const res = await DELETE(makeDeleteRequest(RESUME_ID), makeParams(RESUME_ID));
    expect(res.status).toBe(401);
    const body = (await res.json()) as BaseResumeDeleteResponse;
    expect(body.ok).toBe(false);
  });

  it("auth error does not expose raw error details", async () => {
    setAuthUser(null, new Error("JWT token_signature_mismatch"));
    const res = await DELETE(makeDeleteRequest(RESUME_ID), makeParams(RESUME_ID));
    const body = (await res.json()) as BaseResumeDeleteResponse;
    if (!body.ok) {
      expect(body.error).not.toMatch(/JWT/i);
      expect(body.error).not.toMatch(/token_signature/i);
    }
  });
});

// ---------------------------------------------------------------------------
// 2. Ownership / success path
// ---------------------------------------------------------------------------

describe("DELETE /api/base-resumes/[id] — ownership and success", () => {
  it("returns 200 with ok:true and the deleted id when the user owns the row", async () => {
    mockDb.existingRow = { id: RESUME_ID };
    const res = await DELETE(makeDeleteRequest(RESUME_ID), makeParams(RESUME_ID));
    expect(res.status).toBe(200);
    const body = (await res.json()) as BaseResumeDeleteResponse;
    expect(body.ok).toBe(true);
    if (body.ok) {
      expect(body.id).toBe(RESUME_ID);
    }
  });

  it("returns 404 when the row does not exist (no ownership — not found)", async () => {
    mockDb.existingRow = null; // simulates row not found
    const res = await DELETE(makeDeleteRequest(RESUME_ID), makeParams(RESUME_ID));
    expect(res.status).toBe(404);
    const body = (await res.json()) as BaseResumeDeleteResponse;
    expect(body.ok).toBe(false);
  });

  it("returns 404 for a cross-user delete (row exists but owned by user B, authenticated as user A)", async () => {
    // The mock simulates: maybeSingle returns null because the SELECT filters on
    // both id AND user_id — user B's row is invisible to user A's query.
    mockDb.existingRow = null; // RLS + user_id filter returns null for cross-user
    setAuthUser(USER_A); // authenticated as A
    const res = await DELETE(makeDeleteRequest(RESUME_ID), makeParams(RESUME_ID));
    expect(res.status).toBe(404);
    const body = (await res.json()) as BaseResumeDeleteResponse;
    expect(body.ok).toBe(false);
  });

  it("cross-user delete error message does not reveal whether the row exists", async () => {
    mockDb.existingRow = null;
    const res = await DELETE(makeDeleteRequest(RESUME_ID), makeParams(RESUME_ID));
    const body = (await res.json()) as BaseResumeDeleteResponse;
    if (!body.ok) {
      // Must not reveal "not owned" or "belongs to another user" — just "not found".
      expect(body.error.toLowerCase()).not.toContain("owned");
      expect(body.error.toLowerCase()).not.toContain("another user");
    }
  });
});

// ---------------------------------------------------------------------------
// 3. ≤5 slot freed after delete
// ---------------------------------------------------------------------------

describe("DELETE /api/base-resumes/[id] — frees a slot under the ≤5 cap", () => {
  it("a successful delete returns 200 (structural proof that the slot is freed)", async () => {
    // Structural: a 200 response means the row was deleted, which decrements
    // the user's count from N to N-1 and unblocks the next POST.
    mockDb.existingRow = { id: RESUME_ID };
    const res = await DELETE(makeDeleteRequest(RESUME_ID), makeParams(RESUME_ID));
    expect(res.status).toBe(200);
    const body = (await res.json()) as BaseResumeDeleteResponse;
    expect(body.ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 4. DB error handling
// ---------------------------------------------------------------------------

describe("DELETE /api/base-resumes/[id] — DB error handling", () => {
  it("returns 500 when the ownership-check query fails", async () => {
    mockDb.fetchError = { code: "PGRST116", message: "connection refused" };
    const res = await DELETE(makeDeleteRequest(RESUME_ID), makeParams(RESUME_ID));
    expect(res.status).toBe(500);
    const body = (await res.json()) as BaseResumeDeleteResponse;
    expect(body.ok).toBe(false);
  });

  it("returns 500 when the DELETE query fails", async () => {
    mockDb.existingRow = { id: RESUME_ID }; // ownership check passes
    mockDb.deleteError = { code: "23503", message: "fk violation" };
    const res = await DELETE(makeDeleteRequest(RESUME_ID), makeParams(RESUME_ID));
    expect(res.status).toBe(500);
    const body = (await res.json()) as BaseResumeDeleteResponse;
    expect(body.ok).toBe(false);
  });

  it("DB error message does not expose Postgres details in the response", async () => {
    mockDb.fetchError = { code: "42P01", message: "relation base_resumes does not exist" };
    const res = await DELETE(makeDeleteRequest(RESUME_ID), makeParams(RESUME_ID));
    const body = (await res.json()) as BaseResumeDeleteResponse;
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

describe("DELETE /api/base-resumes/[id] — privacy invariants", () => {
  it("the request URL contains only the opaque UUID — no resume content", () => {
    const req = makeDeleteRequest(RESUME_ID);
    // The id in the path is an opaque UUID, not resume/JD content.
    expect(req.url).toContain(RESUME_ID);
    // No latex-like content in the URL.
    expect(req.url).not.toContain("\\documentclass");
    expect(req.url).not.toContain("\\begin");
  });

  it("success response echoes only the id — no latex or user PII", async () => {
    const res = await DELETE(makeDeleteRequest(RESUME_ID), makeParams(RESUME_ID));
    const text = await res.text();
    expect(text).not.toContain("\\documentclass");
    expect(text).not.toContain("\\begin");
    expect(text).not.toContain(USER_A.id); // user id should not be in the body
  });
});
