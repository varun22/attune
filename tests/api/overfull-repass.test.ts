/**
 * tests/api/overfull-repass.test.ts — Overfull \hbox shortening re-pass tests.
 *
 * Verifies that after a successful compile with material Overfull \hbox warnings,
 * the route runs exactly one shortening re-pass (via provider.shortenOverfull)
 * and recompiles once — mirroring the page-count re-pass pattern.
 *
 * ## What is tested
 *
 *  1. Re-pass triggered (overfullCount > 0 in compile result):
 *     - shortenOverfull is called exactly once.
 *     - recompile is called once (total compiles = 2: initial + re-pass).
 *     - Response is ok:true.
 *
 *  2. Re-pass NOT triggered when overfullCount is 0:
 *     - Only one compile. shortenOverfull never called.
 *
 *  3. Re-pass NOT triggered when overfullCount is undefined (header absent / pre-deploy):
 *     - Only one compile. shortenOverfull never called.
 *
 *  4. Re-pass runs EXACTLY ONCE even when re-pass compile also returns overfull:
 *     - No second iteration (bounded re-pass).
 *
 *  5. Re-pass compile failure → falls back to original PDF (still ok:true).
 *
 *  6. Re-pass shorten failure (provider throws) → falls back, still ok:true.
 *
 *  7. Provider has no shortenOverfull method → re-pass skipped, still ok:true.
 *
 *  8. Independence from the repair loop and page-count re-pass:
 *     - A request that also uses a repair attempt still results in at most 1
 *       shortening re-pass and total compiles within bounds.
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
// Supabase auth mock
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

function makeCompileReturning(result: CompileResult): { fn: CompileFn; callCount: () => number } {
  let count = 0;
  const fn: CompileFn = async (_tex) => { count++; return result; };
  return { fn, callCount: () => count };
}

function makeCompileSequence(results: CompileResult[]): { fn: CompileFn; callCount: () => number } {
  let count = 0;
  const fn: CompileFn = async (_tex) => {
    count++;
    return results[Math.min(count - 1, results.length - 1)];
  };
  return { fn, callCount: () => count };
}

/** Compile result: success with material overfulls (3 lines, max 12.45 pt). */
const OK_OVERFULL: CompileResult = {
  ok: true,
  pdfBytes: FAKE_PDF,
  overfullCount: 3,
  overfullMaxPt: 12.45,
};

/** Compile result: success with NO overfulls above threshold. */
const OK_NO_OVERFULL: CompileResult = {
  ok: true,
  pdfBytes: FAKE_PDF,
  overfullCount: 0,
};

/** Compile result: success with overfullCount undefined (header absent / pre-deploy). */
const OK_NO_OVERFULL_HEADER: CompileResult = {
  ok: true,
  pdfBytes: FAKE_PDF,
};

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
// 1. Re-pass triggered (overfullCount > 0)
// ---------------------------------------------------------------------------

describe("Overfull re-pass — triggered when overfullCount > 0", () => {
  it("1: shortenOverfull called once and recompile called once when overfull is detected", async () => {
    const { fn: compileFn, callCount } = makeCompileReturning(OK_OVERFULL);
    const provider = new MockTailorProvider();
    const shortenSpy = vi.spyOn(provider, "shortenOverfull");

    setTestOverrides({ provider, compileFn });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);

    expect(res.status).toBe(200);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(true);

    // shortenOverfull called exactly once (one-shot re-pass).
    expect(shortenSpy).toHaveBeenCalledTimes(1);
    // Total compiles = 2 (initial + one re-pass compile).
    expect(callCount()).toBe(2);
  });

  it("1b: re-pass passes the correct overfull count and maxPt to shortenOverfull", async () => {
    const { fn: compileFn } = makeCompileReturning(OK_OVERFULL);
    const provider = new MockTailorProvider();
    const shortenSpy = vi.spyOn(provider, "shortenOverfull");

    setTestOverrides({ provider, compileFn });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    await POST(req);

    expect(shortenSpy).toHaveBeenCalledTimes(1);
    const [shortenInput] = shortenSpy.mock.calls[0];
    expect(shortenInput.overfullCount).toBe(3);
    expect(shortenInput.overfullMaxPt).toBe(12.45);
  });
});

// ---------------------------------------------------------------------------
// 2. Re-pass NOT triggered when overfullCount is 0
// ---------------------------------------------------------------------------

describe("Overfull re-pass — skipped when overfullCount is 0", () => {
  it("2: no re-pass when compile returns overfullCount=0 (none above threshold)", async () => {
    const { fn: compileFn, callCount } = makeCompileReturning(OK_NO_OVERFULL);
    const provider = new MockTailorProvider();
    const shortenSpy = vi.spyOn(provider, "shortenOverfull");

    setTestOverrides({ provider, compileFn });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);

    expect(res.status).toBe(200);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(true);

    // No re-pass: shortenOverfull never called.
    expect(shortenSpy).not.toHaveBeenCalled();
    expect(callCount()).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// 3. Re-pass NOT triggered when overfullCount is undefined (header absent)
// ---------------------------------------------------------------------------

describe("Overfull re-pass — skipped when overfullCount header is absent", () => {
  it("3: missing overfullCount in CompileResult → re-pass skipped, ok:true", async () => {
    const { fn: compileFn, callCount } = makeCompileReturning(OK_NO_OVERFULL_HEADER);
    const provider = new MockTailorProvider();
    const shortenSpy = vi.spyOn(provider, "shortenOverfull");

    setTestOverrides({ provider, compileFn });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);

    expect(res.status).toBe(200);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(true);

    expect(shortenSpy).not.toHaveBeenCalled();
    expect(callCount()).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// 4. Re-pass runs AT MOST ONCE (not a loop)
// ---------------------------------------------------------------------------

describe("Overfull re-pass — runs AT MOST ONCE (not a loop)", () => {
  it("4: even when re-pass compile also returns overfull, no second re-pass", async () => {
    // Both compiles return overfull warnings. The re-pass should only run once.
    const { fn: compileFn, callCount } = makeCompileReturning(OK_OVERFULL);
    const provider = new MockTailorProvider();
    const shortenSpy = vi.spyOn(provider, "shortenOverfull");

    setTestOverrides({ provider, compileFn });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);

    expect(res.status).toBe(200);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(true);

    // Shorten called exactly once (no second iteration even though re-pass compile
    // also returned overfull).
    expect(shortenSpy).toHaveBeenCalledTimes(1);
    // Total compiles = 2 exactly.
    expect(callCount()).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// 5. Re-pass compile failure → falls back gracefully (still ok:true)
// ---------------------------------------------------------------------------

describe("Overfull re-pass — compile failure falls back gracefully", () => {
  it("5: re-pass compile fails → response is still ok:true with original PDF", async () => {
    // Sequence: initial compile → overfull ok, re-pass compile → fail.
    const { fn: compileFn, callCount } = makeCompileSequence([OK_OVERFULL, FAIL]);
    const provider = new MockTailorProvider();
    const shortenSpy = vi.spyOn(provider, "shortenOverfull");

    setTestOverrides({ provider, compileFn });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);

    // Still ok:true — original compile succeeded, re-pass compile failure is handled.
    expect(res.status).toBe(200);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(true);

    // Re-pass was attempted (shorten called once, compile called twice).
    expect(shortenSpy).toHaveBeenCalledTimes(1);
    expect(callCount()).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// 6. Re-pass shorten failure → falls back gracefully (still ok:true)
// ---------------------------------------------------------------------------

describe("Overfull re-pass — shorten failure falls back gracefully", () => {
  it("6: provider.shortenOverfull throws → response is still ok:true with original PDF", async () => {
    const { fn: compileFn, callCount } = makeCompileReturning(OK_OVERFULL);

    const provider = new MockTailorProvider();
    vi.spyOn(provider, "shortenOverfull").mockRejectedValue(
      new Error("Mock shorten failure"),
    );

    setTestOverrides({ provider, compileFn });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);

    // Still ok:true — shorten threw, original compile result used.
    expect(res.status).toBe(200);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(true);

    // shorten was called (and threw). No recompile should happen after a shorten failure.
    expect(callCount()).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// 7. Provider has no shortenOverfull method → re-pass skipped
// ---------------------------------------------------------------------------

describe("Overfull re-pass — skipped when provider has no shortenOverfull", () => {
  it("7: provider without shortenOverfull → re-pass skipped, ok:true", async () => {
    const { fn: compileFn, callCount } = makeCompileReturning(OK_OVERFULL);

    // Use a MockTailorProvider but override shortenOverfull with undefined
    // using Object.defineProperty so it shadows the prototype method on this instance.
    const provider = new MockTailorProvider();
    // Shadow the inherited shortenOverfull on this specific instance with undefined.
    // This is the only reliable way to test the `typeof provider.shortenOverfull !== "function"`
    // path without creating a separate class hierarchy.
    Object.defineProperty(provider, "shortenOverfull", {
      value: undefined,
      writable: true,
      configurable: true,
    });

    setTestOverrides({ provider, compileFn });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);

    expect(res.status).toBe(200);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(true);

    // No re-pass compile: only 1 compile total (shortenOverfull is not a function,
    // so the overfull re-pass block is skipped).
    expect(callCount()).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// 8. Independence from repair loop and page-count re-pass
// ---------------------------------------------------------------------------

describe("Overfull re-pass — independent of compile repair loop", () => {
  it("8: repair loop (1 use) + overfull re-pass (1 use) → ok:true with ≤ 4 total compiles", async () => {
    /**
     * Scenario:
     *   - Compile call 1: fails (422) → triggers M6 repair loop.
     *   - M6 repair: provider.repairLatex called. Compile call 2: ok, returns overfull.
     *   - Overfull re-pass: provider.shortenOverfull called. Compile call 3: ok, clean.
     *   - Done. Total compiles = 3 (≤ 4 max).
     *
     * tailorResume call count = 1 (initial only — repair uses repairLatex; shorten uses shortenOverfull).
     * repairLatex call count = 1.
     * shortenOverfull call count = 1.
     * compile call count = 3.
     */
    const { fn: compileFn, callCount } = makeCompileSequence([FAIL, OK_OVERFULL, OK_NO_OVERFULL_HEADER]);
    const provider = new MockTailorProvider({ repairSucceedsOnAttempt: 1 });
    const tailorSpy = vi.spyOn(provider, "tailorResume");
    const shortenSpy = vi.spyOn(provider, "shortenOverfull");

    setTestOverrides({ provider, compileFn });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);

    expect(res.status).toBe(200);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(true);

    // Compile calls = 3 (initial fail + 1 repair + 1 overfull re-pass).
    expect(callCount()).toBe(3);
    expect(callCount()).toBeLessThanOrEqual(4);

    // tailorResume called once (initial).
    expect(tailorSpy).toHaveBeenCalledTimes(1);

    // Repair called once.
    expect(provider.repairCallCount).toBe(1);

    // Overfull shorten called once.
    expect(shortenSpy).toHaveBeenCalledTimes(1);
    expect(provider.shortenCallCount).toBe(1);
  });
});
