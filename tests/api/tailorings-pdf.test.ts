/**
 * tests/api/tailorings-pdf.test.ts — M10 tests for GET /api/tailorings/[id]/pdf.
 *
 * ## What is covered
 *
 * - Authentication gate: unauthenticated → 401.
 * - Ownership check: tailoring belongs to user → 200 with signed URL.
 * - Cross-user access: row exists but owned by another user → 404.
 * - Row not found: id does not exist → 404.
 * - Storage signed-URL failure → 500.
 * - DB error → 500.
 * - Privacy: no resume content in any URL (the signed URL is an opaque CDN
 *   token, not latex content); pdf_path is never echoed in the response.
 * - The signed URL is short-lived (we check it is a non-empty string, not
 *   a storage path with resume content).
 *
 * The mock simulates two layers:
 *   1. DB query: tailorings.select("pdf_path").eq(id).eq(user_id).maybeSingle()
 *   2. Storage: supabase.storage.from("pdfs").createSignedUrl(path, ttl)
 *
 * @vitest-environment node
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import type { TailoringPdfResponse } from "@/lib/types";

// ---------------------------------------------------------------------------
// Supabase mock
// ---------------------------------------------------------------------------

const { mockAuthState, mockDb, mockStorage } = vi.hoisted(() => ({
  mockAuthState: {
    user: null as { id: string } | null,
    error: null as Error | null,
  },
  mockDb: {
    // getTailoringPdfPath: .select("pdf_path").eq(id).eq(user_id).maybeSingle()
    rowData: null as { pdf_path: string } | null,
    dbError: null as { code: string; message: string } | null,
  },
  mockStorage: {
    signedUrl: "https://storage.example.com/pdfs/signed-token-abc?token=xyz" as string | null,
    signedError: null as { message: string } | null,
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
      void table; // "tailorings"
      return {
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              maybeSingle: vi.fn().mockResolvedValue({
                data: mockDb.rowData,
                error: mockDb.dbError,
              }),
            }),
          }),
        }),
      };
    }),
    storage: {
      from: vi.fn().mockImplementation((bucket: string) => {
        void bucket; // "pdfs"
        return {
          createSignedUrl: vi.fn().mockResolvedValue({
            data: mockStorage.signedUrl
              ? { signedUrl: mockStorage.signedUrl }
              : null,
            error: mockStorage.signedError,
          }),
        };
      }),
    },
  })),
}));

import { GET } from "@/app/api/tailorings/[id]/pdf/route";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const USER_A = { id: "user-a-pdf-1" };
const USER_B = { id: "user-b-pdf-2" };
const TAILORING_ID = "tailoring-uuid-xyz";
const PDF_PATH = `${USER_A.id}/${TAILORING_ID}.pdf`;

function makeGetRequest(id: string): NextRequest {
  return new NextRequest(`http://localhost/api/tailorings/${id}/pdf`, {
    method: "GET",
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
  mockDb.rowData = { pdf_path: PDF_PATH };
  mockDb.dbError = null;
  mockStorage.signedUrl = "https://storage.example.com/pdfs/signed-token-abc?token=xyz";
  mockStorage.signedError = null;
});

afterEach(() => {
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// 1. Authentication
// ---------------------------------------------------------------------------

describe("GET /api/tailorings/[id]/pdf — authentication", () => {
  it("returns 401 when the user is not authenticated", async () => {
    setAuthUser(null);
    const res = await GET(makeGetRequest(TAILORING_ID), makeParams(TAILORING_ID));
    expect(res.status).toBe(401);
    const body = (await res.json()) as TailoringPdfResponse;
    expect(body.ok).toBe(false);
  });

  it("returns 401 when getUser returns an auth error", async () => {
    setAuthUser(null, new Error("JWT expired"));
    const res = await GET(makeGetRequest(TAILORING_ID), makeParams(TAILORING_ID));
    expect(res.status).toBe(401);
    const body = (await res.json()) as TailoringPdfResponse;
    expect(body.ok).toBe(false);
  });

  it("auth error does not expose raw error details", async () => {
    setAuthUser(null, new Error("JWT token_signature_mismatch"));
    const res = await GET(makeGetRequest(TAILORING_ID), makeParams(TAILORING_ID));
    const body = (await res.json()) as TailoringPdfResponse;
    if (!body.ok) {
      expect(body.error).not.toMatch(/JWT/i);
    }
  });
});

// ---------------------------------------------------------------------------
// 2. Ownership / success path
// ---------------------------------------------------------------------------

describe("GET /api/tailorings/[id]/pdf — ownership and success", () => {
  it("returns 200 with ok:true and a signed URL when the user owns the tailoring", async () => {
    const res = await GET(makeGetRequest(TAILORING_ID), makeParams(TAILORING_ID));
    expect(res.status).toBe(200);
    const body = (await res.json()) as TailoringPdfResponse;
    expect(body.ok).toBe(true);
    if (body.ok) {
      expect(typeof body.url).toBe("string");
      expect(body.url.length).toBeGreaterThan(0);
    }
  });

  it("returns the signed URL (not the pdf_path storage key)", async () => {
    const res = await GET(makeGetRequest(TAILORING_ID), makeParams(TAILORING_ID));
    const body = (await res.json()) as TailoringPdfResponse;
    if (body.ok) {
      // The url should be the CDN signed URL, not the raw storage path.
      expect(body.url).toBe(mockStorage.signedUrl);
      // Must NOT be the raw pdf_path.
      expect(body.url).not.toBe(PDF_PATH);
    }
  });

  it("returns 404 when the tailoring does not exist", async () => {
    mockDb.rowData = null;
    const res = await GET(makeGetRequest(TAILORING_ID), makeParams(TAILORING_ID));
    expect(res.status).toBe(404);
    const body = (await res.json()) as TailoringPdfResponse;
    expect(body.ok).toBe(false);
  });

  it("returns 404 for a cross-user access (tailoring owned by user B, authenticated as user A)", async () => {
    // The mock simulates: maybeSingle returns null because the SELECT filters on
    // both id AND user_id — user B's tailoring is invisible to user A's query.
    mockDb.rowData = null; // RLS + user_id filter returns null for cross-user
    setAuthUser(USER_A); // authenticated as A
    const res = await GET(makeGetRequest(TAILORING_ID), makeParams(TAILORING_ID));
    expect(res.status).toBe(404);
    const body = (await res.json()) as TailoringPdfResponse;
    expect(body.ok).toBe(false);
  });

  it("cross-user 404 message does not reveal whether the tailoring exists", async () => {
    mockDb.rowData = null;
    const res = await GET(makeGetRequest(TAILORING_ID), makeParams(TAILORING_ID));
    const body = (await res.json()) as TailoringPdfResponse;
    if (!body.ok) {
      expect(body.error.toLowerCase()).not.toContain("owned");
      expect(body.error.toLowerCase()).not.toContain("another user");
    }
  });
});

// ---------------------------------------------------------------------------
// 3. Storage errors
// ---------------------------------------------------------------------------

describe("GET /api/tailorings/[id]/pdf — storage error handling", () => {
  it("returns 500 when createSignedUrl fails", async () => {
    mockStorage.signedUrl = null;
    mockStorage.signedError = { message: "bucket not found" };
    const res = await GET(makeGetRequest(TAILORING_ID), makeParams(TAILORING_ID));
    expect(res.status).toBe(500);
    const body = (await res.json()) as TailoringPdfResponse;
    expect(body.ok).toBe(false);
  });

  it("returns 500 when createSignedUrl returns no data", async () => {
    mockStorage.signedUrl = null;
    mockStorage.signedError = null; // no error but also no URL
    const res = await GET(makeGetRequest(TAILORING_ID), makeParams(TAILORING_ID));
    expect(res.status).toBe(500);
    const body = (await res.json()) as TailoringPdfResponse;
    expect(body.ok).toBe(false);
  });

  it("storage error message does not expose bucket name or path", async () => {
    mockStorage.signedUrl = null;
    mockStorage.signedError = { message: "bucket pdfs not found" };
    const res = await GET(makeGetRequest(TAILORING_ID), makeParams(TAILORING_ID));
    const body = (await res.json()) as TailoringPdfResponse;
    if (!body.ok) {
      expect(body.error).not.toContain("pdfs");
      expect(body.error).not.toContain("bucket");
    }
  });
});

// ---------------------------------------------------------------------------
// 4. DB error handling
// ---------------------------------------------------------------------------

describe("GET /api/tailorings/[id]/pdf — DB error handling", () => {
  it("returns 500 when the tailorings query fails", async () => {
    mockDb.dbError = { code: "PGRST116", message: "connection refused" };
    const res = await GET(makeGetRequest(TAILORING_ID), makeParams(TAILORING_ID));
    expect(res.status).toBe(500);
    const body = (await res.json()) as TailoringPdfResponse;
    expect(body.ok).toBe(false);
  });

  it("DB error message does not expose Postgres details", async () => {
    mockDb.dbError = { code: "42P01", message: "relation tailorings does not exist" };
    const res = await GET(makeGetRequest(TAILORING_ID), makeParams(TAILORING_ID));
    const body = (await res.json()) as TailoringPdfResponse;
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

describe("GET /api/tailorings/[id]/pdf — privacy invariants", () => {
  it("the request URL contains only the opaque UUID — no resume content", () => {
    const req = makeGetRequest(TAILORING_ID);
    expect(req.url).toContain(TAILORING_ID);
    expect(req.url).not.toContain("\\documentclass");
    expect(req.url).not.toContain("latex");
    expect(req.url).not.toContain("pdf_path");
  });

  it("the success response does NOT include the raw pdf_path storage key", async () => {
    const res = await GET(makeGetRequest(TAILORING_ID), makeParams(TAILORING_ID));
    const text = await res.text();
    // pdf_path (e.g. "user-a-pdf-1/tailoring-uuid-xyz.pdf") must not appear in the response.
    // The response should only contain the CDN signed URL.
    expect(text).not.toContain(PDF_PATH);
    // The signed URL is present.
    expect(text).toContain("signed-token-abc");
  });

  it("the success response does NOT include any latex or JD content", async () => {
    const res = await GET(makeGetRequest(TAILORING_ID), makeParams(TAILORING_ID));
    const text = await res.text();
    expect(text).not.toContain("\\documentclass");
    expect(text).not.toContain("\\begin");
  });

  it("signed URL is a non-empty string (not a storage path format)", async () => {
    const res = await GET(makeGetRequest(TAILORING_ID), makeParams(TAILORING_ID));
    const body = (await res.json()) as TailoringPdfResponse;
    if (body.ok) {
      // A signed URL should look like an https:// link (in real Supabase it always is).
      expect(body.url).toMatch(/^https?:\/\//);
      // Must not be the raw storage path.
      expect(body.url).not.toMatch(/^[a-z0-9-]+\/[a-z0-9-]+\.pdf$/);
    }
  });
});
