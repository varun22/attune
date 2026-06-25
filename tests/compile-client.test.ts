/**
 * tests/compile-client.test.ts — M2 verification gate (Vitest layer).
 *
 * Tests the lib/compile/client.ts logic by injecting a fake config (no
 * process.env, no lib/env import needed) and mocking global fetch.
 *
 * Covers:
 *   - 200 + valid PDF bytes → CompileResult { ok: true, pdfBytes }
 *   - 200 + non-PDF body → throws (magic byte sanity check)
 *   - 422 → CompileResult { ok: false, error, log }
 *   - 401 → throws (infrastructure error)
 *   - 5xx → throws (infrastructure error)
 *   - startsWithPdfMagic helper — boundary cases
 *
 * @vitest-environment node
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { compile, startsWithPdfMagic, parsePageCount, parseNonNegativeInt, parsePositiveFloat } from "@/lib/compile/client";
import type { CompileClientConfig } from "@/lib/compile/client";

// ---------------------------------------------------------------------------
// Shared test config — injected into compile() so lib/env is never loaded
// ---------------------------------------------------------------------------

const TEST_CONFIG: CompileClientConfig = {
  serviceUrl: "https://compile.example.com",
  serviceToken: "test-token",
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const GOOD_TEX = String.raw`\documentclass{article}\begin{document}Hello\end{document}`;
const FAKE_PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]); // %PDF-1.4
const FAKE_LOG = "Error: undefined control sequence at line 3";

function mockFetch(
  status: number,
  body: BodyInit | null,
  contentType: string
): void {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(body, {
        status,
        headers: { "Content-Type": contentType },
      })
    )
  );
}

// ---------------------------------------------------------------------------
// Setup / teardown
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// startsWithPdfMagic helper
// ---------------------------------------------------------------------------

describe("startsWithPdfMagic", () => {
  it("returns true for %PDF prefix", () => {
    expect(startsWithPdfMagic(new Uint8Array([0x25, 0x50, 0x44, 0x46]))).toBe(
      true
    );
  });

  it("returns false for non-PDF bytes", () => {
    expect(
      startsWithPdfMagic(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))
    ).toBe(false); // PNG header
  });

  it("returns false for empty array", () => {
    expect(startsWithPdfMagic(new Uint8Array([]))).toBe(false);
  });

  it("returns false for partial PDF prefix (3 bytes)", () => {
    expect(startsWithPdfMagic(new Uint8Array([0x25, 0x50, 0x44]))).toBe(false);
  });

  it("handles a realistic PDF header (longer sequence)", () => {
    expect(startsWithPdfMagic(FAKE_PDF)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// compile() — success path
// ---------------------------------------------------------------------------

describe("compile() — success path", () => {
  it("returns ok:true and pdfBytes when service responds 200 + PDF", async () => {
    mockFetch(200, FAKE_PDF, "application/pdf");
    const result = await compile(GOOD_TEX, TEST_CONFIG);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.pdfBytes).toBeInstanceOf(Uint8Array);
      expect(result.pdfBytes[0]).toBe(0x25); // %
      expect(result.pdfBytes[1]).toBe(0x50); // P
    }
  });

  it("pdfBytes start with %PDF magic", async () => {
    mockFetch(200, FAKE_PDF, "application/pdf");
    const result = await compile(GOOD_TEX, TEST_CONFIG);
    if (result.ok) {
      expect(startsWithPdfMagic(result.pdfBytes)).toBe(true);
    }
  });

  it("sends POST to /compile endpoint", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(FAKE_PDF, {
        status: 200,
        headers: { "Content-Type": "application/pdf" },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    await compile(GOOD_TEX, TEST_CONFIG);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://compile.example.com/compile");
  });

  it("sends Authorization: Bearer header with correct token", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(FAKE_PDF, {
        status: 200,
        headers: { "Content-Type": "application/pdf" },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    await compile(GOOD_TEX, TEST_CONFIG);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers["Authorization"]).toBe("Bearer test-token");
  });

  it("sends Content-Type: application/json", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(FAKE_PDF, {
        status: 200,
        headers: { "Content-Type": "application/pdf" },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    await compile(GOOD_TEX, TEST_CONFIG);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers["Content-Type"]).toBe("application/json");
  });

  it("sends tex in the JSON body", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(FAKE_PDF, {
        status: 200,
        headers: { "Content-Type": "application/pdf" },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    await compile(GOOD_TEX, TEST_CONFIG);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const parsed = JSON.parse(init.body as string) as { tex: string };
    expect(parsed.tex).toBe(GOOD_TEX);
  });

  it("strips trailing slash from serviceUrl before appending /compile", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(FAKE_PDF, {
        status: 200,
        headers: { "Content-Type": "application/pdf" },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const configWithSlash: CompileClientConfig = {
      ...TEST_CONFIG,
      serviceUrl: "https://compile.example.com/",
    };
    await compile(GOOD_TEX, configWithSlash);
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    // Should not produce double slash
    expect(url).toBe("https://compile.example.com/compile");
  });
});

// ---------------------------------------------------------------------------
// compile() — magic byte sanity check on 200 responses
// ---------------------------------------------------------------------------

describe("compile() — magic byte check on 200 response", () => {
  it("throws when 200 response is not a PDF", async () => {
    const notPdf = new Uint8Array([0x89, 0x50, 0x4e, 0x47]); // PNG
    mockFetch(200, notPdf, "application/pdf");
    await expect(compile(GOOD_TEX, TEST_CONFIG)).rejects.toThrow(
      /not a valid PDF/i
    );
  });

  it("throws when 200 response body is empty", async () => {
    mockFetch(200, new Uint8Array([]), "application/pdf");
    await expect(compile(GOOD_TEX, TEST_CONFIG)).rejects.toThrow(
      /not a valid PDF/i
    );
  });
});

// ---------------------------------------------------------------------------
// compile() — 422 failure path
// ---------------------------------------------------------------------------

describe("compile() — 422 failure path", () => {
  it("returns ok:false on 422", async () => {
    mockFetch(
      422,
      JSON.stringify({ error: "LaTeX compilation failed", log: FAKE_LOG }),
      "application/json"
    );
    const result = await compile(GOOD_TEX, TEST_CONFIG);
    expect(result.ok).toBe(false);
  });

  it("returns error and log fields on 422", async () => {
    mockFetch(
      422,
      JSON.stringify({ error: "LaTeX compilation failed", log: FAKE_LOG }),
      "application/json"
    );
    const result = await compile(GOOD_TEX, TEST_CONFIG);
    if (!result.ok) {
      expect(result.error).toBe("LaTeX compilation failed");
      expect(result.log).toBe(FAKE_LOG);
    }
  });

  it("log is non-empty on 422", async () => {
    mockFetch(
      422,
      JSON.stringify({ error: "LaTeX compilation failed", log: FAKE_LOG }),
      "application/json"
    );
    const result = await compile(GOOD_TEX, TEST_CONFIG);
    if (!result.ok) {
      expect(result.log.length).toBeGreaterThan(0);
    }
  });

  it("provides default error text when 422 body omits error field", async () => {
    mockFetch(422, JSON.stringify({ log: FAKE_LOG }), "application/json");
    const result = await compile(GOOD_TEX, TEST_CONFIG);
    if (!result.ok) {
      expect(result.error).toBeTruthy();
    }
  });

  it("provides empty string log when 422 body omits log field", async () => {
    mockFetch(
      422,
      JSON.stringify({ error: "compile failed" }),
      "application/json"
    );
    const result = await compile(GOOD_TEX, TEST_CONFIG);
    if (!result.ok) {
      expect(typeof result.log).toBe("string");
    }
  });
});

// ---------------------------------------------------------------------------
// compile() — infrastructure errors (throw, not ok:false)
// ---------------------------------------------------------------------------

describe("compile() — infrastructure errors throw", () => {
  it("throws on 401 (auth error — caller must not run repair loop)", async () => {
    mockFetch(401, null, "text/plain");
    await expect(compile(GOOD_TEX, TEST_CONFIG)).rejects.toThrow(/401/);
  });

  it("throws on 500 (service error — not a LaTeX error)", async () => {
    mockFetch(500, "Internal Server Error", "text/plain");
    await expect(compile(GOOD_TEX, TEST_CONFIG)).rejects.toThrow(/500/);
  });

  it("throws on 413 (payload too large)", async () => {
    mockFetch(
      413,
      JSON.stringify({ error: "tex too large" }),
      "application/json"
    );
    await expect(compile(GOOD_TEX, TEST_CONFIG)).rejects.toThrow(/413/);
  });

  it("propagates fetch network errors unchanged", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("fetch failed"))
    );
    await expect(compile(GOOD_TEX, TEST_CONFIG)).rejects.toThrow("fetch failed");
  });
});

// ---------------------------------------------------------------------------
// M4: parsePageCount helper
// ---------------------------------------------------------------------------

describe("parsePageCount — M4 X-Page-Count header parsing", () => {
  it("returns undefined for null (header absent — pre-redeploy compile service)", () => {
    expect(parsePageCount(null)).toBeUndefined();
  });

  it("returns the integer value for a valid page count string", () => {
    expect(parsePageCount("1")).toBe(1);
    expect(parsePageCount("2")).toBe(2);
    expect(parsePageCount("10")).toBe(10);
  });

  it("returns undefined for '0' (zero is not a valid page count)", () => {
    expect(parsePageCount("0")).toBeUndefined();
  });

  it("returns undefined for negative values", () => {
    expect(parsePageCount("-1")).toBeUndefined();
  });

  it("returns undefined for non-numeric strings", () => {
    expect(parsePageCount("abc")).toBeUndefined();
    expect(parsePageCount("")).toBeUndefined();
  });

  it("returns undefined for decimal values (must be integer)", () => {
    expect(parsePageCount("1.5")).toBeUndefined();
  });

  it("returns undefined for Infinity / NaN strings", () => {
    expect(parsePageCount("Infinity")).toBeUndefined();
    expect(parsePageCount("NaN")).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// M4: compile() returns pageCount from X-Page-Count header
// ---------------------------------------------------------------------------

describe("compile() — M4 pageCount in CompileResult", () => {
  it("includes pageCount in ok:true result when X-Page-Count header is present", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(FAKE_PDF, {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "X-Page-Count": "1",
        },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await compile(GOOD_TEX, TEST_CONFIG);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.pageCount).toBe(1);
    }
  });

  it("pageCount is undefined when X-Page-Count header is absent (pre-redeploy)", async () => {
    // Regular mockFetch — no X-Page-Count header.
    mockFetch(200, FAKE_PDF, "application/pdf");
    const result = await compile(GOOD_TEX, TEST_CONFIG);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.pageCount).toBeUndefined();
    }
  });

  it("pageCount is undefined when X-Page-Count header is '0'", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(FAKE_PDF, {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "X-Page-Count": "0",
        },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await compile(GOOD_TEX, TEST_CONFIG);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.pageCount).toBeUndefined();
    }
  });

  it("pageCount reflects multi-page count correctly", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(FAKE_PDF, {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "X-Page-Count": "3",
        },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await compile(GOOD_TEX, TEST_CONFIG);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.pageCount).toBe(3);
    }
  });
});

// ---------------------------------------------------------------------------
// parseNonNegativeInt helper (overfull count header)
// ---------------------------------------------------------------------------

describe("parseNonNegativeInt — X-Overfull-Count header parsing", () => {
  it("returns undefined for null (header absent)", () => {
    expect(parseNonNegativeInt(null)).toBeUndefined();
  });

  it("returns 0 for '0' (zero is valid: no overfulls above threshold)", () => {
    expect(parseNonNegativeInt("0")).toBe(0);
  });

  it("returns positive integers correctly", () => {
    expect(parseNonNegativeInt("1")).toBe(1);
    expect(parseNonNegativeInt("5")).toBe(5);
    expect(parseNonNegativeInt("99")).toBe(99);
  });

  it("returns undefined for negative values", () => {
    expect(parseNonNegativeInt("-1")).toBeUndefined();
  });

  it("returns undefined for non-integer values", () => {
    expect(parseNonNegativeInt("1.5")).toBeUndefined();
    expect(parseNonNegativeInt("abc")).toBeUndefined();
    expect(parseNonNegativeInt("")).toBeUndefined();
  });

  it("returns undefined for Infinity / NaN", () => {
    expect(parseNonNegativeInt("Infinity")).toBeUndefined();
    expect(parseNonNegativeInt("NaN")).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// parsePositiveFloat helper (overfull max pt header)
// ---------------------------------------------------------------------------

describe("parsePositiveFloat — X-Overfull-Max-Pt header parsing", () => {
  it("returns undefined for null (header absent)", () => {
    expect(parsePositiveFloat(null)).toBeUndefined();
  });

  it("returns undefined for '0' (zero is not positive)", () => {
    expect(parsePositiveFloat("0")).toBeUndefined();
  });

  it("returns undefined for negative values", () => {
    expect(parsePositiveFloat("-1")).toBeUndefined();
    expect(parsePositiveFloat("-0.5")).toBeUndefined();
  });

  it("returns positive floats correctly", () => {
    expect(parsePositiveFloat("5.0")).toBe(5.0);
    expect(parsePositiveFloat("12.45")).toBe(12.45);
    expect(parsePositiveFloat("0.01")).toBe(0.01);
    expect(parsePositiveFloat("100")).toBe(100);
  });

  it("returns undefined for non-numeric strings", () => {
    expect(parsePositiveFloat("abc")).toBeUndefined();
    expect(parsePositiveFloat("")).toBeUndefined();
  });

  it("returns undefined for Infinity / NaN", () => {
    expect(parsePositiveFloat("Infinity")).toBeUndefined();
    expect(parsePositiveFloat("NaN")).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// compile() returns overfullCount and overfullMaxPt from response headers
// ---------------------------------------------------------------------------

describe("compile() — overfull headers in CompileResult", () => {
  it("includes overfullCount and overfullMaxPt when both headers are present", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(FAKE_PDF, {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "X-Overfull-Count": "3",
          "X-Overfull-Max-Pt": "12.45",
        },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await compile(GOOD_TEX, TEST_CONFIG);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.overfullCount).toBe(3);
      expect(result.overfullMaxPt).toBe(12.45);
    }
  });

  it("overfullCount and overfullMaxPt are undefined when headers are absent", async () => {
    mockFetch(200, FAKE_PDF, "application/pdf");
    const result = await compile(GOOD_TEX, TEST_CONFIG);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.overfullCount).toBeUndefined();
      expect(result.overfullMaxPt).toBeUndefined();
    }
  });

  it("overfullCount is 0 when X-Overfull-Count is '0' (none above threshold)", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(FAKE_PDF, {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "X-Overfull-Count": "0",
          "X-Overfull-Max-Pt": "0",
        },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await compile(GOOD_TEX, TEST_CONFIG);
    expect(result.ok).toBe(true);
    if (result.ok) {
      // 0 is valid for overfullCount (no material overfulls — below threshold)
      expect(result.overfullCount).toBe(0);
      // 0 is invalid for overfullMaxPt (not positive)
      expect(result.overfullMaxPt).toBeUndefined();
    }
  });

  it("can carry all three headers (pageCount + overfull) simultaneously", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(FAKE_PDF, {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "X-Page-Count": "2",
          "X-Overfull-Count": "1",
          "X-Overfull-Max-Pt": "6.00",
        },
      })
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await compile(GOOD_TEX, TEST_CONFIG);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.pageCount).toBe(2);
      expect(result.overfullCount).toBe(1);
      expect(result.overfullMaxPt).toBe(6.0);
    }
  });
});
