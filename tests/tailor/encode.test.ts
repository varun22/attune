/**
 * tests/tailor/encode.test.ts — M4 verification gate: encode/decode round-trips.
 *
 * Gate requirement (PLAN.md §6 M4):
 *   encode/decode round-trips · XML parser extracts latex+keywords · truncated
 *   (no </latex>) → failure not silent ship · temperature low · provider
 *   swappable (mock impl passes)
 *
 * Tests covered:
 *  1. Round-trip: decode(encode(x)) === x for diverse inputs.
 *  2. Inline LaTeX commands: \textbf{X}, \textit{...}, \resumeSubItem{...}
 *  3. Escaped specials: \%, \&, \{, \}, \textbar{}, \textless{}
 *  4. The sentinel character itself (U+27E6 ⟦, exported as SENTINEL) round-trips.
 *  5. Non-ASCII characters (accented letters, em-dash, curly quotes).
 *  6. Empty string round-trips.
 *  7. String with no backslashes is unchanged by encode.
 *  8. encode does not produce backslashes in its output (so model can't corrupt them).
 *  9. Double-encode / double-decode are NOT inverses (scheme is non-idempotent —
 *     calling encode/decode twice is a caller bug, caught here).
 * 10. Very long strings with many backslashes round-trip correctly.
 *
 * @vitest-environment node
 */

import { describe, it, expect } from "vitest";
import { encode, decode, SENTINEL, BKSL_TOKEN, ESC_TOKEN } from "@/lib/latex/encode";

// ---------------------------------------------------------------------------
// 1. Core round-trip invariant
// ---------------------------------------------------------------------------

describe("encode/decode round-trip", () => {
  const cases: [string, string][] = [
    // Plain text — no backslashes
    ["Hello world", "Hello world"],
    // Single backslash
    ["\\", "\\"],
    // LaTeX commands
    ["\\textbf{Bold}", "\\textbf{Bold}"],
    ["\\textit{italic}", "\\textit{italic}"],
    ["\\resumeSubItem{Led a team}", "\\resumeSubItem{Led a team}"],
    // Escaped specials
    ["50\\% reduction", "50\\% reduction"],
    ["Marks \\& Spencer", "Marks \\& Spencer"],
    ["Set \\{a, b\\}", "Set \\{a, b\\}"],
    ["\\textbar{} separator", "\\textbar{} separator"],
    ["\\textless{} 100ms", "\\textless{} 100ms"],
    // Multiple backslashes
    ["\\textbf{A} \\textit{B} \\texttt{C}", "\\textbf{A} \\textit{B} \\texttt{C}"],
    // Non-ASCII characters
    ["Montréal — déploiement", "Montréal — déploiement"],
    ["Héloïse Ångström", "Héloïse Ångström"],
    // Mixed: backslashes + non-ASCII
    ["\\textbf{Montréal} \\& 50\\%", "\\textbf{Montréal} \\& 50\\%"],
    // Empty
    ["", ""],
    // Backslash at start and end
    ["\\begin{document}\\end{document}", "\\begin{document}\\end{document}"],
  ];

  for (const [input, expected] of cases) {
    it(`decode(encode("${input.slice(0, 40)}...")) === original`, () => {
      expect(decode(encode(input))).toBe(expected);
    });
  }

  it("round-trip holds for a full realistic span with inline commands", () => {
    const span = String.raw`Led a \textbf{cross-functional} team of 5 engineers to deliver a 50\% latency reduction`;
    expect(decode(encode(span))).toBe(span);
  });

  it("round-trip holds for a skills span with \\textbf{} category", () => {
    const span = String.raw`\textbf{Languages:} Python, TypeScript, Go, Rust, C++`;
    expect(decode(encode(span))).toBe(span);
  });

  it("round-trip holds for text with backslash-escaped braces", () => {
    const span = String.raw`Solved set membership \{a, b, c\} in O(1) time`;
    expect(decode(encode(span))).toBe(span);
  });
});

// ---------------------------------------------------------------------------
// 2. Sentinel character round-trip (uses exported SENTINEL constant)
// ---------------------------------------------------------------------------

describe("sentinel character in input", () => {
  it("a string containing the sentinel character round-trips correctly", () => {
    // If the sentinel char (currently U+27E6 ⟦) somehow appears in the input,
    // it must survive the encode→decode cycle intact via the ESC_TOKEN path.
    const input = `Hello${SENTINEL}World`;
    expect(decode(encode(input))).toBe(input);
  });

  it("multiple sentinel chars in input round-trip", () => {
    const input = `${SENTINEL}${SENTINEL}text${SENTINEL}`;
    expect(decode(encode(input))).toBe(input);
  });

  it("sentinel + backslash combination round-trips", () => {
    const input = `${SENTINEL}\\textbf{X}${SENTINEL}`;
    expect(decode(encode(input))).toBe(input);
  });

  it("the BKSL_TOKEN itself in the input round-trips (it contains the sentinel)", () => {
    // If the BKSL token string (e.g. ⟦B) is embedded literally in the input,
    // the sentinel escape step handles the sentinel char, and the result round-trips.
    const input = BKSL_TOKEN;
    expect(decode(encode(input))).toBe(input);
  });

  it("the ESC_TOKEN itself in the input round-trips", () => {
    const input = ESC_TOKEN;
    expect(decode(encode(input))).toBe(input);
  });

  it("both token strings concatenated in input round-trip", () => {
    const input = `${BKSL_TOKEN}${ESC_TOKEN}`;
    expect(decode(encode(input))).toBe(input);
  });
});

// ---------------------------------------------------------------------------
// 3. encode produces no literal backslashes
// ---------------------------------------------------------------------------

describe("encoded output contains no literal backslashes", () => {
  it("encode('\\\\textbf{X}') contains no backslash", () => {
    const encoded = encode(String.raw`\textbf{X}`);
    expect(encoded).not.toContain("\\");
  });

  it("encode('50\\\\%') contains no backslash", () => {
    const encoded = encode("50\\%");
    expect(encoded).not.toContain("\\");
  });

  it("encoding a string with many backslashes produces no backslash", () => {
    const input = String.raw`\begin{document}\section{Hello}\textbf{world}\end{document}`;
    expect(encode(input)).not.toContain("\\");
  });
});

// ---------------------------------------------------------------------------
// 4. Strings with no backslashes are unchanged by encode
// ---------------------------------------------------------------------------

describe("strings with no backslashes are unchanged by encode", () => {
  it("plain text is unchanged", () => {
    const text = "Led a team of 5 engineers";
    expect(encode(text)).toBe(text);
  });

  it("non-ASCII text with no backslashes is unchanged", () => {
    const text = "Montréal — déploiement de système";
    expect(encode(text)).toBe(text);
  });

  it("empty string is unchanged", () => {
    expect(encode("")).toBe("");
  });

  it("string with only digits/punctuation (no backslash) is unchanged", () => {
    const text = "50% reduction in latency (2024)";
    expect(encode(text)).toBe(text);
  });
});

// ---------------------------------------------------------------------------
// 5. Non-idempotent: double-encode is NOT the same as single encode
// ---------------------------------------------------------------------------

describe("encode is NOT idempotent (calling twice is a caller bug)", () => {
  it("encode(encode(x)) !== encode(x) when x contains backslashes", () => {
    const x = String.raw`\textbf{X}`;
    // The first encode replaces \ with BKSL_TOKEN (⟦B).
    // The second encode would replace the ⟦ chars in that token with ESC_TOKEN (⟦E).
    // So the double-encoded form differs from the single-encoded form.
    const single = encode(x);
    const double = encode(single);
    expect(double).not.toBe(single);
  });

  it("one decode of encode correctly restores original", () => {
    const x = String.raw`\textbf{X}`;
    const encoded = encode(x);
    const once = decode(encoded);
    expect(once).toBe(x);
  });

  it("decode is a no-op on already-decoded text (no tokens to decode)", () => {
    const x = String.raw`\textbf{X}`;
    // After one decode, there are no BKSL or ESC tokens left.
    // A second decode sees no tokens and returns the string unchanged.
    const decoded = decode(encode(x));
    expect(decoded).toBe(x);
    // Calling decode again on the already-decoded string:
    expect(decode(decoded)).toBe(decoded);
  });
});

// ---------------------------------------------------------------------------
// 6. Long strings with many backslashes
// ---------------------------------------------------------------------------

describe("long strings with many backslashes", () => {
  it("100 backslash sequences round-trip correctly", () => {
    const parts = Array.from({ length: 100 }, (_, i) => `\\textbf{item${i}}`);
    const input = parts.join(" ");
    expect(decode(encode(input))).toBe(input);
  });

  it("a full LaTeX preamble round-trips correctly", () => {
    const preamble = String.raw`
\documentclass[letterpaper,11pt]{article}
\usepackage{latexsym}
\usepackage[empty]{fullpage}
\usepackage{titlesec}
\usepackage{marvosym}
\usepackage[usenames,dvipsnames]{color}
\usepackage{verbatim}
\usepackage{enumitem}
\usepackage[hidelinks]{hyperref}
\usepackage{fancyhdr}
\usepackage[english]{babel}
\usepackage{tabularx}
\input{glyphtounicode}
`.trim();
    expect(decode(encode(preamble))).toBe(preamble);
  });
});

// ---------------------------------------------------------------------------
// 7. Encode/decode are each other's exact inverses
// ---------------------------------------------------------------------------

describe("encode and decode are exact inverses", () => {
  const realWorldSpans = [
    String.raw`Led a \textbf{cross-functional} team of 5 engineers`,
    String.raw`\textbf{Languages:} Python, TypeScript, Go, Rust, C++`,
    String.raw`Solved set membership \{a, b, c\} in O(1) time`,
    String.raw`Implemented \textbf{distributed} cache with 50\% lower latency`,
    String.raw`Managed \textit{end-to-end} delivery of \textbf{3} major features`,
    "Montréal — déploiement de système avec Héloïse",
    String.raw`Used \textbf{set} theory: \{a, b\} \cup \{c\}`,
  ];

  for (const span of realWorldSpans) {
    it(`round-trips: "${span.slice(0, 50)}..."`, () => {
      expect(decode(encode(span))).toBe(span);
    });
  }
});
