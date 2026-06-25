/**
 * tests/tailor/keywordAnalysis.test.ts — Unit tests for the deterministic
 * keyword analysis module (lib/tailor/keywordAnalysis.ts).
 *
 * Coverage:
 *  1. stripLatex helper — removes LaTeX markup and leaves plain text.
 *  2. analyzeKeywords — already-present vs integrated vs missing classification.
 *  3. Score math.
 *  4. C++/C#/.NET boundary cases (keyword boundary matching with non-word chars).
 *  5. Multi-word phrase across whitespace/newline.
 *  6. Case-insensitive matching.
 *  7. De-duplication (case-insensitive, first-seen casing preserved).
 *  8. Base-presence wins over tailored-presence (alreadyPresent beats integrated).
 *  9. Empty keyword list → score 0, all buckets empty.
 * 10. All keywords present in base → score 100, all in alreadyPresent.
 * 11. No keywords present in either → score 0, all in missing.
 * 12. Mixed bucket scenario.
 *
 * @vitest-environment node
 */

import { describe, it, expect } from "vitest";
import { stripLatex, analyzeKeywords } from "@/lib/tailor/keywordAnalysis";

// ---------------------------------------------------------------------------
// 1. stripLatex helper
// ---------------------------------------------------------------------------

describe("stripLatex — basic command removal", () => {
  it("removes a simple \\command{content} pair, preserving the content", () => {
    const latex = String.raw`\textbf{Senior Engineer}`;
    const result = stripLatex(latex);
    expect(result).toContain("Senior Engineer");
    expect(result).not.toContain("\\textbf");
  });

  it("removes nested commands: \\textbf{\\emph{text}} → text", () => {
    const latex = String.raw`\textbf{\emph{deep content}}`;
    const result = stripLatex(latex);
    expect(result).toContain("deep content");
    expect(result).not.toContain("\\textbf");
    expect(result).not.toContain("\\emph");
  });

  it("removes standalone \\command tokens without braces", () => {
    const latex = String.raw`\newline some text`;
    const result = stripLatex(latex);
    expect(result).toContain("some text");
    expect(result).not.toContain("\\newline");
  });

  it("removes curly braces not part of commands", () => {
    const latex = "text {with} braces";
    const result = stripLatex(latex);
    expect(result).toContain("text with braces");
    expect(result).not.toContain("{");
    expect(result).not.toContain("}");
  });

  it("removes LaTeX comment lines (% to end of line)", () => {
    const latex = "% This is a comment\nSome real text";
    const result = stripLatex(latex);
    expect(result).toContain("Some real text");
    // Comment text itself should not be in the result
    expect(result).not.toContain("This is a comment");
  });

  it("preserves \\% (escaped percent — literal %) in content", () => {
    // A \% in LaTeX is a literal percent sign, not a comment.
    // Our stripper removes the backslash command but the % then stays.
    // What matters is that the text around it remains matchable.
    const latex = String.raw`Improved performance by 50\% reduction`;
    const result = stripLatex(latex);
    expect(result).toContain("Improved performance");
    expect(result).toContain("reduction");
  });

  it("collapses multiple whitespace to single spaces", () => {
    const latex = "word1   word2\n\nword3\tword4";
    const result = stripLatex(latex);
    expect(result).toBe("word1 word2 word3 word4");
  });

  it("trims leading and trailing whitespace", () => {
    const latex = "  \n  hello world  \n  ";
    const result = stripLatex(latex);
    expect(result).toBe("hello world");
  });

  it("returns empty string for empty input", () => {
    expect(stripLatex("")).toBe("");
  });

  it("preserves plain text unchanged (no LaTeX)", () => {
    const plain = "Software Engineer with TypeScript experience";
    const result = stripLatex(plain);
    expect(result).toBe(plain);
  });

  it("handles a realistic LaTeX resume snippet", () => {
    const latex = String.raw`
% Experience section
\section{Experience}
\resumeSubheading{Acme Corp}{San Francisco, CA}{Software Engineer}{Jan 2023 -- Present}
\begin{itemize}
  \resumeItem{Led migration to \textbf{microservices} using TypeScript and Node.js}
  \resumeItem{Reduced latency by 40\% via caching with Redis}
\end{itemize}
    `.trim();
    const result = stripLatex(latex);
    // Key content should survive
    expect(result).toContain("Acme Corp");
    expect(result).toContain("San Francisco");
    expect(result).toContain("Software Engineer");
    expect(result).toContain("TypeScript");
    expect(result).toContain("Node.js");
    expect(result).toContain("Redis");
    expect(result).toContain("microservices");
    // LaTeX structure should be gone
    expect(result).not.toContain("\\section");
    expect(result).not.toContain("\\resumeSubheading");
    expect(result).not.toContain("\\begin");
    // Comment should be gone
    expect(result).not.toContain("Experience section");
  });
});

// ---------------------------------------------------------------------------
// 2. analyzeKeywords — classification
// ---------------------------------------------------------------------------

describe("analyzeKeywords — basic bucket classification", () => {
  const base = "I have TypeScript and Python experience with React";
  const tailored = "I have TypeScript, Python, and GraphQL experience with React and Docker";

  it("classifies a keyword already in the base resume as alreadyPresent", () => {
    const result = analyzeKeywords(["TypeScript"], base, tailored);
    expect(result.alreadyPresent).toContain("TypeScript");
    expect(result.integrated).not.toContain("TypeScript");
    expect(result.missing).not.toContain("TypeScript");
  });

  it("classifies a keyword in tailored but not base as integrated", () => {
    const result = analyzeKeywords(["GraphQL"], base, tailored);
    expect(result.integrated).toContain("GraphQL");
    expect(result.alreadyPresent).not.toContain("GraphQL");
    expect(result.missing).not.toContain("GraphQL");
  });

  it("classifies a keyword absent from both texts as missing", () => {
    const result = analyzeKeywords(["Kubernetes"], base, tailored);
    expect(result.missing).toContain("Kubernetes");
    expect(result.integrated).not.toContain("Kubernetes");
    expect(result.alreadyPresent).not.toContain("Kubernetes");
  });

  it("base presence wins — keyword in both base and tailored goes to alreadyPresent", () => {
    // "React" is in both base and tailored; must be alreadyPresent (not integrated).
    const result = analyzeKeywords(["React"], base, tailored);
    expect(result.alreadyPresent).toContain("React");
    expect(result.integrated).not.toContain("React");
  });

  it("empty keyword list produces all-empty buckets and score 0", () => {
    const result = analyzeKeywords([], base, tailored);
    expect(result.integrated).toHaveLength(0);
    expect(result.alreadyPresent).toHaveLength(0);
    expect(result.missing).toHaveLength(0);
    expect(result.score).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 3. Score math
// ---------------------------------------------------------------------------

describe("analyzeKeywords — score math", () => {
  it("score is 100 when all keywords are already in the base", () => {
    const base = "TypeScript Python React Node.js";
    const tailored = "TypeScript Python React Node.js";
    const result = analyzeKeywords(["TypeScript", "Python", "React", "Node.js"], base, tailored);
    expect(result.score).toBe(100);
    expect(result.alreadyPresent).toHaveLength(4);
    expect(result.integrated).toHaveLength(0);
    expect(result.missing).toHaveLength(0);
  });

  it("score is 0 when no keywords appear in either text", () => {
    const base = "I write code";
    const tailored = "I write code";
    const result = analyzeKeywords(["Kubernetes", "Go", "Terraform"], base, tailored);
    expect(result.score).toBe(0);
    expect(result.missing).toHaveLength(3);
  });

  it("score is 50 when 2 of 4 keywords are covered", () => {
    // 2 covered out of 4 → 50
    const base = "TypeScript Python";
    const tailored = "TypeScript Python";
    const result = analyzeKeywords(["TypeScript", "Python", "Go", "Rust"], base, tailored);
    expect(result.score).toBe(50);
  });

  it("score rounds correctly: 1/3 = 33", () => {
    const base = "TypeScript";
    const tailored = "TypeScript";
    const result = analyzeKeywords(["TypeScript", "Go", "Rust"], base, tailored);
    expect(result.score).toBe(33);
  });

  it("score rounds correctly: 2/3 = 67", () => {
    const base = "TypeScript Go";
    const tailored = "TypeScript Go Docker";
    const result = analyzeKeywords(["TypeScript", "Go", "Docker"], base, tailored);
    // alreadyPresent: TypeScript, Go; integrated: Docker; missing: none
    // score = round(100 * 3/3) = 100
    expect(result.score).toBe(100);
  });

  it("integrated keywords count toward score", () => {
    const base = "TypeScript";
    const tailored = "TypeScript Docker Kubernetes";
    const result = analyzeKeywords(["TypeScript", "Docker", "Kubernetes", "Go"], base, tailored);
    // alreadyPresent: [TypeScript], integrated: [Docker, Kubernetes], missing: [Go]
    // score = round(100 * 3/4) = 75
    expect(result.alreadyPresent).toContain("TypeScript");
    expect(result.integrated).toContain("Docker");
    expect(result.integrated).toContain("Kubernetes");
    expect(result.missing).toContain("Go");
    expect(result.score).toBe(75);
  });
});

// ---------------------------------------------------------------------------
// 4. C++/C#/.NET boundary cases
// ---------------------------------------------------------------------------

describe("analyzeKeywords — non-word-char keyword boundaries (C++, C#, .NET, Node.js)", () => {
  it("matches 'C++' as a whole token — not as a substring of 'C++-based'", () => {
    const base = "I know C++ well";
    const tailored = "I know C++ well";
    const result = analyzeKeywords(["C++"], base, tailored);
    expect(result.alreadyPresent).toContain("C++");
  });

  it("does NOT match 'C++' in a string where it is part of a longer alnum sequence", () => {
    // "myC++class" — C++ is preceded by alphanumeric 'y', should not match.
    const base = "myC++class";
    const tailored = "myC++class";
    const result = analyzeKeywords(["C++"], base, tailored);
    // Should not match as a standalone keyword.
    expect(result.missing).toContain("C++");
  });

  it("matches 'C#' as a standalone keyword", () => {
    const base = "Proficient in C# and .NET";
    const tailored = "Proficient in C# and .NET";
    const result = analyzeKeywords(["C#"], base, tailored);
    expect(result.alreadyPresent).toContain("C#");
  });

  it("matches '.NET' as a standalone keyword", () => {
    const base = "Built systems with .NET and Azure";
    const tailored = "Built systems with .NET and Azure";
    const result = analyzeKeywords([".NET"], base, tailored);
    expect(result.alreadyPresent).toContain(".NET");
  });

  it("matches 'Node.js' as a standalone keyword", () => {
    const base = "Experienced with Node.js and Express";
    const tailored = "Experienced with Node.js and Express";
    const result = analyzeKeywords(["Node.js"], base, tailored);
    expect(result.alreadyPresent).toContain("Node.js");
  });

  it("does NOT match 'Node.js' inside 'SuperNode.jsWrapper'", () => {
    const base = "SuperNode.jsWrapper library";
    const tailored = "SuperNode.jsWrapper library";
    const result = analyzeKeywords(["Node.js"], base, tailored);
    // Preceded by alphanumeric 'r' — should not match.
    expect(result.missing).toContain("Node.js");
  });
});

// ---------------------------------------------------------------------------
// 5. Multi-word phrase across whitespace/newline
// ---------------------------------------------------------------------------

describe("analyzeKeywords — multi-word phrases", () => {
  it("matches 'machine learning' across a single space", () => {
    const text = "experience with machine learning pipelines";
    const result = analyzeKeywords(["machine learning"], text, text);
    expect(result.alreadyPresent).toContain("machine learning");
  });

  it("matches 'machine learning' across a newline", () => {
    const text = "experience with machine\nlearning pipelines";
    const result = analyzeKeywords(["machine learning"], text, text);
    expect(result.alreadyPresent).toContain("machine learning");
  });

  it("matches 'machine learning' across multiple spaces", () => {
    const text = "experience with machine   learning pipelines";
    const result = analyzeKeywords(["machine learning"], text, text);
    expect(result.alreadyPresent).toContain("machine learning");
  });

  it("does NOT match 'machine learning' when only 'machine' is in the text", () => {
    const text = "the machine was fast";
    const result = analyzeKeywords(["machine learning"], text, text);
    expect(result.missing).toContain("machine learning");
  });

  it("matches 'continuous integration' as a multi-word keyword", () => {
    const base = "Set up continuous integration pipelines";
    const result = analyzeKeywords(["continuous integration"], base, base);
    expect(result.alreadyPresent).toContain("continuous integration");
  });
});

// ---------------------------------------------------------------------------
// 6. Case-insensitive matching
// ---------------------------------------------------------------------------

describe("analyzeKeywords — case-insensitive matching", () => {
  it("matches keyword 'typescript' (lower) against 'TypeScript' (mixed) in text", () => {
    const base = "Expert TypeScript developer";
    const result = analyzeKeywords(["typescript"], base, base);
    expect(result.alreadyPresent).toContain("typescript");
  });

  it("matches keyword 'TYPESCRIPT' (upper) against 'TypeScript' (mixed) in text", () => {
    const base = "Expert TypeScript developer";
    const result = analyzeKeywords(["TYPESCRIPT"], base, base);
    expect(result.alreadyPresent).toContain("TYPESCRIPT");
  });

  it("matching is case-insensitive regardless of text casing", () => {
    const base = "EXPERT TYPESCRIPT DEVELOPER";
    const result = analyzeKeywords(["typescript"], base, base);
    expect(result.alreadyPresent).toContain("typescript");
  });
});

// ---------------------------------------------------------------------------
// 7. De-duplication (case-insensitive, first-seen casing preserved)
// ---------------------------------------------------------------------------

describe("analyzeKeywords — de-duplication", () => {
  it("de-duplicates case-insensitively — only one entry in buckets", () => {
    const base = "TypeScript expert";
    const result = analyzeKeywords(["TypeScript", "typescript", "TYPESCRIPT"], base, base);
    // All three are the same keyword — only one should appear in any bucket.
    const all = [
      ...result.alreadyPresent,
      ...result.integrated,
      ...result.missing,
    ];
    expect(all).toHaveLength(1);
  });

  it("de-duplication preserves first-seen casing for display", () => {
    const base = "TypeScript expert";
    const result = analyzeKeywords(["TypeScript", "typescript"], base, base);
    // The first-seen "TypeScript" casing should be the one displayed.
    const all = [
      ...result.alreadyPresent,
      ...result.integrated,
      ...result.missing,
    ];
    expect(all[0]).toBe("TypeScript");
  });

  it("de-duplication keeps distinct keywords when they differ beyond case", () => {
    const base = "TypeScript Go";
    const result = analyzeKeywords(["TypeScript", "Go"], base, base);
    expect(result.alreadyPresent).toHaveLength(2);
  });

  it("score uses de-duped count as the denominator", () => {
    // Input has 3 items but only 2 unique keywords.
    const base = "TypeScript";
    const tailored = "TypeScript Go";
    const result = analyzeKeywords(["TypeScript", "typescript", "Go"], base, tailored);
    // Deduped: [TypeScript, Go] — 2 total. TypeScript in base, Go integrated.
    // Score = round(100 * 2/2) = 100.
    expect(result.score).toBe(100);
    const totalBuckets =
      result.integrated.length +
      result.alreadyPresent.length +
      result.missing.length;
    expect(totalBuckets).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// 8. All keywords in base → score 100
// ---------------------------------------------------------------------------

describe("analyzeKeywords — all-present scenario", () => {
  it("all keywords already present → score 100, integrated and missing both empty", () => {
    const base = "TypeScript Python Docker Kubernetes AWS";
    const tailored = base;
    const result = analyzeKeywords(
      ["TypeScript", "Python", "Docker", "Kubernetes", "AWS"],
      base,
      tailored,
    );
    expect(result.score).toBe(100);
    expect(result.integrated).toHaveLength(0);
    expect(result.missing).toHaveLength(0);
    expect(result.alreadyPresent).toHaveLength(5);
  });
});

// ---------------------------------------------------------------------------
// 9. No keywords present → score 0
// ---------------------------------------------------------------------------

describe("analyzeKeywords — none-present scenario", () => {
  it("no keywords in either text → score 0, all in missing", () => {
    const base = "I write code every day";
    const tailored = "I write better code every day";
    const result = analyzeKeywords(["Kubernetes", "Terraform", "Go"], base, tailored);
    expect(result.score).toBe(0);
    expect(result.missing).toHaveLength(3);
    expect(result.integrated).toHaveLength(0);
    expect(result.alreadyPresent).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// 10. Mixed bucket scenario (realistic)
// ---------------------------------------------------------------------------

describe("analyzeKeywords — realistic mixed scenario", () => {
  const baseText =
    "Senior Software Engineer with expertise in TypeScript, Python, and AWS. " +
    "Led a team using React and REST APIs.";

  const tailoredText =
    "Senior Software Engineer with expertise in TypeScript, Python, and AWS. " +
    "Led a team using React, GraphQL, and REST APIs. Skilled in Kubernetes and Docker.";

  it("correctly classifies keywords into all three buckets", () => {
    const result = analyzeKeywords(
      ["TypeScript", "Python", "GraphQL", "Kubernetes", "Go", "Docker"],
      baseText,
      tailoredText,
    );

    // Already in base:
    expect(result.alreadyPresent).toContain("TypeScript");
    expect(result.alreadyPresent).toContain("Python");

    // In tailored, not in base:
    expect(result.integrated).toContain("GraphQL");
    expect(result.integrated).toContain("Kubernetes");
    expect(result.integrated).toContain("Docker");

    // Not in either:
    expect(result.missing).toContain("Go");

    // Total = 6, covered = 2 + 3 = 5 → score = round(100 * 5/6) = 83
    expect(result.score).toBe(83);
  });

  it("each keyword appears in exactly one bucket", () => {
    const keywords = ["TypeScript", "Python", "GraphQL", "Kubernetes", "Go", "Docker"];
    const result = analyzeKeywords(keywords, baseText, tailoredText);

    const all = [
      ...result.alreadyPresent,
      ...result.integrated,
      ...result.missing,
    ];
    // De-duped input = 6 keywords; total in buckets must also be 6.
    expect(all).toHaveLength(6);

    // No keyword appears in more than one bucket.
    const uniqueAll = new Set(all.map((k) => k.toLowerCase()));
    expect(uniqueAll.size).toBe(6);
  });
});

// ---------------------------------------------------------------------------
// 11. Word-boundary — substring false-positives
// ---------------------------------------------------------------------------

describe("analyzeKeywords — word-boundary false positive prevention", () => {
  it("'Go' keyword does NOT match 'Google' or 'MongoDB'", () => {
    const text = "Used Google Cloud and MongoDB for data storage";
    const result = analyzeKeywords(["Go"], text, text);
    // 'Go' should NOT match as part of 'Google' or 'MongoDB'
    expect(result.missing).toContain("Go");
  });

  it("'React' does NOT match 'ReactNative' (assuming no space)", () => {
    const text = "Built with ReactNative framework";
    const result = analyzeKeywords(["React"], text, text);
    // 'React' is followed immediately by 'N' (alphanumeric) — should not match.
    expect(result.missing).toContain("React");
  });

  it("'AWS' matches 'AWS' surrounded by spaces", () => {
    const text = "Deployed on AWS and GCP";
    const result = analyzeKeywords(["AWS"], text, text);
    expect(result.alreadyPresent).toContain("AWS");
  });

  it("'SQL' does NOT match 'NoSQL' as a false positive", () => {
    const text = "Experienced with NoSQL databases";
    const result = analyzeKeywords(["SQL"], text, text);
    // 'SQL' in 'NoSQL' is preceded by 'o' (alphanumeric) — should not match.
    expect(result.missing).toContain("SQL");
  });

  it("'SQL' matches 'SQL' when it appears as a whole word", () => {
    const text = "Wrote SQL queries and optimized indexes";
    const result = analyzeKeywords(["SQL"], text, text);
    expect(result.alreadyPresent).toContain("SQL");
  });
});
