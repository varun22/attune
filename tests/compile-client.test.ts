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
import { compile, startsWithPdfMagic } from "@/lib/compile/client";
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
