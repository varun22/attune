/**
 * tests/api/page-count-repass.test.ts — M4 §8.2 verification gate:
 * page-count re-pass runs AT MOST ONCE and is independent of the repair loop.
 *
 * ## What is tested
 *
 * 1. Re-pass triggered (one-page target, compile returns >1 page):
 *    - tailorResume is called a second time.
 *    - recompile is called once (total compiles = 2: initial + re-pass).
 *    - Response is ok:true.
 *
 * 2. Re-pass NOT triggered when page count already matches target:
 *    - Only one compile (the initial). No second tailor call.
 *
 * 3. Re-pass runs EXACTLY ONCE even when compile returns wrong page count twice:
 *    - Inject a compileFn that always returns "wrong" page count.
 *    - Assert re-pass tailor called exactly once (not a loop).
 *    - Response is still ok:true (re-pass compile result used).
 *
 * 4. Missing X-Page-Count header → re-pass skipped, no error:
 *    - compileFn returns { ok: true, pdfBytes, pageCount: undefined }.
 *    - Re-pass never triggers.
 *    - Response is ok:true.
 *
 * 5. targetLength absent → re-pass skipped entirely:
 *    - Request has no targetLength.
 *    - Only one compile, one tailor.
 *
 * 6. Re-pass compile failure → falls back to original PDF (still ok:true).
 *
 * 7. Re-pass tailor failure → falls back to original PDF (still ok:true).
 *
 * 8. Independence from repair loop:
 *    - A request that uses one repair attempt AND triggers a re-pass still
 *      results in at most 1 re-pass tailor call + total compile ≤ 4.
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
// Supabase auth mock (same pattern as repair-loop.test.ts)
// ---------------------------------------------------------------------------

const { mockAuthState } = vi.hoisted(() => ({
  mockAuthState: {
    user: null as { id: string } | null,
    error: null as Error | null,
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
    from: vi.fn().mockReturnValue({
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
        upload: vi.fn().mockResolvedValue({ error: { message: "mock storage unavailable" } }),
        remove: vi.fn().mockResolvedValue({ error: null }),
      }),
    },
  })),
}));

import { POST } from "@/app/api/tailor/route";
import {
  setTestOverrides,
  clearTestOverrides,
  type CompileFn,
} from "@/lib/tailor/route-overrides";
import { MockTailorProvider } from "@/lib/tailor/provider";
import type { TailorApiResponse, CompileResult } from "@/lib/types";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** Minimal LaTeX that produces clean spans. */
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

const SAMPLE_JD = `We are looking for a Senior Software Engineer with experience in TypeScript,
React, and distributed systems.`;

/** Fake PDF bytes — must start with %PDF. */
const FAKE_PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]); // %PDF-1

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function setAuthUser(user: { id: string } | null): void {
  mockAuthState.user = user;
  mockAuthState.error = null;
}

function makeRequest(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/tailor", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/**
 * makeCompileReturning — create a compileFn that always returns the given result.
 * Tracks call count.
 */
function makeCompileReturning(result: CompileResult): { fn: CompileFn; callCount: () => number } {
  let count = 0;
  const fn: CompileFn = async (_tex) => { count++; return result; };
  return { fn, callCount: () => count };
}

/**
 * makeCompileSequence — create a compileFn that returns results in order.
 * The last result is repeated for calls beyond the sequence length.
 */
function makeCompileSequence(results: CompileResult[]): { fn: CompileFn; callCount: () => number } {
  let count = 0;
  const fn: CompileFn = async (_tex) => {
    count++;
    return results[Math.min(count - 1, results.length - 1)];
  };
  return { fn, callCount: () => count };
}

/** Compile result: success with page count = 2 (simulates "did not fit on one page"). */
const OK_2PAGES: CompileResult = { ok: true, pdfBytes: FAKE_PDF, pageCount: 2 };

/** Compile result: success with page count = 1 (target met). */
const OK_1PAGE: CompileResult = { ok: true, pdfBytes: FAKE_PDF, pageCount: 1 };

/** Compile result: success with pageCount undefined (header missing / pre-redeploy). */
const OK_NO_PAGE_COUNT: CompileResult = { ok: true, pdfBytes: FAKE_PDF };

/** Compile result: failure (LaTeX error). */
const FAIL: CompileResult = { ok: false, error: "LaTeX error", log: "! error line 5" };

// ---------------------------------------------------------------------------
// Setup / teardown
// ---------------------------------------------------------------------------

beforeEach(() => {
  setAuthUser({ id: "test-user-id" });
});

afterEach(() => {
  clearTestOverrides();
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// 1. Re-pass triggered (one-page target, compile returns >1 page)
// ---------------------------------------------------------------------------

describe("M4 page-count re-pass — triggered when page count misses target", () => {
  it("1a: re-pass tailor is called when target is one-page but compile returns 2 pages", async () => {
    // Compile always returns 2 pages, so the re-pass is triggered after the
    // initial compile and runs one extra tailor + one extra compile.
    // Total expected compile calls = 2 (initial + re-pass).
    const { fn: compileFn, callCount } = makeCompileReturning(OK_2PAGES);
    const provider = new MockTailorProvider();
    const tailorSpy = vi.spyOn(provider, "tailorResume");

    setTestOverrides({ provider, compileFn });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD, targetLength: "one-page" });
    const res = await POST(req);

    // Response should still be ok (re-pass compile returned a valid PDF).
    expect(res.status).toBe(200);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(true);

    // tailorResume called twice: initial + re-pass.
    expect(tailorSpy).toHaveBeenCalledTimes(2);
    // Compile called twice: initial + re-pass.
    expect(callCount()).toBe(2);
  });

  it("1b: re-pass triggered for 'longer' target when compile returns 1 page", async () => {
    const { fn: compileFn, callCount } = makeCompileReturning(OK_1PAGE);
    const provider = new MockTailorProvider();
    const tailorSpy = vi.spyOn(provider, "tailorResume");

    setTestOverrides({ provider, compileFn });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD, targetLength: "longer" });
    const res = await POST(req);

    expect(res.status).toBe(200);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(true);

    // tailorResume and compile each called twice.
    expect(tailorSpy).toHaveBeenCalledTimes(2);
    expect(callCount()).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// 2. Re-pass NOT triggered when page count already meets target
// ---------------------------------------------------------------------------

describe("M4 page-count re-pass — skipped when target is already met", () => {
  it("2a: no re-pass when target is one-page and compile returns 1 page", async () => {
    const { fn: compileFn, callCount } = makeCompileReturning(OK_1PAGE);
    const provider = new MockTailorProvider();
    const tailorSpy = vi.spyOn(provider, "tailorResume");

    setTestOverrides({ provider, compileFn });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD, targetLength: "one-page" });
    const res = await POST(req);

    expect(res.status).toBe(200);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(true);

    // Only one tailor call (no re-pass).
    expect(tailorSpy).toHaveBeenCalledTimes(1);
    expect(callCount()).toBe(1);
  });

  it("2b: no re-pass when target is longer and compile returns 2 pages", async () => {
    const { fn: compileFn, callCount } = makeCompileReturning(OK_2PAGES);
    const provider = new MockTailorProvider();
    const tailorSpy = vi.spyOn(provider, "tailorResume");

    setTestOverrides({ provider, compileFn });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD, targetLength: "longer" });
    const res = await POST(req);

    expect(res.status).toBe(200);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(true);

    expect(tailorSpy).toHaveBeenCalledTimes(1);
    expect(callCount()).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// 3. Re-pass runs EXACTLY ONCE (not a loop)
// ---------------------------------------------------------------------------

describe("M4 page-count re-pass — runs AT MOST ONCE (not a loop)", () => {
  it("3: even when compile keeps returning wrong page count, re-pass tailor is called exactly once", async () => {
    // Both the initial compile AND the re-pass compile return 2 pages.
    // The re-pass should trigger exactly once (no further iterations).
    const { fn: compileFn, callCount } = makeCompileReturning(OK_2PAGES);
    const provider = new MockTailorProvider();
    const tailorSpy = vi.spyOn(provider, "tailorResume");

    setTestOverrides({ provider, compileFn });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD, targetLength: "one-page" });
    const res = await POST(req);

    expect(res.status).toBe(200);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(true);

    // The re-pass ran once (total tailor calls = 2).
    // Even though the second compile also returned 2 pages, no further re-pass.
    expect(tailorSpy).toHaveBeenCalledTimes(2);
    // Total compile calls = exactly 2 (initial + one re-pass compile).
    expect(callCount()).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// 4. Missing X-Page-Count header → re-pass skipped, no error
// ---------------------------------------------------------------------------

describe("M4 page-count re-pass — skipped when X-Page-Count header is absent", () => {
  it("4: missing pageCount in CompileResult → re-pass never triggered, ok:true", async () => {
    // OK_NO_PAGE_COUNT has pageCount: undefined (simulates pre-redeploy service).
    const { fn: compileFn, callCount } = makeCompileReturning(OK_NO_PAGE_COUNT);
    const provider = new MockTailorProvider();
    const tailorSpy = vi.spyOn(provider, "tailorResume");

    setTestOverrides({ provider, compileFn });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD, targetLength: "one-page" });
    const res = await POST(req);

    // Must succeed without error.
    expect(res.status).toBe(200);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(true);

    // No re-pass: only one tailor call and one compile.
    expect(tailorSpy).toHaveBeenCalledTimes(1);
    expect(callCount()).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// 5. targetLength absent → re-pass skipped entirely
// ---------------------------------------------------------------------------

describe("M4 page-count re-pass — skipped when targetLength is absent", () => {
  it("5: no targetLength in request → only one tailor + one compile regardless of page count", async () => {
    // compileFn returns 2 pages, but no targetLength was requested.
    const { fn: compileFn, callCount } = makeCompileReturning(OK_2PAGES);
    const provider = new MockTailorProvider();
    const tailorSpy = vi.spyOn(provider, "tailorResume");

    setTestOverrides({ provider, compileFn });

    // No targetLength field in the request.
    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);

    expect(res.status).toBe(200);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(true);

    // No re-pass: behaviour identical to pre-M4.
    expect(tailorSpy).toHaveBeenCalledTimes(1);
    expect(callCount()).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// 6. Re-pass compile failure → falls back to original PDF (still ok:true)
// ---------------------------------------------------------------------------

describe("M4 page-count re-pass — compile failure falls back gracefully", () => {
  it("6: re-pass compile fails → response is still ok:true with original PDF", async () => {
    // Sequence: initial compile → 2-page ok, re-pass compile → fail.
    // Expected: route returns ok:true with original PDF (the 2-page result).
    const { fn: compileFn, callCount } = makeCompileSequence([OK_2PAGES, FAIL]);
    const provider = new MockTailorProvider();
    const tailorSpy = vi.spyOn(provider, "tailorResume");

    setTestOverrides({ provider, compileFn });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD, targetLength: "one-page" });
    const res = await POST(req);

    // Still ok:true — the original compile succeeded.
    expect(res.status).toBe(200);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(true);

    // Re-pass ran (tailor called twice, compile called twice).
    expect(tailorSpy).toHaveBeenCalledTimes(2);
    expect(callCount()).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// 7. Re-pass tailor failure → falls back to original PDF (still ok:true)
// ---------------------------------------------------------------------------

describe("M4 page-count re-pass — tailor failure falls back gracefully", () => {
  it("7: re-pass tailor throws → response is still ok:true with original PDF", async () => {
    // Initial compile: 2 pages. Re-pass tailor throws.
    // Route must still return ok:true using the original result.
    const { fn: compileFn, callCount } = makeCompileReturning(OK_2PAGES);

    // Override tailorResume to throw on the second call (the re-pass call).
    const provider = new MockTailorProvider();
    let tailorCallCount = 0;
    const originalTailorResume = provider.tailorResume.bind(provider);
    vi.spyOn(provider, "tailorResume").mockImplementation(async (input) => {
      tailorCallCount++;
      if (tailorCallCount >= 2) {
        throw new Error("Mock tailor failure during re-pass");
      }
      return originalTailorResume(input);
    });

    setTestOverrides({ provider, compileFn });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD, targetLength: "one-page" });
    const res = await POST(req);

    // Still ok:true — original compile succeeded, re-pass failed gracefully.
    expect(res.status).toBe(200);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(true);

    // Initial compile was called once; re-pass tailor threw, so re-pass compile
    // was not called (total compile calls = 1).
    expect(callCount()).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// 8. Independence from repair loop
// ---------------------------------------------------------------------------

describe("M4 page-count re-pass — independent of compile repair loop", () => {
  it("8: repair loop (1 use) + re-pass (1 use) produces ok:true with ≤4 total compiles", async () => {
    /**
     * Scenario:
     *   - Compile call 1: fails (422) → triggers M6 repair loop.
     *   - M6 repair: provider.repairLatex is called (NOT tailorResume). Compile call 2: ok,
     *     returns 2 pages → repair loop done; page-count triggers re-pass.
     *   - Re-pass: provider.tailorResume is called again. Compile call 3: ok, 2 pages.
     *   - Re-pass is done (ran once). Final result: ok:true.
     *
     * Total compile calls = 3 (initial + 1 repair + 1 re-pass ≤ 4 max).
     * The re-pass does NOT trigger again even though compile still returns 2 pages.
     *
     * Note: the M6 repair loop uses repairLatex (not tailorResume), so:
     *   - tailorResume call count = 2 (initial + re-pass)
     *   - repairLatex call count = 1 (one repair attempt)
     *   - compile call count = 3
     */
    const { fn: compileFn, callCount } = makeCompileSequence([FAIL, OK_2PAGES, OK_2PAGES]);
    const provider = new MockTailorProvider({ repairSucceedsOnAttempt: 1 });
    const tailorSpy = vi.spyOn(provider, "tailorResume");

    setTestOverrides({ provider, compileFn });

    const req = makeRequest({
      latex: GOOD_LATEX,
      jd: SAMPLE_JD,
      targetLength: "one-page",
    });
    const res = await POST(req);

    expect(res.status).toBe(200);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(true);

    // Total compile calls = 3 (≤ 4 max = repair_max(3) + repass_max(1)).
    expect(callCount()).toBe(3);
    expect(callCount()).toBeLessThanOrEqual(4);

    // tailorResume called twice: 1 initial + 1 re-pass.
    // (The repair attempt uses repairLatex, not tailorResume.)
    expect(tailorSpy).toHaveBeenCalledTimes(2);

    // One repair attempt was made (via repairLatex).
    expect(provider.repairCallCount).toBe(1);
  });
});
