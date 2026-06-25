/**
 * tests/api/repair-loop.test.ts — M6 verification gate: bounded compile repair
 * loop + sentinel integrity retry loop.
 *
 * ## Strategy
 *
 * This test exercises route.ts Step 7 (compile repair) and Step 5 (sentinel
 * retry) through the full POST /api/tailor handler. The compile function is
 * injected via `RouteOverrides.compileFn` (M6 addition) so tests can simulate
 * stateful "fails-then-succeeds" or "always-fails" behaviour without a fetch mock.
 *
 * The tailor layer uses MockTailorProvider with constructor options that control:
 *   - Whether repairLatex succeeds and on which attempt.
 *   - Whether the initial tailorResume emits an orphaned sentinel.
 *
 * Supabase auth is mocked (same pattern as tailor.route.test.ts).
 *
 * ## What is covered
 *
 * A. Compile repair — success:
 *    A1. Initial 422 + repair on attempt 1 → response ok:true, status 200.
 *    A2. Provider repairLatex received the compile log.
 *    A3. Exactly 2 compiles were made (initial + 1 repair).
 *    A4. Success response contains valid PDF base64 and keywords.
 *
 * B. Compile repair — exhaustion:
 *    B1. compile always 422 → response ok:false 422, EXACTLY ≤3 total compile calls.
 *    B2. Response body does NOT contain the raw compile log.
 *    B3. Response body is JSON ok:false.
 *    B4. ≤2 repair attempts were made before exhaustion.
 *
 * C. Compile repair — two failures then success:
 *    C1. Fails on calls 1+2, succeeds on call 3 → ok:true.
 *    C2. repairCallCount === 2.
 *
 * D. Sentinel integrity retry — success:
 *    D1. First tailorResume corrupt → retry → clean → compile succeeds → ok:true.
 *    D2. Compile only called once (after the clean retry).
 *
 * E. Sentinel integrity retry — exhaustion:
 *    E1. All tailorResume calls corrupt → ok:false, clean error.
 *    E2. Compile never called after sentinel exhaustion.
 *
 * F. Privacy:
 *    F1. console.error called for failures but log text NOT in any call.
 *    F2. Response body never contains the raw log string.
 *    F3. Log forwarded to provider only; not to console.
 *
 * G. Infrastructure error during initial compile → 503, no repair.
 *
 * H. Infrastructure error during repair compile → 503.
 *
 * I. Two loops remain independent.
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
// Supabase auth mock (same pattern as tailor.route.test.ts)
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
    // M7: persistence calls — return benign failures so the route degrades
    // gracefully (tailoringId: null) without blocking the PDF response.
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

/**
 * Minimal LaTeX that produces clean spans (same as tailor.route.test.ts).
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

const SAMPLE_JD = `We are looking for a Senior Software Engineer with experience in TypeScript,
React, and distributed systems.`;

/** Fake PDF bytes — starts with %PDF to pass the magic-byte check. */
const FAKE_PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]); // %PDF-1

/**
 * A fake compile error log — what Tectonic would emit.
 * This text must NEVER appear in the HTTP response or console.error output.
 */
const FAKE_LOG =
  "! Undefined control sequence.\n" +
  "l.12 \\badcommand\n" +
  "Error: compilation failed at line 12.";

const FAIL_RESULT: CompileResult = { ok: false, error: "LaTeX error", log: FAKE_LOG };
const OK_RESULT: CompileResult = { ok: true, pdfBytes: FAKE_PDF };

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
 * makeCompileFn — create a stateful compile function from a sequence of results.
 * The last element is repeated for any extra calls beyond the sequence length.
 *
 * Returns an object with `fn` (the CompileFn to inject) and `callCount`
 * (incremented on each call, readable for test assertions).
 *
 * Example: makeCompileFn([FAIL, FAIL, OK])
 *   Call 1 → FAIL, Call 2 → FAIL, Call 3+ → OK
 */
function makeCompileFn(results: CompileResult[]): { fn: CompileFn; callCount: number } {
  const state = { callCount: 0 };
  const fn: CompileFn = async (_tex: string): Promise<CompileResult> => {
    state.callCount++;
    const idx = Math.min(state.callCount - 1, results.length - 1);
    return results[idx];
  };
  // Return state as part of the same object for assertion convenience.
  // `state` is the same reference the closure closes over.
  return Object.assign(fn, state) as unknown as { fn: CompileFn; callCount: number };
}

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
// A. Compile repair — success on first repair attempt
// ---------------------------------------------------------------------------

describe("M6 compile repair — success on first repair attempt", () => {
  it("A1: returns 200 ok:true when first compile fails and repair+recompile succeeds", async () => {
    const capturedLogs: string[] = [];
    let callCount = 0;
    const compileFn: CompileFn = async (_tex) => {
      callCount++;
      return callCount === 1 ? FAIL_RESULT : OK_RESULT;
    };

    setTestOverrides({
      provider: new MockTailorProvider({
        repairSucceedsOnAttempt: 1,
        captureRepairLog: capturedLogs,
      }),
      compileFn,
    });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);

    expect(res.status).toBe(200);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(true);
  });

  it("A2: provider repairLatex received the compile log", async () => {
    const capturedLogs: string[] = [];
    let callCount = 0;
    const compileFn: CompileFn = async (_tex) => {
      callCount++;
      return callCount === 1 ? FAIL_RESULT : OK_RESULT;
    };

    setTestOverrides({
      provider: new MockTailorProvider({
        repairSucceedsOnAttempt: 1,
        captureRepairLog: capturedLogs,
      }),
      compileFn,
    });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    await POST(req);

    // repairLatex must have been called with the log.
    expect(capturedLogs.length).toBeGreaterThanOrEqual(1);
    expect(capturedLogs[0]).toBe(FAKE_LOG);
  });

  it("A3: exactly 2 compile calls were made (initial + 1 repair)", async () => {
    let callCount = 0;
    const compileFn: CompileFn = async (_tex) => {
      callCount++;
      return callCount === 1 ? FAIL_RESULT : OK_RESULT;
    };

    setTestOverrides({
      provider: new MockTailorProvider({ repairSucceedsOnAttempt: 1 }),
      compileFn,
    });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    await POST(req);

    expect(callCount).toBe(2);
  });

  it("A4: success response contains valid PDF base64 and keywords", async () => {
    let callCount = 0;
    const compileFn: CompileFn = async (_tex) => {
      callCount++;
      return callCount === 1 ? FAIL_RESULT : OK_RESULT;
    };

    setTestOverrides({
      provider: new MockTailorProvider({ repairSucceedsOnAttempt: 1 }),
      compileFn,
    });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);
    const body = (await res.json()) as TailorApiResponse;

    if (body.ok) {
      expect(typeof body.pdfBase64).toBe("string");
      expect(body.pdfBase64.length).toBeGreaterThan(0);
      const decoded = Buffer.from(body.pdfBase64, "base64");
      expect(decoded[0]).toBe(0x25); // %
      expect(decoded[1]).toBe(0x50); // P
      expect(typeof body.keywordAnalysis).toBe("object");
    } else {
      // Force the test to fail with a clear message if we got ok:false.
      expect(body.ok).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// B. Compile repair — exhaustion (always fails)
// ---------------------------------------------------------------------------

describe("M6 compile repair — exhaustion", () => {
  it("B1: returns 422 when compile always fails; ≤3 total compile calls", async () => {
    let callCount = 0;
    const compileFn: CompileFn = async (_tex) => { callCount++; return FAIL_RESULT; };

    setTestOverrides({
      provider: new MockTailorProvider({ repairSucceedsOnAttempt: 0 }),
      compileFn,
    });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);

    expect(res.status).toBe(422);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(false);

    // Total compile calls: 1 initial + ≤2 repair attempts = ≤3.
    expect(callCount).toBeLessThanOrEqual(3);
    expect(callCount).toBeGreaterThanOrEqual(1);
  });

  it("B2: exhaustion response does not contain the raw compile log", async () => {
    const compileFn: CompileFn = async (_tex) => FAIL_RESULT;

    setTestOverrides({
      provider: new MockTailorProvider({ repairSucceedsOnAttempt: 0 }),
      compileFn,
    });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);
    const body = (await res.json()) as TailorApiResponse;

    if (!body.ok) {
      // The raw log text must NOT appear in the response.
      expect(body.error).not.toContain("Undefined control sequence");
      expect(body.error).not.toContain("l.12");
      expect(body.error).not.toContain("\\badcommand");
      // But there must be a human-readable message.
      expect(body.error.length).toBeGreaterThan(10);
    } else {
      expect(body.ok).toBe(false); // force fail
    }
  });

  it("B3: response body is JSON with ok:false (not a raw string or trace)", async () => {
    const compileFn: CompileFn = async (_tex) => FAIL_RESULT;

    setTestOverrides({
      provider: new MockTailorProvider({ repairSucceedsOnAttempt: 0 }),
      compileFn,
    });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);
    const body = (await res.json()) as TailorApiResponse;

    expect(typeof body).toBe("object");
    expect(body.ok).toBe(false);
    if (!body.ok) {
      expect(typeof body.error).toBe("string");
      expect(body.error.length).toBeGreaterThan(0);
    }
  });

  it("B4: ≤2 repair attempts were made before exhaustion", async () => {
    const capturedLogs: string[] = [];
    const compileFn: CompileFn = async (_tex) => FAIL_RESULT;

    const provider = new MockTailorProvider({
      repairSucceedsOnAttempt: 0,
      captureRepairLog: capturedLogs,
    });

    setTestOverrides({ provider, compileFn });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    await POST(req);

    expect(provider.repairCallCount).toBeLessThanOrEqual(2);
  });
});

// ---------------------------------------------------------------------------
// C. Compile repair — two failures then success (attempt 2)
// ---------------------------------------------------------------------------

describe("M6 compile repair — success on second repair attempt", () => {
  it("C1: compile fails on calls 1 and 2, succeeds on call 3 → ok:true", async () => {
    let callCount = 0;
    const compileFn: CompileFn = async (_tex) => {
      callCount++;
      return callCount >= 3 ? OK_RESULT : FAIL_RESULT;
    };

    setTestOverrides({
      // repairSucceedsOnAttempt: 2 → fail on attempt 1, succeed on attempt 2
      provider: new MockTailorProvider({ repairSucceedsOnAttempt: 2 }),
      compileFn,
    });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);

    expect(res.status).toBe(200);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(true);
  });

  it("C2: exactly 2 repair attempts ran (repairCallCount === 2) and 3 compile calls total", async () => {
    let callCount = 0;
    const compileFn: CompileFn = async (_tex) => {
      callCount++;
      return callCount >= 3 ? OK_RESULT : FAIL_RESULT;
    };

    const provider = new MockTailorProvider({ repairSucceedsOnAttempt: 2 });
    setTestOverrides({ provider, compileFn });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    await POST(req);

    expect(provider.repairCallCount).toBe(2);
    expect(callCount).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// D. Sentinel integrity retry — success on second tailor attempt
// ---------------------------------------------------------------------------

describe("M6 sentinel integrity retry — success", () => {
  it("D1: first tailorResume emits corrupt sentinel → retry → clean → compile succeeds → ok:true", async () => {
    const compileFn: CompileFn = async (_tex) => OK_RESULT;

    setTestOverrides({
      // repairSentinelCorrupt: true → first tailorResume call emits ⟦X (orphaned)
      // Second call (retry) is clean because _tailorCallCount > 1
      provider: new MockTailorProvider({ repairSentinelCorrupt: true }),
      compileFn,
    });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);

    expect(res.status).toBe(200);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(true);
  });

  it("D2: compile is only called once (after the clean retry, not after the corrupt attempt)", async () => {
    let callCount = 0;
    const compileFn: CompileFn = async (_tex) => { callCount++; return OK_RESULT; };

    setTestOverrides({
      provider: new MockTailorProvider({ repairSentinelCorrupt: true }),
      compileFn,
    });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    await POST(req);

    // The corrupt attempt throws before compile is reached.
    // The clean retry succeeds and compile is called once.
    expect(callCount).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// E. Sentinel integrity retry — exhaustion
// ---------------------------------------------------------------------------

describe("M6 sentinel integrity retry — exhaustion", () => {
  it("E1: all tailorResume calls corrupt → ok:false, clean error, no internals in response", async () => {
    /**
     * To simulate a provider that ALWAYS corrupts, we create an inline provider
     * that always throws SentinelIntegrityError.
     */
    const { SentinelIntegrityError: SIE } = await import("@/lib/latex/encode");
    // Cast needed: inline object satisfies TailorProvider via structural typing,
    // with `repairLatex` absent (optional method).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const alwaysCorruptProvider: any = {
      tailorResume: async () => { throw new SIE(0, "⟦X"); },
    };

    let compileCallCount = 0;
    const compileFn: CompileFn = async (_tex) => { compileCallCount++; return OK_RESULT; };

    setTestOverrides({ provider: alwaysCorruptProvider, compileFn });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);

    expect(res.status).toBe(500);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(false);
    if (!body.ok) {
      // Must be a clean human-readable message — no internals.
      expect(body.error).not.toContain("SentinelIntegrityError");
      expect(body.error).not.toContain("⟦");
      expect(body.error).not.toContain("orphan");
      expect(body.error.length).toBeGreaterThan(10);
    }
  });

  it("E2: compile is not called after sentinel exhaustion", async () => {
    const { SentinelIntegrityError: SIE } = await import("@/lib/latex/encode");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const alwaysCorruptProvider: any = {
      tailorResume: async () => { throw new SIE(0, "⟦X"); },
    };

    let compileCallCount = 0;
    const compileFn: CompileFn = async (_tex) => { compileCallCount++; return OK_RESULT; };

    setTestOverrides({ provider: alwaysCorruptProvider, compileFn });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    await POST(req);

    // Compile must never be reached if tailor always fails.
    expect(compileCallCount).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// F. Privacy: compile log never appears in console.error or response
// ---------------------------------------------------------------------------

describe("M6 privacy — compile log not exposed", () => {
  it("F1: console.error is called for compile failures but not with the raw log text", async () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const compileFn: CompileFn = async (_tex) => FAIL_RESULT;
    setTestOverrides({
      provider: new MockTailorProvider({ repairSucceedsOnAttempt: 0 }),
      compileFn,
    });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    await POST(req);

    // console.error must have been called (we log category/count).
    expect(consoleSpy).toHaveBeenCalled();

    // But the raw log text must NOT appear in any console.error call.
    const allArgs = consoleSpy.mock.calls.flatMap((call) =>
      call.map((arg) => String(arg)),
    );
    const joined = allArgs.join("\n");
    expect(joined).not.toContain("Undefined control sequence");
    expect(joined).not.toContain("\\badcommand");
    expect(joined).not.toContain("l.12");
  });

  it("F2: response body never contains the raw log string on exhaustion", async () => {
    const compileFn: CompileFn = async (_tex) => FAIL_RESULT;
    setTestOverrides({
      provider: new MockTailorProvider({ repairSucceedsOnAttempt: 0 }),
      compileFn,
    });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);
    const text = await res.text();

    expect(text).not.toContain("Undefined control sequence");
    expect(text).not.toContain("\\badcommand");
    expect(text).not.toContain("l.12");
  });

  it("F3: repair log capture shows log was forwarded to provider only (not to console)", async () => {
    const capturedLogs: string[] = [];
    let callCount = 0;
    const compileFn: CompileFn = async (_tex) => {
      callCount++;
      return callCount === 1 ? FAIL_RESULT : OK_RESULT;
    };
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    setTestOverrides({
      provider: new MockTailorProvider({
        repairSucceedsOnAttempt: 1,
        captureRepairLog: capturedLogs,
      }),
      compileFn,
    });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    await POST(req);

    // Log was forwarded to the provider (provider received it).
    expect(capturedLogs[0]).toBe(FAKE_LOG);

    // But log was NOT written to console.error.
    const allConsoleArgs = consoleSpy.mock.calls.flatMap((call) =>
      call.map((arg) => String(arg)),
    );
    expect(allConsoleArgs.join("\n")).not.toContain(FAKE_LOG);
  });
});

// ---------------------------------------------------------------------------
// G. Infrastructure error during initial compile
// ---------------------------------------------------------------------------

describe("M6 infrastructure error during initial compile", () => {
  it("G1: compile throws (not 422) → 503, no repair attempted", async () => {
    const provider = new MockTailorProvider({ repairSucceedsOnAttempt: 1 });
    let compileCallCount = 0;

    const compileFn: CompileFn = async (_tex) => {
      compileCallCount++;
      throw new TypeError("fetch failed: ECONNREFUSED");
    };

    setTestOverrides({ provider, compileFn });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);

    expect(res.status).toBe(503);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(false);
    if (!body.ok) {
      expect(body.error).not.toContain("ECONNREFUSED");
    }

    // Only one compile call (no repair after infra error).
    expect(compileCallCount).toBe(1);
    // repairLatex was never called.
    expect(provider.repairCallCount).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// H. Infrastructure error during repair compile
// ---------------------------------------------------------------------------

describe("M6 infrastructure error during repair compile", () => {
  it("H1: first compile 422; repair provider succeeds; second compile throws → 503", async () => {
    let compileCallCount = 0;
    const compileFn: CompileFn = async (_tex) => {
      compileCallCount++;
      if (compileCallCount === 1) return FAIL_RESULT;
      throw new TypeError("fetch failed: ECONNREFUSED");
    };

    const provider = new MockTailorProvider({ repairSucceedsOnAttempt: 1 });
    setTestOverrides({ provider, compileFn });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);

    expect(res.status).toBe(503);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(false);
    if (!body.ok) {
      expect(body.error).not.toContain("ECONNREFUSED");
    }
  });
});

// ---------------------------------------------------------------------------
// I. Two loops remain independent (sentinel retry does not consume compile budget)
// ---------------------------------------------------------------------------

describe("M6 independence of sentinel retry and compile repair loops", () => {
  it("I1: sentinel retry (1 use) + compile repair (1 use) still succeeds → ok:true", async () => {
    /**
     * Scenario:
     * - First tailorResume emits corrupt sentinel → SentinelIntegrityError → sentinel retry.
     * - Second tailorResume is clean (corrupt flag only fires on call 1).
     * - Initial compile → 422 (triggers repair loop).
     * - Repair attempt 1 → success.
     * - Second compile → OK.
     *
     * Both loops consumed 1 slot each; neither is exhausted; result is ok:true.
     */
    let compileCallCount = 0;
    const compileFn: CompileFn = async (_tex) => {
      compileCallCount++;
      return compileCallCount === 1 ? FAIL_RESULT : OK_RESULT;
    };

    setTestOverrides({
      provider: new MockTailorProvider({
        repairSentinelCorrupt: true,  // first tailor call corrupts → sentinel retry
        repairSucceedsOnAttempt: 1,   // repair succeeds on first attempt
      }),
      compileFn,
    });

    const req = makeRequest({ latex: GOOD_LATEX, jd: SAMPLE_JD });
    const res = await POST(req);

    expect(res.status).toBe(200);
    const body = (await res.json()) as TailorApiResponse;
    expect(body.ok).toBe(true);
  });
});
