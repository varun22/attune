/**
 * tests/tailor/parse.test.ts — M4 verification gate: XML parser tests.
 *
 * Gate requirement (PLAN.md §6 M4):
 *   XML parser extracts latex+keywords · truncated (no </latex>) → failure not
 *   silent ship · provider swappable (mock impl passes)
 *
 * Tests covered:
 *  1. parseSpans: extracts all spans and keywords from well-formed output.
 *  2. parseSpans: multiline span content is extracted intact.
 *  3. parseSpans: FAILS (throws ParseError) on missing </spans> (truncated).
 *  4. parseSpans: FAILS on missing <spans> opening tag.
 *  5. parseSpans: FAILS on missing </keywords> (truncated).
 *  6. parseSpans: FAILS on missing <keywords> opening tag.
 *  7. parseSpans: FAILS on a missing span id (span not returned by model).
 *  8. parseSpans: multiple missing span ids are reported together.
 *  9. parseLatex: extracts body and keywords from well-formed tier-2 output.
 * 10. parseLatex: FAILS on missing </latex> (truncated output).
 * 11. parseLatex: FAILS on missing <latex> opening tag.
 * 12. parseLatex: FAILS on missing </keywords>.
 * 13. parseKeywords: comma-separated list parsed correctly.
 * 14. parseKeywords: empty keywords block returns empty array.
 * 15. ParseError carries the correct `kind` field.
 * 16. Span content with special characters (ampersands, angle-bracket-like) extracts correctly.
 * 17. Extra whitespace around keywords is trimmed.
 *
 * @vitest-environment node
 */

import { describe, it, expect } from "vitest";
import { parseSpans, parseLatex, parseKeywords, ParseError } from "@/lib/latex/parse";
import type { ParseErrorKind } from "@/lib/latex/parse";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeSpanOutput(
  spans: Array<{ id: string; text: string }>,
  keywords = "TypeScript, React, Node.js",
): string {
  const entries = spans
    .map(({ id, text }) => `<span id="${id}">${text}</span>`)
    .join("\n");
  return `<spans>\n${entries}\n</spans>\n<keywords>${keywords}</keywords>`;
}

// ---------------------------------------------------------------------------
// 1. parseSpans — well-formed output
// ---------------------------------------------------------------------------

describe("parseSpans — well-formed output", () => {
  it("extracts a single span and keywords", () => {
    const output = makeSpanOutput(
      [{ id: "S1", text: "Led a cross-functional team" }],
      "TypeScript, React",
    );
    const result = parseSpans(output, ["S1"]);
    expect(result.rewritten["S1"]).toBe("Led a cross-functional team");
    expect(result.keywords).toEqual(["TypeScript", "React"]);
  });

  it("extracts multiple spans in order", () => {
    const output = makeSpanOutput([
      { id: "S1", text: "Rewritten first span" },
      { id: "S2", text: "Rewritten second span" },
      { id: "S3", text: "Rewritten third span" },
    ]);
    const result = parseSpans(output, ["S1", "S2", "S3"]);
    expect(result.rewritten["S1"]).toBe("Rewritten first span");
    expect(result.rewritten["S2"]).toBe("Rewritten second span");
    expect(result.rewritten["S3"]).toBe("Rewritten third span");
    expect(result.keywords).toHaveLength(3);
  });

  it("handles spans returned in different order from expected", () => {
    // Model may return spans in a different order — parser should accept any order.
    const output = `<spans>\n<span id="S3">Third</span>\n<span id="S1">First</span>\n<span id="S2">Second</span>\n</spans>\n<keywords>go, rust</keywords>`;
    const result = parseSpans(output, ["S1", "S2", "S3"]);
    expect(result.rewritten["S1"]).toBe("First");
    expect(result.rewritten["S2"]).toBe("Second");
    expect(result.rewritten["S3"]).toBe("Third");
  });

  it("extracts 5 keywords correctly", () => {
    const output = makeSpanOutput(
      [{ id: "S1", text: "text" }],
      "TypeScript, React, Node.js, Docker, Kubernetes",
    );
    const result = parseSpans(output, ["S1"]);
    expect(result.keywords).toEqual(["TypeScript", "React", "Node.js", "Docker", "Kubernetes"]);
  });
});

// ---------------------------------------------------------------------------
// 2. parseSpans — multiline span content
// ---------------------------------------------------------------------------

describe("parseSpans — multiline span content", () => {
  it("extracts multiline span text intact", () => {
    const output = `<spans>\n<span id="S1">Line one\nLine two\nLine three</span>\n</spans>\n<keywords>go</keywords>`;
    const result = parseSpans(output, ["S1"]);
    expect(result.rewritten["S1"]).toBe("Line one\nLine two\nLine three");
  });

  it("extracts span with encoded BKSL tokens (not decoded — caller's job)", () => {
    // The parser returns the raw content as-is; decode() is the caller's job.
    const bkslToken = "BKSL";
    const content = `Directed a ${bkslToken}textbf{cross-functional} team`;
    const output = makeSpanOutput([{ id: "S1", text: content }]);
    const result = parseSpans(output, ["S1"]);
    expect(result.rewritten["S1"]).toBe(content);
  });
});

// ---------------------------------------------------------------------------
// 3–8. parseSpans — failure cases
// ---------------------------------------------------------------------------

describe("parseSpans — structural failures (must throw ParseError, never silently pass)", () => {
  it("throws on missing </spans> (truncated output)", () => {
    const truncated = `<spans>\n<span id="S1">text</span>\n<keywords>kw</keywords>`;
    // No </spans> — the model stopped generating
    expect(() => parseSpans(truncated, ["S1"])).toThrow(ParseError);
  });

  it("throws with kind MISSING_SPANS_CLOSE on truncated </spans>", () => {
    const truncated = `<spans>\n<span id="S1">text</span>\n<keywords>kw</keywords>`;
    try {
      parseSpans(truncated, ["S1"]);
      expect.fail("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(ParseError);
      expect((e as ParseError).kind).toBe("MISSING_SPANS_CLOSE" satisfies ParseErrorKind);
    }
  });

  it("throws on missing <spans> opening tag", () => {
    const bad = `<span id="S1">text</span>\n</spans>\n<keywords>kw</keywords>`;
    expect(() => parseSpans(bad, ["S1"])).toThrow(ParseError);
  });

  it("throws with kind MISSING_SPAN_BLOCK on missing <spans>", () => {
    const bad = `<span id="S1">text</span>\n</spans>\n<keywords>kw</keywords>`;
    try {
      parseSpans(bad, ["S1"]);
      expect.fail("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(ParseError);
      expect((e as ParseError).kind).toBe("MISSING_SPAN_BLOCK" satisfies ParseErrorKind);
    }
  });

  it("throws on missing </keywords> (truncated at keywords)", () => {
    const truncated = `<spans>\n<span id="S1">text</span>\n</spans>\n<keywords>kw1, kw2`;
    expect(() => parseSpans(truncated, ["S1"])).toThrow(ParseError);
  });

  it("throws with kind MISSING_KEYWORDS_CLOSE on truncated keywords", () => {
    const truncated = `<spans>\n<span id="S1">text</span>\n</spans>\n<keywords>kw1, kw2`;
    try {
      parseSpans(truncated, ["S1"]);
      expect.fail("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(ParseError);
      expect((e as ParseError).kind).toBe("MISSING_KEYWORDS_CLOSE" satisfies ParseErrorKind);
    }
  });

  it("throws on missing <keywords> opening tag", () => {
    const bad = `<spans>\n<span id="S1">text</span>\n</spans>\nkw1, kw2</keywords>`;
    expect(() => parseSpans(bad, ["S1"])).toThrow(ParseError);
  });

  it("throws with kind MISSING_KEYWORDS_BLOCK on missing <keywords>", () => {
    const bad = `<spans>\n<span id="S1">text</span>\n</spans>\nkw1, kw2</keywords>`;
    try {
      parseSpans(bad, ["S1"]);
      expect.fail("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(ParseError);
      expect((e as ParseError).kind).toBe("MISSING_KEYWORDS_BLOCK" satisfies ParseErrorKind);
    }
  });

  it("throws MISSING_SPAN_IDS when a required span id is absent", () => {
    const output = makeSpanOutput([
      { id: "S1", text: "First" },
      // S2 is missing — model failed to return it
    ]);
    expect(() => parseSpans(output, ["S1", "S2"])).toThrow(ParseError);
  });

  it("throws with kind MISSING_SPAN_IDS and lists the missing ids", () => {
    const output = makeSpanOutput([{ id: "S1", text: "First" }]);
    try {
      parseSpans(output, ["S1", "S2", "S3"]);
      expect.fail("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(ParseError);
      expect((e as ParseError).kind).toBe("MISSING_SPAN_IDS" satisfies ParseErrorKind);
      expect((e as ParseError).missingIds).toEqual(["S2", "S3"]);
    }
  });

  it("does NOT throw when expectedIds is empty (no spans to validate)", () => {
    const output = `<spans>\n</spans>\n<keywords>kw</keywords>`;
    expect(() => parseSpans(output, [])).not.toThrow();
  });

  it("is NOT a silent partial return — throws rather than returning incomplete data", () => {
    // This asserts the invariant explicitly: a truncated response must not
    // silently return partial results that get stitched into the document.
    const truncatedAtMiddle = `<spans>\n<span id="S1">First span rewritten</span>\n<span id="S2">Secon`;
    // No </span>, no </spans>, no <keywords> — all truncated.
    expect(() => parseSpans(truncatedAtMiddle, ["S1", "S2"])).toThrow(ParseError);
  });
});

// ---------------------------------------------------------------------------
// 9–12. parseLatex — tier-2 fallback path
// ---------------------------------------------------------------------------

describe("parseLatex — well-formed output", () => {
  it("extracts body and keywords from well-formed tier-2 output", () => {
    const body = `\\begin{document}\n\\section{Experience}\n\\end{document}`;
    const output = `<latex>\n${body}\n</latex>\n<keywords>Python, Django, PostgreSQL</keywords>`;
    const result = parseLatex(output);
    expect(result.body).toBe(`\n${body}\n`);
    expect(result.keywords).toEqual(["Python", "Django", "PostgreSQL"]);
  });

  it("extracts multiline body correctly", () => {
    const body = `line1\nline2\nline3`;
    const output = `<latex>${body}</latex>\n<keywords>kw</keywords>`;
    const result = parseLatex(output);
    expect(result.body).toBe(body);
  });
});

describe("parseLatex — structural failures", () => {
  it("throws on missing </latex> (truncated)", () => {
    const truncated = `<latex>\n\\begin{document}\n<keywords>kw</keywords>`;
    expect(() => parseLatex(truncated)).toThrow(ParseError);
  });

  it("throws with kind MISSING_LATEX_CLOSE on missing </latex>", () => {
    const truncated = `<latex>\n\\begin{document}\n<keywords>kw</keywords>`;
    try {
      parseLatex(truncated);
      expect.fail("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(ParseError);
      expect((e as ParseError).kind).toBe("MISSING_LATEX_CLOSE" satisfies ParseErrorKind);
    }
  });

  it("throws on missing <latex> opening tag", () => {
    const bad = `\\begin{document}\n</latex>\n<keywords>kw</keywords>`;
    expect(() => parseLatex(bad)).toThrow(ParseError);
  });

  it("throws with kind MISSING_LATEX_BLOCK on missing <latex>", () => {
    const bad = `\\begin{document}\n</latex>\n<keywords>kw</keywords>`;
    try {
      parseLatex(bad);
      expect.fail("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(ParseError);
      expect((e as ParseError).kind).toBe("MISSING_LATEX_BLOCK" satisfies ParseErrorKind);
    }
  });

  it("throws on missing </keywords> in tier-2 output", () => {
    const truncated = `<latex>body</latex>\n<keywords>kw1, kw2`;
    expect(() => parseLatex(truncated)).toThrow(ParseError);
  });

  it("is NOT a silent partial return — throws rather than returning incomplete body", () => {
    const truncatedBody = `<latex>\n\\documentclass{article}\n\\begin{document}`;
    // No </latex>, no keywords — truncated
    expect(() => parseLatex(truncatedBody)).toThrow(ParseError);
  });
});

// ---------------------------------------------------------------------------
// 13–14. parseKeywords standalone
// ---------------------------------------------------------------------------

describe("parseKeywords — standalone", () => {
  it("parses a comma-separated keyword list", () => {
    const output = `<keywords>TypeScript, React, Node.js, Docker, Kubernetes</keywords>`;
    expect(parseKeywords(output)).toEqual([
      "TypeScript",
      "React",
      "Node.js",
      "Docker",
      "Kubernetes",
    ]);
  });

  it("returns empty array for empty keywords block", () => {
    const output = `<keywords></keywords>`;
    expect(parseKeywords(output)).toEqual([]);
  });

  it("trims whitespace from each keyword", () => {
    const output = `<keywords>  TypeScript  ,  React  ,  Node.js  </keywords>`;
    expect(parseKeywords(output)).toEqual(["TypeScript", "React", "Node.js"]);
  });

  it("filters out blank entries (e.g. trailing comma)", () => {
    const output = `<keywords>TypeScript, React, , Node.js,</keywords>`;
    const kws = parseKeywords(output);
    expect(kws).not.toContain("");
    expect(kws).toEqual(["TypeScript", "React", "Node.js"]);
  });

  it("throws on missing <keywords> tag", () => {
    expect(() => parseKeywords("TypeScript, React</keywords>")).toThrow(ParseError);
  });

  it("throws on missing </keywords> tag", () => {
    expect(() => parseKeywords("<keywords>TypeScript, React")).toThrow(ParseError);
  });
});

// ---------------------------------------------------------------------------
// 15. ParseError.kind field
// ---------------------------------------------------------------------------

describe("ParseError kind field", () => {
  it("ParseError is instanceof Error", () => {
    const err = new ParseError("MISSING_SPANS_CLOSE", "test");
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("ParseError");
  });

  it("ParseError carries the kind field", () => {
    const err = new ParseError("MISSING_KEYWORDS_CLOSE", "test");
    expect(err.kind).toBe("MISSING_KEYWORDS_CLOSE");
  });

  it("ParseError carries missingIds when provided", () => {
    const err = new ParseError("MISSING_SPAN_IDS", "test", ["S2", "S3"]);
    expect(err.missingIds).toEqual(["S2", "S3"]);
  });

  it("ParseError.missingIds is undefined when not provided", () => {
    const err = new ParseError("MISSING_SPANS_CLOSE", "test");
    expect(err.missingIds).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// 16. Special characters in span content
// ---------------------------------------------------------------------------

describe("special characters in span content", () => {
  it("ampersands in span text are extracted correctly", () => {
    const output = makeSpanOutput([
      { id: "S1", text: "Research \\& Development team lead" },
    ]);
    const result = parseSpans(output, ["S1"]);
    expect(result.rewritten["S1"]).toBe("Research \\& Development team lead");
  });

  it("encoded BKSL tokens in span text are preserved as-is", () => {
    // The parser does not decode — it passes through raw content.
    const bkslToken = "BKSL";
    const content = `Directed a ${bkslToken}textbf{team}`;
    const output = makeSpanOutput([{ id: "S1", text: content }]);
    const result = parseSpans(output, ["S1"]);
    expect(result.rewritten["S1"]).toBe(content);
  });
});
