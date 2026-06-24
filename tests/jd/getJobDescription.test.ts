/**
 * tests/jd/getJobDescription.test.ts — Unit tests for lib/jd/getJobDescription.ts.
 *
 * Covers:
 *   - cleanAndCapJd: whitespace collapse, trim, truncation at word boundary.
 *   - capAtWordBoundary: boundary cases.
 *   - getJobDescription (text path): delegates to cleanAndCapJd correctly.
 *   - getJobDescription (url path): throws NotImplementedError (v2 stub).
 *   - JD_CHAR_CAP is re-exported and matches the prompt.ts value.
 *
 * @vitest-environment node
 */

import { describe, it, expect } from "vitest";
import {
  getJobDescription,
  cleanAndCapJd,
  capAtWordBoundary,
  NotImplementedError,
  JD_CHAR_CAP,
} from "@/lib/jd/getJobDescription";
import { JD_CHAR_CAP as PROMPT_JD_CHAR_CAP } from "@/lib/tailor/prompt";

// ---------------------------------------------------------------------------
// JD_CHAR_CAP re-export
// ---------------------------------------------------------------------------

describe("JD_CHAR_CAP", () => {
  it("is re-exported from lib/jd/getJobDescription", () => {
    expect(typeof JD_CHAR_CAP).toBe("number");
    expect(JD_CHAR_CAP).toBeGreaterThan(0);
  });

  it("matches the value in lib/tailor/prompt.ts (single source of truth)", () => {
    expect(JD_CHAR_CAP).toBe(PROMPT_JD_CHAR_CAP);
  });
});

// ---------------------------------------------------------------------------
// capAtWordBoundary
// ---------------------------------------------------------------------------

describe("capAtWordBoundary", () => {
  it("returns the input unchanged when it is shorter than the cap", () => {
    expect(capAtWordBoundary("hello world", 100)).toBe("hello world");
  });

  it("returns the input unchanged when it is exactly the cap length", () => {
    const text = "a".repeat(100);
    expect(capAtWordBoundary(text, 100)).toBe(text);
  });

  it("truncates and appends [truncated] when over the cap", () => {
    const text = "word ".repeat(20); // 100 chars
    const result = capAtWordBoundary(text, 50);
    expect(result.length).toBeLessThanOrEqual(50 + " [truncated]".length);
    expect(result).toContain("[truncated]");
  });

  it("snaps to the last word boundary when space is within the last 20% of cap", () => {
    // cap=100, space at position 85 (within last 20%) → should break at space.
    const prefix = "a ".repeat(42) + "b"; // exactly 85 chars ("a " × 42 = 84, + "b" = 85)
    const suffix = "ccccccccccccccccccc"; // 19 chars, total = 104
    const text = prefix + suffix;
    expect(text.length).toBeGreaterThan(100);
    const result = capAtWordBoundary(text, 100);
    // Should break before "ccccc..." and add [truncated].
    expect(result).toContain("[truncated]");
    expect(result).not.toContain("ccc");
  });

  it("falls back to hard truncation when no space exists within the last 20%", () => {
    // All 'a' characters — no spaces — so hard cut.
    const text = "a".repeat(120);
    const result = capAtWordBoundary(text, 100);
    expect(result).toBe("a".repeat(100) + " [truncated]");
  });

  it("handles empty string", () => {
    expect(capAtWordBoundary("", 100)).toBe("");
  });
});

// ---------------------------------------------------------------------------
// cleanAndCapJd
// ---------------------------------------------------------------------------

describe("cleanAndCapJd", () => {
  it("collapses multiple spaces to a single space", () => {
    expect(cleanAndCapJd("hello   world")).toBe("hello world");
  });

  it("collapses newlines to a single space", () => {
    expect(cleanAndCapJd("hello\nworld")).toBe("hello world");
  });

  it("collapses mixed whitespace (tabs, newlines, spaces)", () => {
    expect(cleanAndCapJd("hello\t\n\r world\n")).toBe("hello world");
  });

  it("trims leading whitespace", () => {
    expect(cleanAndCapJd("   hello")).toBe("hello");
  });

  it("trims trailing whitespace", () => {
    expect(cleanAndCapJd("hello   ")).toBe("hello");
  });

  it("returns an empty string for blank input", () => {
    expect(cleanAndCapJd("")).toBe("");
  });

  it("returns an empty string for whitespace-only input", () => {
    expect(cleanAndCapJd("   \n\t  ")).toBe("");
  });

  it("returns a short JD unchanged (no cap applied)", () => {
    const jd = "Looking for a TypeScript engineer.";
    expect(cleanAndCapJd(jd)).toBe(jd);
  });

  it("truncates a JD that exceeds JD_CHAR_CAP characters", () => {
    const longJd = "word ".repeat(JD_CHAR_CAP); // way over the cap
    const result = cleanAndCapJd(longJd);
    expect(result.length).toBeLessThanOrEqual(JD_CHAR_CAP + " [truncated]".length);
    expect(result).toContain("[truncated]");
  });

  it("cleans whitespace before applying the cap", () => {
    // If we have a string that would be over-cap only with double spaces,
    // after cleaning it may fall under the cap.
    const jd = "hello  world  foo  bar"; // 22 chars with double spaces
    // After cleaning: "hello world foo bar" — 19 chars (under any real cap).
    expect(cleanAndCapJd(jd)).toBe("hello world foo bar");
  });
});

// ---------------------------------------------------------------------------
// getJobDescription — text path
// ---------------------------------------------------------------------------

describe("getJobDescription — text path", () => {
  it("resolves with the cleaned JD for a simple text input", async () => {
    const result = await getJobDescription({
      type: "text",
      content: "  Looking for a TypeScript   engineer.  ",
    });
    expect(result).toBe("Looking for a TypeScript engineer.");
  });

  it("resolves with an empty string for blank text content", async () => {
    const result = await getJobDescription({ type: "text", content: "   " });
    expect(result).toBe("");
  });

  it("applies the JD_CHAR_CAP ceiling to long text inputs", async () => {
    const longContent = "important keyword ".repeat(JD_CHAR_CAP);
    const result = await getJobDescription({ type: "text", content: longContent });
    expect(result.length).toBeLessThanOrEqual(JD_CHAR_CAP + " [truncated]".length);
    expect(result).toContain("[truncated]");
  });

  it("preserves meaningful content in a realistic JD", async () => {
    const jd = `We are looking for a Senior Software Engineer with experience in TypeScript,
React, and distributed systems. You will design scalable microservices and mentor
junior engineers. Strong expertise in cloud-native architectures (AWS, GCP) required.`;
    const result = await getJobDescription({ type: "text", content: jd });
    expect(result).toContain("TypeScript");
    expect(result).toContain("distributed systems");
    expect(result).not.toMatch(/\s{2,}/); // no double spaces after cleaning
  });
});

// ---------------------------------------------------------------------------
// getJobDescription — url path (v2 stub)
// ---------------------------------------------------------------------------

describe("getJobDescription — url path (v2 stub)", () => {
  it("throws NotImplementedError for url inputs", async () => {
    await expect(
      getJobDescription({ type: "url", url: "https://example.com/jobs/123" }),
    ).rejects.toThrow(NotImplementedError);
  });

  it("error message mentions v1 and suggests text input", async () => {
    await expect(
      getJobDescription({ type: "url", url: "https://example.com/jobs/123" }),
    ).rejects.toThrow(/v1/i);
  });

  it("does not make any network calls for url input", async () => {
    // We verify this by checking that no fetch was called.
    // (No vi.stubGlobal("fetch") means the real fetch would be called if the
    // stub path weren't there. Since NotImplementedError is thrown before any
    // await on a network call, this test proves it.)
    const originalFetch = globalThis.fetch;
    let fetchCalled = false;
    globalThis.fetch = async (..._args: Parameters<typeof fetch>) => {
      fetchCalled = true;
      return new Response();
    };
    try {
      await getJobDescription({ type: "url", url: "https://example.com/jobs/123" });
    } catch {
      // Expected to throw.
    }
    expect(fetchCalled).toBe(false);
    globalThis.fetch = originalFetch;
  });
});
