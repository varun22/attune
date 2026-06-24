/**
 * tests/latex/sentinel-guard.test.ts — M6 Part B: Orphaned-sentinel integrity guard.
 *
 * ## What is tested
 *
 * 1. assertNoOrphanSentinels unit tests:
 *    - Well-formed encoded strings (no orphan) → no throw.
 *    - Orphaned ⟦ at end-of-string → SentinelIntegrityError.
 *    - ⟦ followed by a non-B/non-E character → SentinelIntegrityError.
 *    - ⟦ followed by whitespace → SentinelIntegrityError.
 *    - Multiple valid tokens → no throw.
 *    - Valid token immediately followed by another valid token → no throw.
 *
 * 2. Round-trip still holds after guard passes:
 *    - encode(text) passes the guard; decode(encode(text)) === text.
 *
 * 3. SentinelIntegrityError carries the orphan index and a short excerpt.
 *
 * @vitest-environment node
 */

import { describe, it, expect } from "vitest";
import {
  encode,
  decode,
  SENTINEL,
  BKSL_TOKEN,
  ESC_TOKEN,
  assertNoOrphanSentinels,
  SentinelIntegrityError,
} from "@/lib/latex/encode";

// ---------------------------------------------------------------------------
// 1. Well-formed encoded strings — no throw
// ---------------------------------------------------------------------------

describe("assertNoOrphanSentinels — well-formed strings pass", () => {
  it("empty string passes", () => {
    expect(() => assertNoOrphanSentinels("")).not.toThrow();
  });

  it("plain ASCII with no sentinels passes", () => {
    expect(() => assertNoOrphanSentinels("Hello world")).not.toThrow();
  });

  it("encoded form of a backslash (BKSL_TOKEN) passes", () => {
    expect(() => assertNoOrphanSentinels(BKSL_TOKEN)).not.toThrow();
  });

  it("encoded form of the sentinel itself (ESC_TOKEN) passes", () => {
    expect(() => assertNoOrphanSentinels(ESC_TOKEN)).not.toThrow();
  });

  it("multiple BKSL tokens in sequence pass", () => {
    const text = `${BKSL_TOKEN}textbf{X}${BKSL_TOKEN}textit{Y}`;
    expect(() => assertNoOrphanSentinels(text)).not.toThrow();
  });

  it("BKSL followed immediately by ESC_TOKEN passes", () => {
    // ⟦B⟦E — two valid tokens adjacent
    const text = `${BKSL_TOKEN}${ESC_TOKEN}`;
    expect(() => assertNoOrphanSentinels(text)).not.toThrow();
  });

  it("encoded output from encode() always passes the guard", () => {
    const inputs = [
      String.raw`\textbf{Led a team of 5}`,
      String.raw`50\% reduction in latency`,
      String.raw`\begin{document}\section{Hello}\end{document}`,
      `no backslashes at all`,
      `${SENTINEL}already has sentinel${SENTINEL}`,
    ];
    for (const input of inputs) {
      const encoded = encode(input);
      expect(() => assertNoOrphanSentinels(encoded)).not.toThrow();
    }
  });

  it("round-trip still holds after guard passes on encoded output", () => {
    const spans = [
      String.raw`Led a \textbf{cross-functional} team`,
      String.raw`\textbf{Languages:} Python, TypeScript`,
      "Plain text with no LaTeX",
    ];
    for (const span of spans) {
      const encoded = encode(span);
      assertNoOrphanSentinels(encoded); // must not throw
      expect(decode(encoded)).toBe(span);
    }
  });
});

// ---------------------------------------------------------------------------
// 2. Orphaned sentinels — must throw SentinelIntegrityError
// ---------------------------------------------------------------------------

describe("assertNoOrphanSentinels — orphaned sentinels throw", () => {
  it("bare sentinel at end-of-string throws", () => {
    const text = `hello${SENTINEL}`;
    expect(() => assertNoOrphanSentinels(text)).toThrow(SentinelIntegrityError);
  });

  it("sentinel followed by an unknown letter throws", () => {
    // ⟦X is not ⟦B or ⟦E — orphaned
    const text = `prefix${SENTINEL}Xsuffix`;
    expect(() => assertNoOrphanSentinels(text)).toThrow(SentinelIntegrityError);
  });

  it("sentinel followed by a digit throws", () => {
    const text = `${SENTINEL}1`;
    expect(() => assertNoOrphanSentinels(text)).toThrow(SentinelIntegrityError);
  });

  it("sentinel followed by a space throws", () => {
    // Model split the token and inserted whitespace — common corruption pattern
    const text = `${SENTINEL} B`;
    expect(() => assertNoOrphanSentinels(text)).toThrow(SentinelIntegrityError);
  });

  it("sentinel followed by a newline throws", () => {
    const text = `${SENTINEL}\nB`;
    expect(() => assertNoOrphanSentinels(text)).toThrow(SentinelIntegrityError);
  });

  it("two valid tokens then an orphan throws", () => {
    // ⟦B⟦E⟦X — first two valid, third orphaned
    const text = `${BKSL_TOKEN}${ESC_TOKEN}${SENTINEL}X`;
    expect(() => assertNoOrphanSentinels(text)).toThrow(SentinelIntegrityError);
  });

  it("orphan in the middle of an otherwise-valid string throws", () => {
    const text = `${BKSL_TOKEN}some text${SENTINEL}?more text${ESC_TOKEN}`;
    expect(() => assertNoOrphanSentinels(text)).toThrow(SentinelIntegrityError);
  });
});

// ---------------------------------------------------------------------------
// 3. SentinelIntegrityError carries useful metadata
// ---------------------------------------------------------------------------

describe("SentinelIntegrityError carries orphanIndex and excerpt", () => {
  it("error has name SentinelIntegrityError", () => {
    const text = `abc${SENTINEL}`;
    let caught: unknown;
    try {
      assertNoOrphanSentinels(text);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(SentinelIntegrityError);
    if (caught instanceof SentinelIntegrityError) {
      expect(caught.name).toBe("SentinelIntegrityError");
    }
  });

  it("error carries the correct orphanIndex", () => {
    const prefix = "abcde"; // length 5
    const text = `${prefix}${SENTINEL}`; // orphan at index 5
    let caught: SentinelIntegrityError | undefined;
    try {
      assertNoOrphanSentinels(text);
    } catch (e) {
      if (e instanceof SentinelIntegrityError) caught = e;
    }
    expect(caught).toBeDefined();
    expect(caught?.orphanIndex).toBe(5);
  });

  it("error carries an excerpt string", () => {
    const text = `hello${SENTINEL}world`;
    let caught: SentinelIntegrityError | undefined;
    try {
      assertNoOrphanSentinels(text);
    } catch (e) {
      if (e instanceof SentinelIntegrityError) caught = e;
    }
    expect(caught?.excerpt).toBeDefined();
    expect(typeof caught?.excerpt).toBe("string");
    expect(caught?.excerpt.length).toBeGreaterThan(0);
  });

  it("error message does not contain the full string (privacy — excerpt is short)", () => {
    // The guard is called on encoded model output which may echo resume content.
    // The excerpt must be ≤40 chars (window around the orphan) — it's structural
    // noise (token bytes), not prose content, but we still keep it short.
    const text = `padding-padding-padding${SENTINEL}X`;
    let caught: SentinelIntegrityError | undefined;
    try {
      assertNoOrphanSentinels(text);
    } catch (e) {
      if (e instanceof SentinelIntegrityError) caught = e;
    }
    expect(caught?.excerpt.length).toBeLessThanOrEqual(40);
  });
});

// ---------------------------------------------------------------------------
// 4. Valid tokens immediately adjacent — guard does not over-fire
// ---------------------------------------------------------------------------

describe("assertNoOrphanSentinels — adjacent valid tokens do not trigger", () => {
  it("BKSL_TOKEN + BKSL_TOKEN is valid (two consecutive backslash encodings)", () => {
    expect(() => assertNoOrphanSentinels(`${BKSL_TOKEN}${BKSL_TOKEN}`)).not.toThrow();
  });

  it("ESC_TOKEN + BKSL_TOKEN is valid", () => {
    expect(() => assertNoOrphanSentinels(`${ESC_TOKEN}${BKSL_TOKEN}`)).not.toThrow();
  });

  it("long encoded LaTeX preamble passes without throwing", () => {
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
    const encoded = encode(preamble);
    expect(() => assertNoOrphanSentinels(encoded)).not.toThrow();
    expect(decode(encoded)).toBe(preamble);
  });
});
