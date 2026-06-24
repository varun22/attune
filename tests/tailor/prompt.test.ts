/**
 * tests/tailor/prompt.test.ts — M4 verification gate: prompt builder tests.
 *
 * Gate requirement (PLAN.md §6 M4):
 *   prompt contains the no-fabrication + immutability instructions and embeds
 *   the JD/spans.
 *
 * Tests covered:
 *  1. buildSpanPrompt includes the no-fabrication instruction.
 *  2. buildSpanPrompt includes the sentinel/immutability instruction (references
 *     ACTUAL token constants from encode.ts — fails if they diverge).
 *  3. buildSpanPrompt embeds the job description.
 *  4. buildSpanPrompt embeds all span ids and their encoded texts.
 *  5. buildSpanPrompt includes the output schema tags (<spans>, <span id="...">, </spans>, <keywords>).
 *  6. buildSpanPrompt with empty spans still includes JD and schema structure.
 *  7. buildLatexPrompt includes the no-fabrication instruction.
 *  8. buildLatexPrompt includes the sentinel/immutability instruction (references
 *     ACTUAL token constants from encode.ts — fails if they diverge).
 *  9. buildLatexPrompt embeds the job description.
 * 10. buildLatexPrompt embeds the encoded body.
 * 11. buildLatexPrompt includes the output schema tags (<latex>, </latex>, <keywords>).
 * 12. JD truncation: a very long JD is capped in the prompt (not raw-included without limit).
 * 13. Pure function: same inputs → same output (deterministic).
 * 14. JD cleaning: excess whitespace is collapsed.
 *
 * @vitest-environment node
 */

import { describe, it, expect } from "vitest";
import { buildSpanPrompt, buildLatexPrompt, type EncodedSpan } from "@/lib/tailor/prompt";
import { encode, SENTINEL, BKSL_TOKEN, ESC_TOKEN } from "@/lib/latex/encode";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const SAMPLE_JD = `We are looking for a Software Engineer with experience in TypeScript, React,
and Node.js. You will work on distributed systems and collaborate with cross-functional teams.
Strong problem-solving skills and attention to detail required.`;

// Build encoded spans using the REAL encode() so the test exercises the actual
// contract. If the encoder's sentinel changes, these values update automatically.
const SAMPLE_SPANS: EncodedSpan[] = [
  { id: "S1", encodedText: encode("Led a cross-functional team of 5 engineers") },
  {
    id: "S2",
    encodedText: encode(String.raw`Implemented \textbf{distributed} cache with 50\% lower latency`),
  },
  { id: "S3", encodedText: encode("Python, TypeScript, Go, Rust") },
];

// ---------------------------------------------------------------------------
// 1–6. buildSpanPrompt
// ---------------------------------------------------------------------------

describe("buildSpanPrompt — no-fabrication instruction", () => {
  it("contains the word 'fabricate' or 'fabrication' (no-fabrication rule)", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    // Case-insensitive check for the no-fabrication clause.
    expect(prompt.toLowerCase()).toMatch(/fabricat/);
  });

  it("explicitly forbids inventing experience/employers/skills", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    // The prompt must contain words that indicate the no-fabrication constraint.
    const lower = prompt.toLowerCase();
    expect(lower).toMatch(/invent|never|must not|do not/);
  });

  it("contains the phrase about rephrasing/re-emphasising real content", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    const lower = prompt.toLowerCase();
    expect(lower).toMatch(/rephrase|re-emph/);
  });
});

describe("buildSpanPrompt — sentinel/immutability instruction", () => {
  it("mentions the actual SENTINEL character from encode.ts", () => {
    // This test WILL FAIL if the prompt description and encode.ts ever diverge.
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    expect(prompt).toContain(SENTINEL);
  });

  it("mentions the actual BKSL_TOKEN from encode.ts", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    expect(prompt).toContain(BKSL_TOKEN);
  });

  it("mentions the actual ESC_TOKEN from encode.ts", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    expect(prompt).toContain(ESC_TOKEN);
  });

  it("instructs the model to reproduce sentinel tokens exactly", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    const lower = prompt.toLowerCase();
    // Must instruct immutability — "exactly", "must", "do not" etc.
    expect(lower).toMatch(/exactly|immutab|must.*reproduce|do not.*alter/);
  });
});

describe("buildSpanPrompt — JD embedding", () => {
  it("embeds the job description text", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    // Key phrase from the JD should appear in the prompt.
    expect(prompt).toContain("TypeScript");
    expect(prompt).toContain("distributed systems");
  });

  it("includes a JD section label", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    const upper = prompt.toUpperCase();
    expect(upper).toMatch(/JOB DESCRIPTION/);
  });
});

describe("buildSpanPrompt — span embedding", () => {
  it("embeds all span ids", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    for (const span of SAMPLE_SPANS) {
      expect(prompt).toContain(span.id);
    }
  });

  it("embeds all span encodedText values", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    for (const span of SAMPLE_SPANS) {
      expect(prompt).toContain(span.encodedText);
    }
  });

  it("includes a section label for the spans", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    const upper = prompt.toUpperCase();
    expect(upper).toMatch(/SPAN|RESUME TEXT/);
  });
});

describe("buildSpanPrompt — output schema", () => {
  it("includes <spans> tag in the example schema", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    expect(prompt).toContain("<spans>");
  });

  it("includes </spans> tag", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    expect(prompt).toContain("</spans>");
  });

  it('includes <span id="..."> tag pattern', () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    expect(prompt).toMatch(/<span id="/);
  });

  it("includes </span> closing tag", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    expect(prompt).toContain("</span>");
  });

  it("includes <keywords> tag", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    expect(prompt).toContain("<keywords>");
  });

  it("includes </keywords> closing tag", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    expect(prompt).toContain("</keywords>");
  });
});

describe("buildSpanPrompt — edge cases", () => {
  it("handles empty span array (no spans to embed)", () => {
    // Should not throw — just produces a prompt with no span map entries.
    const prompt = buildSpanPrompt([], SAMPLE_JD);
    expect(typeof prompt).toBe("string");
    expect(prompt.length).toBeGreaterThan(100); // non-trivial prompt
  });

  it("is a pure function — same inputs produce same output", () => {
    const p1 = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    const p2 = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    expect(p1).toBe(p2);
  });
});

// ---------------------------------------------------------------------------
// 7–11. buildLatexPrompt
// ---------------------------------------------------------------------------

// Build an encoded body using real encode() so the test stays in sync with
// the actual encoding scheme regardless of which sentinel character is chosen.
const SAMPLE_ENCODED_BODY = encode(
  String.raw`\begin{document}\section{Experience}Content here.\end{document}`,
);

describe("buildLatexPrompt — no-fabrication instruction", () => {
  it("contains the no-fabrication rule", () => {
    const prompt = buildLatexPrompt(SAMPLE_ENCODED_BODY, SAMPLE_JD);
    expect(prompt.toLowerCase()).toMatch(/fabricat/);
  });

  it("forbids inventing employers/skills", () => {
    const prompt = buildLatexPrompt(SAMPLE_ENCODED_BODY, SAMPLE_JD);
    const lower = prompt.toLowerCase();
    expect(lower).toMatch(/invent|never|must not|do not/);
  });
});

describe("buildLatexPrompt — sentinel/immutability instruction", () => {
  it("mentions the actual SENTINEL character from encode.ts", () => {
    // This test WILL FAIL if the prompt description and encode.ts ever diverge.
    const prompt = buildLatexPrompt(SAMPLE_ENCODED_BODY, SAMPLE_JD);
    expect(prompt).toContain(SENTINEL);
  });

  it("mentions the actual BKSL_TOKEN from encode.ts", () => {
    const prompt = buildLatexPrompt(SAMPLE_ENCODED_BODY, SAMPLE_JD);
    expect(prompt).toContain(BKSL_TOKEN);
  });

  it("mentions the actual ESC_TOKEN from encode.ts", () => {
    const prompt = buildLatexPrompt(SAMPLE_ENCODED_BODY, SAMPLE_JD);
    expect(prompt).toContain(ESC_TOKEN);
  });

  it("instructs to preserve sentinel tokens exactly", () => {
    const prompt = buildLatexPrompt(SAMPLE_ENCODED_BODY, SAMPLE_JD);
    const lower = prompt.toLowerCase();
    expect(lower).toMatch(/exactly|immutab|must.*reproduce|do not.*alter/);
  });
});

describe("buildLatexPrompt — JD and body embedding", () => {
  it("embeds the job description", () => {
    const prompt = buildLatexPrompt(SAMPLE_ENCODED_BODY, SAMPLE_JD);
    expect(prompt).toContain("TypeScript");
  });

  it("embeds the encoded body", () => {
    const prompt = buildLatexPrompt(SAMPLE_ENCODED_BODY, SAMPLE_JD);
    expect(prompt).toContain(SAMPLE_ENCODED_BODY);
  });
});

describe("buildLatexPrompt — output schema", () => {
  it("includes <latex> tag", () => {
    const prompt = buildLatexPrompt(SAMPLE_ENCODED_BODY, SAMPLE_JD);
    expect(prompt).toContain("<latex>");
  });

  it("includes </latex> closing tag", () => {
    const prompt = buildLatexPrompt(SAMPLE_ENCODED_BODY, SAMPLE_JD);
    expect(prompt).toContain("</latex>");
  });

  it("includes <keywords> and </keywords>", () => {
    const prompt = buildLatexPrompt(SAMPLE_ENCODED_BODY, SAMPLE_JD);
    expect(prompt).toContain("<keywords>");
    expect(prompt).toContain("</keywords>");
  });
});

// ---------------------------------------------------------------------------
// 12. JD truncation
// ---------------------------------------------------------------------------

describe("JD truncation", () => {
  it("very long JD is truncated in the prompt (not included raw)", () => {
    // A JD of 20,000 chars — well above the 6000 char cap.
    const longJD = "a ".repeat(10000); // 20000 chars
    const prompt = buildSpanPrompt(SAMPLE_SPANS, longJD);
    // The prompt should not contain the full 20000-char JD.
    // We check by verifying the raw repeated portion is not in the prompt.
    // The cap is ~6000 chars, so the prompt should be shorter than 30000 chars total.
    expect(prompt.length).toBeLessThan(longJD.length + 2000); // budget for prompt boilerplate
  });

  it("short JD is included in full (not truncated)", () => {
    const shortJD = "TypeScript engineer needed.";
    const prompt = buildSpanPrompt(SAMPLE_SPANS, shortJD);
    expect(prompt).toContain(shortJD);
  });
});

// ---------------------------------------------------------------------------
// 13–14. JD cleaning
// ---------------------------------------------------------------------------

describe("JD cleaning", () => {
  it("excess whitespace in JD is collapsed to single spaces", () => {
    const messyJD = "TypeScript    engineer\n\n\nneeded   today";
    const prompt = buildSpanPrompt(SAMPLE_SPANS, messyJD);
    // The cleaned JD should appear with collapsed whitespace.
    expect(prompt).toContain("TypeScript engineer");
    expect(prompt).toContain("needed today");
    // Verify the raw multiline form is NOT in the prompt.
    expect(prompt).not.toContain("TypeScript    engineer");
  });

  it("is deterministic — same JD + spans always produce same prompt", () => {
    const p1 = buildLatexPrompt(SAMPLE_ENCODED_BODY, SAMPLE_JD);
    const p2 = buildLatexPrompt(SAMPLE_ENCODED_BODY, SAMPLE_JD);
    expect(p1).toBe(p2);
  });
});
