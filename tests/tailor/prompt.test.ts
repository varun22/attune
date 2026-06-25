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
import { buildSpanPrompt, buildLatexPrompt, buildShorteningPrompt, type EncodedSpan, type LengthOptions, type OverfullContext } from "@/lib/tailor/prompt";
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

// ---------------------------------------------------------------------------
// M4 Part 1: Keyword targeting rules
// ---------------------------------------------------------------------------

describe("M4 keyword targeting — EXPERIENCE/PROJECT priority (buildSpanPrompt)", () => {
  it("instructs the model to weave keywords into EXPERIENCE and PROJECT spans", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    const upper = prompt.toUpperCase();
    // Must mention EXPERIENCE and/or PROJECT as the primary target sections.
    expect(upper).toMatch(/EXPERIENCE|PROJECT/);
  });

  it("indicates SKILLS section should only be touched occasionally", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    const lower = prompt.toLowerCase();
    // Must mention SKILLS with hedging language ("occasionally" or "when in doubt"
    // or "only" or "warranted").
    expect(lower).toMatch(/skills/);
    expect(lower).toMatch(/occasionally|when in doubt|only.*skill|warranted/);
  });

  it("contains the hard rule: NEVER delete or remove existing skills", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    const upper = prompt.toUpperCase();
    // The rule must explicitly say NEVER REMOVE / NEVER DELETE existing skills.
    expect(upper).toMatch(/NEVER.*REMOVE|NEVER.*DELETE|MUST NEVER REMOVE|MUST NEVER DELETE/);
  });

  it("instructs model to add a skill only when genuinely warranted (not arbitrarily)", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    const lower = prompt.toLowerCase();
    // The prompt should say something like "only if ... clearly warranted/supported".
    expect(lower).toMatch(/clearly.*warranted|clearly.*supported|genuinely.*warrant/);
  });
});

describe("M4 keyword targeting — SKILLS non-deletion (buildLatexPrompt)", () => {
  it("instructs model to NEVER remove existing skills from SKILLS section", () => {
    const prompt = buildLatexPrompt(SAMPLE_ENCODED_BODY, SAMPLE_JD);
    const upper = prompt.toUpperCase();
    expect(upper).toMatch(/NEVER.*REMOVE|NEVER.*DELETE|MUST NEVER REMOVE|MUST NEVER DELETE/);
  });

  it("indicates SKILLS section should only be modified occasionally", () => {
    const prompt = buildLatexPrompt(SAMPLE_ENCODED_BODY, SAMPLE_JD);
    const lower = prompt.toLowerCase();
    expect(lower).toMatch(/skills/);
    expect(lower).toMatch(/occasionally|when in doubt|only.*skill|warranted/);
  });
});

describe("M4 keyword targeting — keyword selection tightening", () => {
  it("buildSpanPrompt instructs model to prefer specific/high-signal keywords", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    const lower = prompt.toLowerCase();
    // Must mention preferring specific terms over generic ones.
    expect(lower).toMatch(/specific|high.signal|concrete|prefer.*skill|tool|domain/);
  });

  it("buildLatexPrompt instructs model to prefer specific/high-signal keywords", () => {
    const prompt = buildLatexPrompt(SAMPLE_ENCODED_BODY, SAMPLE_JD);
    const lower = prompt.toLowerCase();
    expect(lower).toMatch(/specific|high.signal|concrete|prefer.*skill|tool|domain/);
  });

  it("buildSpanPrompt says only include a keyword if at least one rewrite targets it", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    const lower = prompt.toLowerCase();
    // "only include a keyword if ... meaningfully targets it"
    expect(lower).toMatch(/only include|only.*if.*target|meaningfully target/);
  });
});

// ---------------------------------------------------------------------------
// M4 Part 2: Length control — buildSpanPrompt
// ---------------------------------------------------------------------------

describe("M4 length control — no length instruction when absent", () => {
  it("buildSpanPrompt without length options does NOT include a LENGTH INSTRUCTION section", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    const upper = prompt.toUpperCase();
    // When no length options are provided, no length instruction should appear.
    expect(upper).not.toMatch(/## LENGTH INSTRUCTION/);
  });

  it("buildLatexPrompt without length options does NOT include a LENGTH INSTRUCTION section", () => {
    const prompt = buildLatexPrompt(SAMPLE_ENCODED_BODY, SAMPLE_JD);
    const upper = prompt.toUpperCase();
    expect(upper).not.toMatch(/## LENGTH INSTRUCTION/);
  });
});

describe("M4 length control — one-page instruction (buildSpanPrompt)", () => {
  const onePageOpts: LengthOptions = { targetLength: "one-page" };

  it("includes a LENGTH INSTRUCTION section when targetLength is one-page", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD, onePageOpts);
    expect(prompt.toUpperCase()).toMatch(/## LENGTH INSTRUCTION/);
  });

  it("instructs the model to tighten prose for one-page target", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD, onePageOpts);
    const lower = prompt.toLowerCase();
    expect(lower).toMatch(/tighten|concise|shorter|condense/);
  });

  it("mentions ONE page in the one-page instruction", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD, onePageOpts);
    expect(prompt.toUpperCase()).toMatch(/ONE PAGE/);
  });

  it("does NOT say 'expand' or 'longer' in the one-page instruction section", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD, onePageOpts);
    // Isolate the LENGTH INSTRUCTION section (everything after the header).
    const lengthIdx = prompt.toUpperCase().indexOf("## LENGTH INSTRUCTION");
    const lengthSection = prompt.slice(lengthIdx, lengthIdx + 600).toLowerCase();
    // The length section should not instruct expansion (that's for "longer").
    expect(lengthSection).not.toMatch(/expand.*longer/);
  });
});

describe("M4 length control — longer instruction (buildSpanPrompt)", () => {
  const longerOpts: LengthOptions = { targetLength: "longer" };

  it("includes a LENGTH INSTRUCTION section when targetLength is longer", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD, longerOpts);
    expect(prompt.toUpperCase()).toMatch(/## LENGTH INSTRUCTION/);
  });

  it("instructs the model to expand prose for longer target", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD, longerOpts);
    const lower = prompt.toLowerCase();
    expect(lower).toMatch(/expand|elaborate|fuller|more.*detail/);
  });

  it("mentions multiple pages / more than one in the longer instruction", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD, longerOpts);
    const upper = prompt.toUpperCase();
    expect(upper).toMatch(/MORE THAN ONE PAGE|MULTI.*PAGE|SPAN.*PAGE/);
  });
});

describe("M4 length control — sourceIsOnePage threading", () => {
  it("includes source-page context in the prompt when sourceIsOnePage is true", () => {
    const opts: LengthOptions = { sourceIsOnePage: true, targetLength: "one-page" };
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD, opts);
    const upper = prompt.toUpperCase();
    // The prompt should describe the source as one page.
    expect(upper).toMatch(/ONE PAGE/);
  });

  it("includes source-page context in the prompt when sourceIsOnePage is false", () => {
    const opts: LengthOptions = { sourceIsOnePage: false, targetLength: "longer" };
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD, opts);
    const upper = prompt.toUpperCase();
    // The prompt should describe the source as more than one page.
    expect(upper).toMatch(/MORE THAN ONE PAGE/);
  });

  it("length instruction is still included when sourceIsOnePage is not provided", () => {
    const opts: LengthOptions = { targetLength: "one-page" };
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD, opts);
    expect(prompt.toUpperCase()).toMatch(/## LENGTH INSTRUCTION/);
  });
});

describe("M4 length control — immutability constraint in length section", () => {
  it("one-page instruction says wording only, not structural changes", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD, { targetLength: "one-page" });
    const lower = prompt.toLowerCase();
    // Must include a caveat that structure must not be removed.
    expect(lower).toMatch(/never.*remov.*latex|never.*remov.*struct|only.*affect.*length.*word/);
  });

  it("longer instruction says wording only, not structural additions", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD, { targetLength: "longer" });
    const lower = prompt.toLowerCase();
    expect(lower).toMatch(/never.*add.*latex|never.*add.*struct|only.*affect.*length.*word/);
  });
});

describe("M4 length control — buildLatexPrompt also accepts length options", () => {
  it("includes LENGTH INSTRUCTION section in latex prompt when targetLength is set", () => {
    const prompt = buildLatexPrompt(SAMPLE_ENCODED_BODY, SAMPLE_JD, { targetLength: "one-page" });
    expect(prompt.toUpperCase()).toMatch(/## LENGTH INSTRUCTION/);
  });

  it("does NOT include LENGTH INSTRUCTION when targetLength is absent for latex prompt", () => {
    const prompt = buildLatexPrompt(SAMPLE_ENCODED_BODY, SAMPLE_JD);
    expect(prompt.toUpperCase()).not.toMatch(/## LENGTH INSTRUCTION/);
  });

  it("length control is deterministic in latex prompt", () => {
    const opts: LengthOptions = { sourceIsOnePage: true, targetLength: "one-page" };
    const p1 = buildLatexPrompt(SAMPLE_ENCODED_BODY, SAMPLE_JD, opts);
    const p2 = buildLatexPrompt(SAMPLE_ENCODED_BODY, SAMPLE_JD, opts);
    expect(p1).toBe(p2);
  });
});

// ---------------------------------------------------------------------------
// Layer 1: Line length discipline rule
// ---------------------------------------------------------------------------

describe("Line length discipline — buildSpanPrompt contains the length discipline rule", () => {
  it("contains a rule about not exceeding the original span length", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    const lower = prompt.toLowerCase();
    // Must mention length discipline in terms of character count or length.
    expect(lower).toMatch(/no longer than|must not.*longer|same.*length|character count/);
  });

  it("mentions the ~10% overage tolerance", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    expect(prompt).toMatch(/10%/);
  });

  it("warns about text running off the page / right margin", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    const lower = prompt.toLowerCase();
    expect(lower).toMatch(/overflow|right margin|off the page|running.*page/);
  });

  it("advises leaving a span unchanged when it cannot be shortened", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    const lower = prompt.toLowerCase();
    expect(lower).toMatch(/leave.*unchanged|unchanged/);
  });

  it("instructs shorter rewrites are acceptable", () => {
    const prompt = buildSpanPrompt(SAMPLE_SPANS, SAMPLE_JD);
    const lower = prompt.toLowerCase();
    expect(lower).toMatch(/shorter.*fine|shorter.*ok|shorter is/);
  });
});

describe("Line length discipline — buildLatexPrompt contains the length discipline rule", () => {
  it("contains a rule about not exceeding the original length", () => {
    const prompt = buildLatexPrompt(SAMPLE_ENCODED_BODY, SAMPLE_JD);
    const lower = prompt.toLowerCase();
    expect(lower).toMatch(/no longer than|must not.*longer|same.*character.*count|approximately.*same/);
  });

  it("mentions the ~10% overage tolerance", () => {
    const prompt = buildLatexPrompt(SAMPLE_ENCODED_BODY, SAMPLE_JD);
    expect(prompt).toMatch(/10%/);
  });

  it("warns about overflow / right margin", () => {
    const prompt = buildLatexPrompt(SAMPLE_ENCODED_BODY, SAMPLE_JD);
    const lower = prompt.toLowerCase();
    expect(lower).toMatch(/overflow|right margin|off the page/);
  });
});

// ---------------------------------------------------------------------------
// buildShorteningPrompt — overfull shortening re-pass (Layer 2)
// ---------------------------------------------------------------------------

const SAMPLE_OVERFULL_SPAN_CTX: OverfullContext = {
  overfullCount: 3,
  overfullMaxPt: 12.45,
  path: "span",
  encodedSpans: SAMPLE_SPANS,
  spanIds: SAMPLE_SPANS.map((s) => s.id),
};

const SAMPLE_OVERFULL_BODY_CTX: OverfullContext = {
  overfullCount: 1,
  overfullMaxPt: 6.0,
  path: "body",
  jobDescription: SAMPLE_JD,
};

describe("buildShorteningPrompt — span path", () => {
  it("includes the overfull count in the prompt", () => {
    const prompt = buildShorteningPrompt(SAMPLE_OVERFULL_SPAN_CTX);
    expect(prompt).toMatch(/3 line/);
  });

  it("includes the overfull max pt value in the prompt", () => {
    const prompt = buildShorteningPrompt(SAMPLE_OVERFULL_SPAN_CTX);
    expect(prompt).toMatch(/12\.45/);
  });

  it("instructs the model to shorten longest rewrites", () => {
    const prompt = buildShorteningPrompt(SAMPLE_OVERFULL_SPAN_CTX);
    const lower = prompt.toLowerCase();
    expect(lower).toMatch(/shorten|tighten|shorter|concise/);
  });

  it("contains the no-fabrication rule", () => {
    const prompt = buildShorteningPrompt(SAMPLE_OVERFULL_SPAN_CTX);
    expect(prompt.toLowerCase()).toMatch(/fabricat|must not invent/);
  });

  it("contains the sentinel immutability rule", () => {
    const prompt = buildShorteningPrompt(SAMPLE_OVERFULL_SPAN_CTX);
    expect(prompt).toContain(SENTINEL);
    expect(prompt).toContain(BKSL_TOKEN);
    expect(prompt).toContain(ESC_TOKEN);
  });

  it("contains the no-backslash rule", () => {
    const prompt = buildShorteningPrompt(SAMPLE_OVERFULL_SPAN_CTX);
    const lower = prompt.toLowerCase();
    expect(lower).toMatch(/never type a backslash|never.*type.*backslash/);
  });

  it("includes the <spans> output schema", () => {
    const prompt = buildShorteningPrompt(SAMPLE_OVERFULL_SPAN_CTX);
    expect(prompt).toContain("<spans>");
    expect(prompt).toContain("</spans>");
    expect(prompt).toContain("<keywords>");
    expect(prompt).toContain("</keywords>");
  });

  it("embeds the original span ids in the prompt", () => {
    const prompt = buildShorteningPrompt(SAMPLE_OVERFULL_SPAN_CTX);
    for (const span of SAMPLE_SPANS) {
      expect(prompt).toContain(span.id);
    }
  });

  it("is a pure function — same inputs produce same output", () => {
    const p1 = buildShorteningPrompt(SAMPLE_OVERFULL_SPAN_CTX);
    const p2 = buildShorteningPrompt(SAMPLE_OVERFULL_SPAN_CTX);
    expect(p1).toBe(p2);
  });

  it("produces a valid string even with zero overfull lines (edge case)", () => {
    const zeroCtx: OverfullContext = { ...SAMPLE_OVERFULL_SPAN_CTX, overfullCount: 0, overfullMaxPt: 0 };
    const prompt = buildShorteningPrompt(zeroCtx);
    expect(typeof prompt).toBe("string");
    expect(prompt.length).toBeGreaterThan(100);
  });
});

describe("buildShorteningPrompt — body path", () => {
  it("includes the overfull count in the prompt", () => {
    const prompt = buildShorteningPrompt(SAMPLE_OVERFULL_BODY_CTX);
    expect(prompt).toMatch(/1 line/);
  });

  it("includes the overfull max pt value in the prompt", () => {
    const prompt = buildShorteningPrompt(SAMPLE_OVERFULL_BODY_CTX);
    expect(prompt).toMatch(/6\.00/);
  });

  it("includes the <latex> output schema", () => {
    const prompt = buildShorteningPrompt(SAMPLE_OVERFULL_BODY_CTX);
    expect(prompt).toContain("<latex>");
    expect(prompt).toContain("</latex>");
    expect(prompt).toContain("<keywords>");
    expect(prompt).toContain("</keywords>");
  });

  it("contains the no-fabrication rule", () => {
    const prompt = buildShorteningPrompt(SAMPLE_OVERFULL_BODY_CTX);
    expect(prompt.toLowerCase()).toMatch(/fabricat|must not invent/);
  });

  it("embeds the job description when provided", () => {
    const prompt = buildShorteningPrompt(SAMPLE_OVERFULL_BODY_CTX);
    expect(prompt).toContain("TypeScript");
  });

  it("does not embed the JD when not provided", () => {
    const ctxNoJD: OverfullContext = { overfullCount: 1, overfullMaxPt: 6.0, path: "body" };
    const prompt = buildShorteningPrompt(ctxNoJD);
    // Should not contain JD-specific content from SAMPLE_JD
    expect(prompt).not.toContain("TypeScript");
  });
});
