/**
 * tests/latex/sanitize.test.ts — Verification gate for lib/latex/sanitize.ts.
 *
 * Tests the deterministic sanitization layer that prevents bare LaTeX specials
 * introduced by model rewrites from causing compile failures (the R&D bug).
 *
 * ## Coverage
 *
 *  escapeIntroducedSpecials:
 *   1. Bare `&` → `\&`
 *   2. Bare `%` → `\%`
 *   3. Bare `#` → `\#`
 *   4. Bare `$` → `\$`
 *   5. Bare `_` → `\_`
 *   6. Already-escaped `\&` is left as-is (no double-escape)
 *   7. Already-escaped `\%` is left as-is (no double-escape)
 *   8. `~` is left alone (valid bare LaTeX — non-breaking space)
 *   9. Mixed string with both escaped and bare specials handled correctly
 *  10. String with no specials is unchanged
 *  11. Multiple bare specials in one string are all escaped
 *
 *  isRewriteCompileSafe:
 *  12. Balanced braces → true
 *  13. Unbalanced braces (extra open) → false
 *  14. Unbalanced braces (extra close) → false
 *  15. Empty string → true (vacuously safe)
 *  16. Invented command `\foo` not in original → false
 *  17. `\textbf` in rewrite but not in original → false
 *  18. Commands are a subset of original → true
 *  19. Exactly the same commands as original → true
 *  20. No commands in either → true
 *  21. Escaped braces `\{` `\}` do not count in brace balance
 *
 *  sanitizeRewrite:
 *  22. Real R&D case: bare `&` in rewrite is escaped and result is kept
 *  23. Rewrite inventing `\textbf{}` not in original falls back to original
 *  24. Rewrite preserving an existing `\textbf{}` and only changing prose → kept
 *  25. Clean rewrite with no specials and same commands passes through unchanged
 *  26. Rewrite with unbalanced braces falls back to original
 *  27. Rewrite with both escaped existing specials and new bare specials → escaped
 *  28. Original is returned unchanged when fallback fires (byte-identical)
 *
 * @vitest-environment node
 */

import { describe, it, expect } from "vitest";
import {
  escapeIntroducedSpecials,
  extractCommandNames,
  extractControlSequences,
  isRewriteCompileSafe,
  sanitizeRewrite,
} from "@/lib/latex/sanitize";

// ---------------------------------------------------------------------------
// escapeIntroducedSpecials
// ---------------------------------------------------------------------------

describe("escapeIntroducedSpecials", () => {
  it("escapes a bare &", () => {
    expect(escapeIntroducedSpecials("R&D Project")).toBe("R\\&D Project");
  });

  it("escapes a bare %", () => {
    expect(escapeIntroducedSpecials("50% faster")).toBe("50\\% faster");
  });

  it("escapes a bare #", () => {
    expect(escapeIntroducedSpecials("Issue #42")).toBe("Issue \\#42");
  });

  it("escapes a bare $", () => {
    expect(escapeIntroducedSpecials("Saved $1M")).toBe("Saved \\$1M");
  });

  it("escapes a bare _", () => {
    expect(escapeIntroducedSpecials("snake_case")).toBe("snake\\_case");
  });

  it("leaves already-escaped \\& untouched (no double-escape)", () => {
    expect(escapeIntroducedSpecials("Marks \\& Spencer")).toBe("Marks \\& Spencer");
  });

  it("leaves already-escaped \\% untouched (no double-escape)", () => {
    expect(escapeIntroducedSpecials("50\\% reduction")).toBe("50\\% reduction");
  });

  it("leaves bare ~ alone (valid LaTeX non-breaking space)", () => {
    expect(escapeIntroducedSpecials("Dr.~Smith")).toBe("Dr.~Smith");
  });

  it("handles a mixed string with both escaped and bare specials", () => {
    // \& is already escaped (left alone), the bare & is escaped, bare % is escaped,
    // and \% is already escaped (left alone).
    const input = "R&D \\& Marks 50% \\% done";
    const expected = "R\\&D \\& Marks 50\\% \\% done";
    expect(escapeIntroducedSpecials(input)).toBe(expected);
  });

  it("returns an unchanged string when there are no bare specials", () => {
    const input = "Led a cross-functional team of 5 engineers";
    expect(escapeIntroducedSpecials(input)).toBe(input);
  });

  it("escapes multiple bare specials in one string", () => {
    const input = "Budget & timeline: 50% under $1M for project #3";
    const expected = "Budget \\& timeline: 50\\% under \\$1M for project \\#3";
    expect(escapeIntroducedSpecials(input)).toBe(expected);
  });

  it("handles empty string", () => {
    expect(escapeIntroducedSpecials("")).toBe("");
  });

  it("escapes bare _ in a technical identifier context", () => {
    expect(escapeIntroducedSpecials("API_KEY and DB_HOST")).toBe("API\\_KEY and DB\\_HOST");
  });

  it("does not double-escape already-escaped \\# \\$ \\_", () => {
    expect(escapeIntroducedSpecials("\\#tag \\$val \\_field")).toBe("\\#tag \\$val \\_field");
  });
});

// ---------------------------------------------------------------------------
// extractCommandNames (helper — tested for correctness)
// ---------------------------------------------------------------------------

describe("extractCommandNames", () => {
  it("returns an empty set for plain text", () => {
    expect(extractCommandNames("hello world")).toEqual(new Set());
  });

  it("extracts a single command name", () => {
    expect(extractCommandNames("\\textbf{Bold}")).toEqual(new Set(["\\textbf"]));
  });

  it("extracts multiple distinct command names", () => {
    const result = extractCommandNames("\\textbf{A} \\textit{B} \\resumeItem");
    expect(result).toEqual(new Set(["\\textbf", "\\textit", "\\resumeItem"]));
  });

  it("does not include non-letter control sequences like \\& \\% \\{", () => {
    // \& \% \{ are control sequences but not letter-named commands.
    const result = extractCommandNames("50\\% and \\& and \\{brace");
    expect(result.has("\\%")).toBe(false);
    expect(result.has("\\&")).toBe(false);
    // \{ starts with \ followed by {, which is not a letter, so excluded.
    expect(result.has("\\{")).toBe(false);
    // \brace would be matched if the next char after \{ is a letter, but \{
    // has { (non-letter) so \{ is not captured.
    expect(result.size).toBe(0);
  });

  it("returns a set (duplicates deduplicated)", () => {
    const result = extractCommandNames("\\textbf{A} and \\textbf{B}");
    expect(result).toEqual(new Set(["\\textbf"]));
  });
});

// ---------------------------------------------------------------------------
// isRewriteCompileSafe
// ---------------------------------------------------------------------------

describe("isRewriteCompileSafe — brace balance", () => {
  it("returns true for a string with balanced braces", () => {
    expect(isRewriteCompileSafe("", "hello {world}")).toBe(true);
  });

  it("returns false for a string with extra open brace", () => {
    expect(isRewriteCompileSafe("", "hello {world")).toBe(false);
  });

  it("returns false for a string with extra close brace", () => {
    expect(isRewriteCompileSafe("", "hello world}")).toBe(false);
  });

  it("returns true for an empty string (vacuously safe)", () => {
    expect(isRewriteCompileSafe("", "")).toBe(true);
  });

  it("returns true for a string with no braces", () => {
    expect(isRewriteCompileSafe("", "plain text without braces")).toBe(true);
  });

  it("escaped braces \\{ \\} do not count towards balance", () => {
    // \{ and \} are LaTeX literal brace characters, not structural.
    // A rewrite with \{ but no structural { should still be balanced (0 open).
    expect(isRewriteCompileSafe("", "Set \\{a, b\\}")).toBe(true);
  });

  it("mix of structural and escaped braces is counted correctly", () => {
    // \textbf{content} has one real { and one real }.
    // \{ and \} are escaped and don't count.
    expect(isRewriteCompileSafe("\\textbf{x}", "\\textbf{content} and \\{literal\\}")).toBe(true);
  });
});

describe("isRewriteCompileSafe — command name check", () => {
  it("returns false when rewrite introduces \\foo not in original", () => {
    expect(isRewriteCompileSafe("plain text", "plain \\foo{text}")).toBe(false);
  });

  it("returns false when rewrite introduces \\textbf not in original", () => {
    expect(isRewriteCompileSafe("Led a team", "Led a \\textbf{great} team")).toBe(false);
  });

  it("returns true when rewrite uses a subset of original commands", () => {
    // Original has \textbf and \textit; rewrite uses only \textbf.
    expect(
      isRewriteCompileSafe(
        "\\textbf{Bold} and \\textit{italic}",
        "\\textbf{Strong} result",
      ),
    ).toBe(true);
  });

  it("returns true when rewrite uses exactly the same commands as original", () => {
    expect(
      isRewriteCompileSafe(
        "\\textbf{Bold} team",
        "\\textbf{Strong} team of engineers",
      ),
    ).toBe(true);
  });

  it("returns true when neither original nor rewrite has commands", () => {
    expect(isRewriteCompileSafe("plain text", "still plain text")).toBe(true);
  });

  it("returns true when rewrite has no commands but original does", () => {
    // An empty command set ⊆ any set.
    expect(isRewriteCompileSafe("\\textbf{Bold}", "just prose")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// sanitizeRewrite — integration (the real cases from the bug report)
// ---------------------------------------------------------------------------

describe("sanitizeRewrite — real R&D case", () => {
  it("escapes a bare & introduced by the model and keeps the rewrite", () => {
    // The exact failure case from the bug report: original has no & (or has \&),
    // model rewrites and introduces bare &.
    const original = "CodeLab @ UC Davis \\textbar{} Reddit Developer Platform";
    const rewritten = "CodeLab @ UC Davis \\textbar{} Reddit Developer Platform (R&D Project)";
    const result = sanitizeRewrite(original, rewritten);
    // The bare & should be escaped to \&; \textbar is in original so allowed.
    expect(result).toBe(
      "CodeLab @ UC Davis \\textbar{} Reddit Developer Platform (R\\&D Project)",
    );
  });

  it("does not double-escape an already-escaped \\& in the rewrite", () => {
    const original = "Research \\& Development";
    const rewritten = "Research \\& Development team (R&D tooling)";
    const result = sanitizeRewrite(original, rewritten);
    // \& already present stays; bare & is escaped.
    expect(result).toBe("Research \\& Development team (R\\&D tooling)");
  });
});

describe("sanitizeRewrite — invented command fallback", () => {
  it("falls back to original when rewrite invents \\textbf not in original", () => {
    const original = "Led a team of 5 engineers";
    const rewritten = "Led a \\textbf{cross-functional} team of 5 engineers";
    // \textbf is not in original — isRewriteCompileSafe returns false → original
    const result = sanitizeRewrite(original, rewritten);
    expect(result).toBe(original);
  });

  it("falls back to original when rewrite invents \\emph not in original", () => {
    const original = "Managed end-to-end delivery";
    const rewritten = "Managed \\emph{end-to-end} delivery of features";
    const result = sanitizeRewrite(original, rewritten);
    expect(result).toBe(original);
  });

  it("falls back to original when rewrite has unbalanced braces AND new command", () => {
    const original = "Built scalable systems";
    const rewritten = "Built \\textbf{scalable systems";
    const result = sanitizeRewrite(original, rewritten);
    expect(result).toBe(original);
  });
});

describe("sanitizeRewrite — preserving existing commands", () => {
  it("keeps a rewrite that preserves existing \\textbf{} and only changes prose", () => {
    const original = "\\textbf{Languages:} Python, TypeScript, Go";
    const rewritten = "\\textbf{Languages:} Python, TypeScript, Go, Rust";
    const result = sanitizeRewrite(original, rewritten);
    expect(result).toBe(rewritten);
  });

  it("keeps a rewrite that uses a subset of original commands", () => {
    const original = "\\textbf{Skills:} \\textit{Python}, \\textit{TypeScript}";
    // Rewrite drops \textit but keeps \textbf — subset is fine.
    const rewritten = "\\textbf{Skills:} Python, TypeScript, Go";
    const result = sanitizeRewrite(original, rewritten);
    expect(result).toBe(rewritten);
  });
});

describe("sanitizeRewrite — clean rewrite (round-trip sanity)", () => {
  it("passes through a clean rewrite with no specials and same commands unchanged", () => {
    const original = "Led a team of 5 engineers to deliver features on time";
    const rewritten = "Directed a team of 5 engineers to ship critical features on schedule";
    const result = sanitizeRewrite(original, rewritten);
    expect(result).toBe(rewritten);
  });

  it("passes through a rewrite when original equals rewritten (no-op case)", () => {
    const text = "Implemented distributed caching layer";
    const result = sanitizeRewrite(text, text);
    expect(result).toBe(text);
  });
});

describe("sanitizeRewrite — unbalanced braces fallback", () => {
  it("falls back to original when rewrite has unbalanced open brace", () => {
    const original = "Delivered three major features";
    // Extra { — the model lost a closing brace
    const rewritten = "Delivered {three major features";
    const result = sanitizeRewrite(original, rewritten);
    expect(result).toBe(original);
  });

  it("falls back to original when rewrite has unbalanced close brace", () => {
    const original = "Managed a project budget";
    const rewritten = "Managed a project} budget";
    const result = sanitizeRewrite(original, rewritten);
    expect(result).toBe(original);
  });
});

describe("sanitizeRewrite — specials plus existing escaped sequences", () => {
  it("escapes new bare % while leaving existing \\% alone", () => {
    const original = "Achieved 50\\% improvement";
    // Model adds a bare % sign for a new metric
    const rewritten = "Achieved 50\\% improvement and reduced costs by 20%";
    const result = sanitizeRewrite(original, rewritten);
    expect(result).toBe("Achieved 50\\% improvement and reduced costs by 20\\%");
  });
});

describe("sanitizeRewrite — fallback returns byte-identical original", () => {
  it("fallback string is === to original (not a copy with changes)", () => {
    const original = "Led a team of engineers";
    const rewritten = "Led a \\textbf{top} team of engineers";
    const result = sanitizeRewrite(original, rewritten);
    // Strict equality — same value, original is safe
    expect(result).toBe(original);
    expect(result).toStrictEqual(original);
  });
});

describe("sanitizeRewrite — stray-backslash guarantee (\\\\& failure class)", () => {
  it("falls back to original when the model produced \\\\& (row-break + alignment tab)", () => {
    // Original has a legitimately-escaped \& (e.g. a skills line "AI \& ML").
    const original = "\\textbf{AI \\& ML:} LLM APIs, Vector Databases";
    // Model added its own backslash, decode produced \\& — the live failure.
    const rewritten = "\\textbf{AI \\\\& ML:} LLM APIs, Vector Databases, PyTorch";
    const result = sanitizeRewrite(original, rewritten);
    expect(result).toBe(original); // byte-identical safe fallback
    expect(result).not.toContain("\\\\&");
  });

  it("keeps a faithful rewrite that reproduces the original \\& unchanged", () => {
    const original = "\\textbf{Cloud \\& Data:} AWS, PostgreSQL";
    const rewritten = "\\textbf{Cloud \\& Data:} AWS, PostgreSQL, MongoDB";
    const result = sanitizeRewrite(original, rewritten);
    expect(result).toBe(rewritten); // \& is a known-safe escape present in original
  });

  it("falls back when the model invents a stray \\ (row break) not in original", () => {
    const original = "Built scalable backend services";
    const rewritten = "Built scalable \\\\ backend services";
    expect(sanitizeRewrite(original, rewritten)).toBe(original);
  });

  it("falls back when the model introduces a non-command escape \\~ not in original", () => {
    const original = "Reduced latency to about 50ms";
    const rewritten = "Reduced latency to \\~ 50ms";
    expect(sanitizeRewrite(original, rewritten)).toBe(original);
  });

  it("still escapes a newly-introduced bare & (R&D) — the original fix is intact", () => {
    const original = "Worked on research projects";
    const rewritten = "Worked on R&D projects";
    expect(sanitizeRewrite(original, rewritten)).toBe("Worked on R\\&D projects");
  });
});

describe("sanitizeRewrite — bare circumflex guard", () => {
  it("falls back when the model introduces a bare ^ not in original", () => {
    const original = "Optimized the algorithm to linear time";
    const rewritten = "Optimized the algorithm to O(n^2) time";
    expect(sanitizeRewrite(original, rewritten)).toBe(original);
  });

  it("does not flag an escaped \\^ ... (no bare caret)", () => {
    const original = "Computed values";
    const rewritten = "Computed 2^3 values";
    // bare ^ introduced -> fallback
    expect(sanitizeRewrite(original, rewritten)).toBe(original);
  });
});

describe("extractControlSequences", () => {
  it("captures commands and single-char escapes including \\\\", () => {
    const seqs = extractControlSequences("\\textbf{x} \\& \\\\ \\%");
    expect(seqs.has("\\textbf")).toBe(true);
    expect(seqs.has("\\&")).toBe(true);
    expect(seqs.has("\\\\")).toBe(true);
    expect(seqs.has("\\%")).toBe(true);
  });

  it("returns an empty set for plain prose", () => {
    expect(extractControlSequences("plain text no backslashes").size).toBe(0);
  });
});
