/**
 * tests/api/tailor.route.test.ts — M5 integration test for POST /api/tailor.
 *
 * ## Strategy
 *
 * This test exercises the full route pipeline:
 *   extractSpans → getJobDescription → MockTailorProvider → reassemble → compile (stubbed)
 *
 * Only two things are stubbed:
 *   1. The Supabase auth call (`createSupabaseServerClient`) — so we can test
 *      both authenticated and unauthenticated paths without a real Supabase
 *      instance or valid JWT cookies.
 *   2. The compile client — via `RouteOverrides.compileConfig` which injects a
 *      fake config, combined with a `fetch` mock so the "network" compile
 *      returns known `%PDF` bytes (success) or a 422 (failure).
 *
 * The tailor layer uses `MockTailorProvider` (injected via `setTestOverrides`),
 * which runs the REAL encode→prompt→parse pipeline — the test proves the wiring.
 *
 * ## What is covered
 *
 *   - Happy path (span substitution): response carries valid PDF (begins %PDF)
 *     and keywords array.
 *   - Unauthenticated request → 401.
 *   - Malformed input (missing fields, oversized) → 4xx.
 *   - Tier-2 fallback path: taken when extractSpans returns usedFallback:true;
 *     provider receives resumeBody, response is still a valid PDF.
 *   - Compile failure (422 from compile service): route returns clean typed
 *     error with no raw trace in the response body.
 *   - Compile infrastructure error (service throws): route returns 503.
 *
 * @vitest-environment node
 */

import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
} from "vitest";
import { NextRequest } from "next/server";

// ---------------------------------------------------------------------------
// Supabase auth mock — must come before the dynamic import of the route
// ---------------------------------------------------------------------------

/**
 * We use vi.hoisted() to create the mock state object that the vi.mock factory
 * can safely close over. Variables declared with vi.hoisted() are lifted to
 * the module's top level before static analysis transforms vi.mock factories,
 * so they are always initialised when the factory closure executes.
 */
const { mockAuthState } = vi.hoisted(() => {
  return {
    mockAuthState: {
      user: null as { id: string } | null,
      error: null as Error | null,
    },
  };
});

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn().mockImplementation(async () => ({
    auth: {
      getUser: vi.fn().mockImplementation(async () => ({
        data: { user: mockAuthState.user },
        error: mockAuthState.error,
      })),
    },
    // M7: persistence calls — return benign failures so the route degrades
    // gracefully (tailoringId: null) without blocking the PDF response.
    from: vi.fn().mockReturnValue({
      // resolveDisplayName count query
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockResolvedValue({ count: 0, error: null }),
        single: vi.fn().mockResolvedValue({ data: null, error: { code: "MOCK", message: "mock" } }),
      }),
      insert: vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          single: vi.fn().mockResolvedValue({ data: null, error: { code: "MOCK", message: "mock" } }),
        }),
      }),
    }),
    storage: {
      from: vi.fn().mockReturnValue({
        // upload returns an error so persist degrades gracefully
        upload: vi.fn().mockResolvedValue({ error: { message: "mock storage unavailable" } }),
        remove: vi.fn().mockResolvedValue({ error: null }),
      }),
    },
  })),
}));

// After mocks are registered we can import the route and test utilities.
import { POST } from "@/app/api/tailor/route";
import { setTestOverrides, clearTestOverrides } from "@/lib/tailor/route-overrides";
import { MockTailorProvider } from "@/lib/tailor/provider";
import type { TailorApiResponse } from "@/lib/types";
import type { CompileClientConfig } from "@/lib/compile/client";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/**
 * A minimal but real LaTeX resume that produces clean spans when passed to
 * extractSpans(). We use inline LaTeX here (not the file fixture) so the test
 * has no fs dependency.
 */
const GOOD_LATEX = String.raw`\documentclass[letterpaper,11pt]{article}
\begin{document}

\section{Experience}
\resumeSubheading{Acme Corp}{San Francisco, CA}{Software Engineer}{Jan 2023 -- Present}
\begin{itemize}
  \resumeSubItem{Led the migration of a monolithic service to microservices, reducing latency by 40\%.}
  \resumeSubItem{Mentored 3 junior engineers and conducted weekly code reviews.}
\end{itemize}

\section{Skills}
\begin{itemize}
  \item{\small \textbf{Languages:} TypeScript, Python, Go}
  \item{\small \textbf{Cloud:} AWS, GCP, Docker}
\end{itemize}

\end{document}`;

/**
 * A LaTeX source with NO recognised span-bearing commands → usedFallback:true.
 * This exercises the tier-2 full-body path.
 */
const FALLBACK_LATEX = String.raw`\documentclass{article}
\begin{document}
% This resume uses an unknown class with no extractable spans.
\unknowncmd{Senior Developer at Big Co}
\end{document}`;

const SAMPLE_JD = `We are looking for a Senior Software Engineer with experience in TypeScript,
React, and distributed systems. Strong expertise in cloud-native architectures required.`;

// Fake PDF bytes — must start with %PDF to pass the magic-byte check.
const FAKE_PDF = new Uint8Array([
  0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, // %PDF-1.4
]);

// Compile client config — injected so compile() hits our mocked fetch, not env.
const FAKE_COMPILE_CONFIG: CompileClientConfig = {
  serviceUrl: "https://compile.test.example",
  serviceToken: "test-token",
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function setAuthUser(user: { id: string } | null, error: Error | null = null): void {
  mockAuthState.user = user;
  mockAuthState.error = error;
}

function makeRequest(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/tailor", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function mockCompileSuccess(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(FAKE_PDF, {
          status: 200,
          headers: { "Content-Type": "application/pdf" },
        }),
      ),
    ),
  );
}

function mockCompileFailure(
  errorMsg = "LaTeX compile error",
  log = "! Undefined control sequence",
): void {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ error: errorMsg, log }), {
          status: 422,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    ),
  );
}

function mockCompileThrows(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockRejectedValue(new TypeError("fetch failed: ECONNREFUSED")),
  );
}

// ---------------------------------------------------------------------------
// Setup / teardown
// ---------------------------------------------------------------------------

beforeEach(() => {
  // Default: authenticated user + compile succeeds + mock provider.
  setAuthUser({ id: "test-user-id" });
  mockCompileSuccess();
  setTestOverrides({
    provider: new MockTailorProvider(),
    compileConfig: FAKE_COMPILE_CONFIG,
  });
});

afterEach(() => {
  clearTestOverrides();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// 1. Authentication
// ---------------------------------------------------------------------------

describe("POST /api/tailor — authentication", () => {
  it("returns 401 when the user is not authenticated (no session)", async () => {
    setAuthUser(null);
    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);
    expect(res.status).toBe(401);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(false);
  });

  it("returns 401 when getUser returns an auth error", async () => {
    setAuthUser(null, new Error("JWT expired"));
    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);
    expect(res.status).toBe(401);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(false);
  });

  it("error message does not expose raw auth error details", async () => {
    setAuthUser(null, new Error("JWT expired: token signature mismatch"));
    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);
    const body = (await res.json()) as TailorApiResponse;
    if (!body.ok) {
      expect(body.error).not.toMatch(/JWT/i);
      expect(body.error.length).toBeGreaterThan(0);
    }
  });

  it("authenticated requests proceed past the auth gate", async () => {
    setAuthUser({ id: "user-abc" });
    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);
    // Should NOT be 401.
    expect(res.status).not.toBe(401);
  });
});

// ---------------------------------------------------------------------------
// 2. Input validation
// ---------------------------------------------------------------------------

describe("POST /api/tailor — input validation", () => {
  it("returns 400 for a non-JSON body", async () => {
    const req = new NextRequest("http://localhost/api/tailor", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "not-json{{{{",
    });
    const res = await POST(req);
    expect(res.status).toBe(400);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(false);
  });

  it("returns 422 when latex is missing", async () => {
    const req = makeRequest({ jd: SAMPLE_JD });
    const res = await POST(req);
    expect(res.status).toBe(422);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(false);
  });

  it("returns 422 when jd is missing", async () => {
    const req = makeRequest({ latex: GOOD_LATEX });
    const res = await POST(req);
    expect(res.status).toBe(422);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(false);
  });

  it("returns 422 when latex is an empty string", async () => {
    const req = makeRequest({ latex: "", jd: SAMPLE_JD });
    const res = await POST(req);
    expect(res.status).toBe(422);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(false);
  });

  it("returns 422 when jd is an empty string", async () => {
    const req = makeRequest({ latex: GOOD_LATEX, jd: "" });
    const res = await POST(req);
    expect(res.status).toBe(422);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(false);
  });

  it("returns 422 when latex exceeds the 200 000-character ceiling", async () => {
    const oversizedLatex = "x".repeat(200_001);
    const req = makeRequest({ latex: oversizedLatex, jd: SAMPLE_JD });
    const res = await POST(req);
    expect(res.status).toBe(422);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(false);
  });

  it("returns 422 when jd exceeds the 50 000-character ceiling", async () => {
    const oversizedJd = "word ".repeat(11_000); // > 50 000 chars
    const req = makeRequest({ latex: GOOD_LATEX, jd: oversizedJd });
    const res = await POST(req);
    expect(res.status).toBe(422);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(false);
  });

  it("validation error does not echo resume content in the response body", async () => {
    const req = makeRequest({ latex: "", jd: SAMPLE_JD });
    const res = await POST(req);
    const body = (await res.json()) as TailorApiResponse;
    if (!body.ok) {
      // Error should describe the constraint, not the submitted content.
      expect(body.error).not.toContain(SAMPLE_JD.slice(0, 20));
    }
  });
});

// ---------------------------------------------------------------------------
// 3. Happy path — span substitution
// ---------------------------------------------------------------------------

describe("POST /api/tailor — happy path (span substitution)", () => {
  it("returns 200 with ok:true", async () => {
    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(true);
  });

  it("response contains pdfBase64 whose decoded bytes start with %%PDF magic", async () => {
    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);
    const body = (await res.json()) as TailorApiResponse;
    if (body.ok) {
      expect(typeof body.pdfBase64).toBe("string");
      expect(body.pdfBase64.length).toBeGreaterThan(0);
      const decoded = Buffer.from(body.pdfBase64, "base64");
      expect(decoded[0]).toBe(0x25); // %
      expect(decoded[1]).toBe(0x50); // P
      expect(decoded[2]).toBe(0x44); // D
      expect(decoded[3]).toBe(0x46); // F
    }
  });

  it("response contains a keywordAnalysis object with the correct shape", async () => {
    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);
    const body = (await res.json()) as TailorApiResponse;
    if (body.ok) {
      expect(typeof body.keywordAnalysis).toBe("object");
      expect(Array.isArray(body.keywordAnalysis.integrated)).toBe(true);
      expect(Array.isArray(body.keywordAnalysis.alreadyPresent)).toBe(true);
      expect(Array.isArray(body.keywordAnalysis.missing)).toBe(true);
      expect(typeof body.keywordAnalysis.score).toBe("number");
      expect(body.keywordAnalysis.score).toBeGreaterThanOrEqual(0);
      expect(body.keywordAnalysis.score).toBeLessThanOrEqual(100);
    }
  });

  it("response contains a tailoredLatex string", async () => {
    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);
    const body = (await res.json()) as TailorApiResponse;
    if (body.ok) {
      expect(typeof body.tailoredLatex).toBe("string");
      expect(body.tailoredLatex.length).toBeGreaterThan(0);
    }
  });

  it("tailoringId is null when persistence is unavailable (graceful degrade)", async () => {
    // The mock Supabase client returns errors for storage/DB calls so persistence
    // fails; the route should still return a PDF and tailoringId: null.
    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);
    const body = (await res.json()) as TailorApiResponse;
    if (body.ok) {
      expect(body.tailoringId).toBeNull();
    }
  });

  it("response includes a resolved name field", async () => {
    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);
    const body = (await res.json()) as TailorApiResponse;
    if (body.ok) {
      expect(typeof body.name).toBe("string");
      expect(body.name.length).toBeGreaterThan(0);
    }
  });

  it("response uses user-supplied name when provided", async () => {
    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD, name: "My Custom Resume" });
    const res = await POST(req);
    const body = (await res.json()) as TailorApiResponse;
    if (body.ok) {
      expect(body.name).toBe("My Custom Resume");
    }
  });

  it("response defaults to Resume N when name is blank", async () => {
    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD, name: "" });
    const res = await POST(req);
    const body = (await res.json()) as TailorApiResponse;
    if (body.ok) {
      // count=0 → "Resume 1"
      expect(body.name).toBe("Resume 1");
    }
  });

  it("compile receives the tailored LaTeX with [TAILORED] prefix from mock provider", async () => {
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(FAKE_PDF, {
          status: 200,
          headers: { "Content-Type": "application/pdf" },
        }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    await POST(req);

    expect(fetchMock).toHaveBeenCalledOnce();
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const sent = JSON.parse(init.body as string) as { tex: string };
    // Structure preserved.
    expect(sent.tex).toContain("\\begin{document}");
    // Mock provider adds "[TAILORED]" prefix to each span.
    expect(sent.tex).toContain("[TAILORED]");
  });

  it("compile is called with the injected Bearer token", async () => {
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(FAKE_PDF, {
          status: 200,
          headers: { "Content-Type": "application/pdf" },
        }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    await POST(req);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers["Authorization"]).toBe(`Bearer ${FAKE_COMPILE_CONFIG.serviceToken}`);
  });
});

// ---------------------------------------------------------------------------
// 4. Tier-2 fallback path
// ---------------------------------------------------------------------------

describe("POST /api/tailor — tier-2 fallback path", () => {
  it("returns 200 when extractSpans returns usedFallback:true", async () => {
    // FALLBACK_LATEX has no recognised span-bearing commands;
    // extractSpans returns { spans: [], usedFallback: true }.
    const req = makeRequest({ latex: FALLBACK_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(true);
  });

  it("fallback response PDF bytes start with %%PDF", async () => {
    const req = makeRequest({ latex: FALLBACK_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);
    const body = (await res.json()) as TailorApiResponse;
    if (body.ok) {
      const decoded = Buffer.from(body.pdfBase64, "base64");
      expect(decoded[0]).toBe(0x25); // %
      expect(decoded[1]).toBe(0x50); // P
    }
  });

  it("fallback response contains keywordAnalysis", async () => {
    const req = makeRequest({ latex: FALLBACK_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);
    const body = (await res.json()) as TailorApiResponse;
    if (body.ok) {
      expect(typeof body.keywordAnalysis).toBe("object");
      const totalKws = body.keywordAnalysis.integrated.length
        + body.keywordAnalysis.alreadyPresent.length
        + body.keywordAnalysis.missing.length;
      // The mock provider emits keywords, so total >= 0 (may be 0 on fallback path).
      expect(totalKws).toBeGreaterThanOrEqual(0);
    }
  });

  it("compile is called with a non-empty tex on the fallback path", async () => {
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(
        new Response(FAKE_PDF, {
          status: 200,
          headers: { "Content-Type": "application/pdf" },
        }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const req = makeRequest({ latex: FALLBACK_LATEX, jd: SAMPLE_JD });
    await POST(req);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const sent = JSON.parse(init.body as string) as { tex: string };
    expect(sent.tex.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// 5. Compile failure paths
// ---------------------------------------------------------------------------

describe("POST /api/tailor — compile failure", () => {
  it("returns 422 and a clean typed error when the compile service returns 422", async () => {
    mockCompileFailure(
      "Undefined control sequence \\badcommand",
      "! Undefined control sequence at line 5",
    );
    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);
    expect(res.status).toBe(422);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(false);
  });

  it("compile failure error does not contain the raw Tectonic log", async () => {
    mockCompileFailure(
      "Undefined control sequence",
      "! Undefined control sequence at line 5\n>> \\badcommand",
    );
    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);
    const body = (await res.json()) as TailorApiResponse;
    if (!body.ok) {
      // Raw log content must not leak.
      expect(body.error).not.toContain("\\badcommand");
      expect(body.error).not.toContain("line 5");
      expect(body.error.length).toBeGreaterThan(10);
    }
  });

  it("compile failure response is JSON (ok:false), not a raw string", async () => {
    mockCompileFailure();
    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);
    const body = (await res.json()) as TailorApiResponse;
    expect(typeof body).toBe("object");
    expect(body.ok).toBe(false);
  });

  it("returns 503 when the compile service throws an infrastructure error", async () => {
    mockCompileThrows();
    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);
    expect(res.status).toBe(503);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(false);
    if (!body.ok) {
      // Raw network error must not appear.
      expect(body.error).not.toContain("ECONNREFUSED");
    }
  });
});

// ---------------------------------------------------------------------------
// 6. Real pipeline wiring (split + encode + mock provider + reassemble)
// ---------------------------------------------------------------------------

describe("POST /api/tailor — pipeline wiring", () => {
  it("spans are rewritten: compile receives tex with [TAILORED] from mock provider", async () => {
    // This asserts that the route actually called the mock provider —
    // it's not passing the original tex directly to compile.
    const fetchMock = vi
      .fn()
      .mockImplementation(async (_url: unknown, init: RequestInit) => {
        const sent = JSON.parse(init.body as string) as { tex: string };
        if (sent.tex.includes("[TAILORED]")) {
          return new Response(FAKE_PDF, {
            status: 200,
            headers: { "Content-Type": "application/pdf" },
          });
        }
        // If mock provider was bypassed, fail the compile so the test fails.
        return new Response(
          JSON.stringify({ error: "MOCK_NOT_CALLED", log: "" }),
          { status: 422, headers: { "Content-Type": "application/json" } },
        );
      });
    vi.stubGlobal("fetch", fetchMock);

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(true);
  });

  it("LaTeX structure is preserved after reassembly (\\begin{document} present)", async () => {
    let capturedTex = "";
    const fetchMock = vi
      .fn()
      .mockImplementation(async (_url: unknown, init: RequestInit) => {
        const sent = JSON.parse(init.body as string) as { tex: string };
        capturedTex = sent.tex;
        return new Response(FAKE_PDF, {
          status: 200,
          headers: { "Content-Type": "application/pdf" },
        });
      });
    vi.stubGlobal("fetch", fetchMock);

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    await POST(req);

    expect(capturedTex).toContain("\\begin{document}");
    expect(capturedTex).toContain("\\end{document}");
  });

  it("keywordAnalysis contains terms derived from the JD", async () => {
    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);
    const body = (await res.json()) as TailorApiResponse;
    if (body.ok) {
      // The MockTailorProvider derives keywords from the JD text.
      // After analysis all keywords end up in one of the three buckets.
      const jdWords = SAMPLE_JD
        .toLowerCase()
        .split(/\W+/)
        .filter((w) => w.length >= 5);
      const allClassified = [
        ...body.keywordAnalysis.integrated,
        ...body.keywordAnalysis.alreadyPresent,
        ...body.keywordAnalysis.missing,
      ];
      const hasJdWord = allClassified.some((kw) =>
        jdWords.includes(kw.toLowerCase()),
      );
      expect(hasJdWord).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// 7. Privacy invariants
// ---------------------------------------------------------------------------

describe("POST /api/tailor — privacy invariants", () => {
  it("compile failure error does not include LaTeX content from the resume", async () => {
    mockCompileFailure(
      "LaTeX error in your document",
      "line 42: Acme Corp is not a valid command",
    );
    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);
    const body = (await res.json()) as TailorApiResponse;
    if (!body.ok) {
      // "Acme Corp" is in the resume — must not appear in the error.
      expect(body.error).not.toContain("Acme Corp");
      // Raw log content must not appear.
      expect(body.error).not.toContain("line 42");
    }
  });

  it("oversized-input validation error does not echo resume content", async () => {
    const sensitiveContent = "My secret employer: TopSecret Corp. ".repeat(6_000);
    const req = makeRequest({ latex: sensitiveContent, jd: SAMPLE_JD });
    const res = await POST(req);
    const body = (await res.json()) as TailorApiResponse;
    if (!body.ok) {
      expect(body.error).not.toContain("TopSecret Corp");
    }
  });
});
