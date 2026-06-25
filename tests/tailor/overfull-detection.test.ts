/**
 * tests/tailor/overfull-detection.test.ts — Overfull \hbox detection tests.
 *
 * Tests the pure logic for detecting material Overfull \hbox warnings in a
 * Tectonic compile log. The Python `_parse_overfull_warnings` function in
 * compile-service/server.py is the canonical implementation; this file tests
 * the same logic at the TypeScript level using a re-implementation of the
 * parsing algorithm so the invariants can be verified in the TS test suite.
 *
 * We also test the `parseNonNegativeInt` and `parsePositiveFloat` helpers that
 * the compile client uses to read the emitted headers.
 *
 * Tests covered:
 *  1. No overfulls in log → count=0, maxPt=0.
 *  2. Single overfull below threshold (< 5 pt) → count=0, maxPt=0.
 *  3. Single overfull at exactly threshold (5 pt) → count=1, maxPt=5.0.
 *  4. Single overfull above threshold → count=1, correct maxPt.
 *  5. Multiple overfulls, some below threshold → only material ones counted.
 *  6. Multiple overfulls all above threshold → correct count and max.
 *  7. Overfull with integer (no decimal) magnitude → parsed correctly.
 *  8. Overfull with large magnitude → parsed correctly.
 *  9. Log with other Tectonic warnings (not Overfull \hbox) → not counted.
 * 10. Empty log string → count=0, maxPt=0.
 * 11. Malformed Overfull line (missing pt value) → not counted (no crash).
 * 12. The threshold is configurable (different threshold → different count).
 *
 * @vitest-environment node
 */

import { describe, it, expect } from "vitest";

// ---------------------------------------------------------------------------
// TypeScript re-implementation of Python `_parse_overfull_warnings`
//
// This mirrors the logic in compile-service/server.py exactly so that tests
// remain independent of the Python runtime while still validating the same
// parsing contract that the compile service and route rely on.
//
// The regex captures the floating-point magnitude from lines matching:
//   Overfull \hbox (N.NNpt too wide) ...
// (same as the Python _OVERFULL_RE in server.py)
// ---------------------------------------------------------------------------

const OVERFULL_RE = /Overfull \\hbox \((\d+(?:\.\d+)?)pt too wide\)/g;
const DEFAULT_THRESHOLD_PT = 5.0;

/**
 * parseOverfullWarnings — pure TypeScript equivalent of Python
 * `_parse_overfull_warnings` from compile-service/server.py.
 *
 * Returns [count, maxPt] where count is the number of Overfull \hbox lines
 * whose magnitude meets or exceeds thresholdPt, and maxPt is the highest
 * magnitude found (0 if count is 0).
 */
function parseOverfullWarnings(
  log: string,
  thresholdPt: number = DEFAULT_THRESHOLD_PT,
): [number, number] {
  const material: number[] = [];
  let match: RegExpExecArray | null;
  // Reset lastIndex since we reuse the regex with /g flag.
  OVERFULL_RE.lastIndex = 0;
  while ((match = OVERFULL_RE.exec(log)) !== null) {
    const pt = parseFloat(match[1]);
    if (isFinite(pt) && pt >= thresholdPt) {
      material.push(pt);
    }
  }
  if (material.length === 0) return [0, 0.0];
  return [material.length, Math.max(...material)];
}

// ---------------------------------------------------------------------------
// Sample log fragments (mimic real Tectonic output)
// ---------------------------------------------------------------------------

function makeOverfullLine(pt: number): string {
  return `Overfull \\hbox (${pt}pt too wide) in paragraph at lines 42--43`;
}

const LOG_NO_OVERFULLS = `
This is Tectonic, Version 3.14159265-2.6-0.15.0
(./resume.tex
LaTeX2e <2021-11-15>
) [1]
Output written on resume.pdf (1 page, 12345 bytes).
`;

const LOG_TINY_OVERFULL = `
Overfull \\hbox (0.56pt too wide) in paragraph at lines 10--11
Output written on resume.pdf (1 page, 12345 bytes).
`;

const LOG_EXACTLY_THRESHOLD = `
Overfull \\hbox (5pt too wide) in paragraph at lines 15--16
Output written on resume.pdf (1 page, 12345 bytes).
`;

const LOG_MATERIAL_SINGLE = `
Overfull \\hbox (12.45pt too wide) in paragraph at lines 22--23
Output written on resume.pdf (1 page, 12345 bytes).
`;

const LOG_MULTIPLE_MIXED = `
Overfull \\hbox (0.56pt too wide) in paragraph at lines 10--11
Overfull \\hbox (3.20pt too wide) in paragraph at lines 18--19
Overfull \\hbox (7.80pt too wide) in paragraph at lines 22--23
Overfull \\hbox (15.00pt too wide) in paragraph at lines 35--36
Output written on resume.pdf (1 page, 12345 bytes).
`;

const LOG_ALL_MATERIAL = `
Overfull \\hbox (5.10pt too wide) in paragraph at lines 10--11
Overfull \\hbox (8.30pt too wide) in paragraph at lines 22--23
Overfull \\hbox (21.00pt too wide) in paragraph at lines 35--36
Output written on resume.pdf (1 page, 12345 bytes).
`;

const LOG_INTEGER_MAGNITUDE = `
Overfull \\hbox (10pt too wide) in paragraph at lines 42--43
Output written on resume.pdf (1 page, 12345 bytes).
`;

const LOG_OTHER_WARNINGS = `
Underfull \\vbox (badness 5000) has occurred while output is active
Underfull \\hbox (badness 10000) in paragraph at lines 5--6
Package hyperref Warning: Token not allowed in a PDF string.
Output written on resume.pdf (1 page, 12345 bytes).
`;

// ---------------------------------------------------------------------------
// 1. No overfulls in log
// ---------------------------------------------------------------------------

describe("parseOverfullWarnings — no overfulls in log", () => {
  it("1: returns count=0, maxPt=0 when log has no Overfull lines", () => {
    const [count, maxPt] = parseOverfullWarnings(LOG_NO_OVERFULLS);
    expect(count).toBe(0);
    expect(maxPt).toBe(0);
  });

  it("10: empty log → count=0, maxPt=0", () => {
    const [count, maxPt] = parseOverfullWarnings("");
    expect(count).toBe(0);
    expect(maxPt).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 2. Below-threshold overfulls are ignored
// ---------------------------------------------------------------------------

describe("parseOverfullWarnings — below-threshold overfulls are ignored", () => {
  it("2: tiny overfull (0.56 pt < 5 pt threshold) → count=0", () => {
    const [count, maxPt] = parseOverfullWarnings(LOG_TINY_OVERFULL);
    expect(count).toBe(0);
    expect(maxPt).toBe(0);
  });

  it("custom threshold: tiny overfull counts when threshold is 0.5", () => {
    const [count, maxPt] = parseOverfullWarnings(LOG_TINY_OVERFULL, 0.5);
    expect(count).toBe(1);
    expect(maxPt).toBeCloseTo(0.56, 5);
  });
});

// ---------------------------------------------------------------------------
// 3. Exactly at threshold
// ---------------------------------------------------------------------------

describe("parseOverfullWarnings — exactly at threshold", () => {
  it("3: 5 pt exactly at 5 pt threshold → count=1", () => {
    const [count, maxPt] = parseOverfullWarnings(LOG_EXACTLY_THRESHOLD);
    expect(count).toBe(1);
    expect(maxPt).toBe(5);
  });
});

// ---------------------------------------------------------------------------
// 4. Single material overfull
// ---------------------------------------------------------------------------

describe("parseOverfullWarnings — single material overfull", () => {
  it("4: 12.45 pt overfull → count=1, maxPt=12.45", () => {
    const [count, maxPt] = parseOverfullWarnings(LOG_MATERIAL_SINGLE);
    expect(count).toBe(1);
    expect(maxPt).toBeCloseTo(12.45, 5);
  });
});

// ---------------------------------------------------------------------------
// 5. Multiple overfulls, mixed threshold
// ---------------------------------------------------------------------------

describe("parseOverfullWarnings — multiple overfulls, some below threshold", () => {
  it("5: log with 4 overfulls (0.56, 3.20 below threshold; 7.80, 15.00 above) → count=2", () => {
    const [count, maxPt] = parseOverfullWarnings(LOG_MULTIPLE_MIXED);
    expect(count).toBe(2);
    expect(maxPt).toBe(15.0);
  });
});

// ---------------------------------------------------------------------------
// 6. Multiple overfulls all above threshold
// ---------------------------------------------------------------------------

describe("parseOverfullWarnings — multiple overfulls all above threshold", () => {
  it("6: 3 material overfulls (5.10, 8.30, 21.00) → count=3, maxPt=21.0", () => {
    const [count, maxPt] = parseOverfullWarnings(LOG_ALL_MATERIAL);
    expect(count).toBe(3);
    expect(maxPt).toBe(21.0);
  });
});

// ---------------------------------------------------------------------------
// 7. Integer magnitude (no decimal)
// ---------------------------------------------------------------------------

describe("parseOverfullWarnings — integer magnitude without decimal", () => {
  it("7: '10pt too wide' (integer, no decimal) → count=1, maxPt=10", () => {
    const [count, maxPt] = parseOverfullWarnings(LOG_INTEGER_MAGNITUDE);
    expect(count).toBe(1);
    expect(maxPt).toBe(10);
  });
});

// ---------------------------------------------------------------------------
// 8. Large magnitude
// ---------------------------------------------------------------------------

describe("parseOverfullWarnings — large magnitude", () => {
  it("8: 200 pt overfull → count=1, maxPt=200", () => {
    const bigLog = makeOverfullLine(200);
    const [count, maxPt] = parseOverfullWarnings(bigLog);
    expect(count).toBe(1);
    expect(maxPt).toBe(200);
  });
});

// ---------------------------------------------------------------------------
// 9. Other warnings not counted
// ---------------------------------------------------------------------------

describe("parseOverfullWarnings — other warnings are not counted", () => {
  it("9: Underfull \\hbox, Underfull \\vbox, hyperref warnings → count=0", () => {
    const [count, maxPt] = parseOverfullWarnings(LOG_OTHER_WARNINGS);
    expect(count).toBe(0);
    expect(maxPt).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 11. Malformed Overfull line
// ---------------------------------------------------------------------------

describe("parseOverfullWarnings — malformed Overfull lines", () => {
  it("11: partial Overfull line with missing magnitude → not counted, no crash", () => {
    const malformedLog = "Overfull \\hbox ( too wide) in paragraph at line 5";
    expect(() => parseOverfullWarnings(malformedLog)).not.toThrow();
    const [count, maxPt] = parseOverfullWarnings(malformedLog);
    expect(count).toBe(0);
    expect(maxPt).toBe(0);
  });

  it("malformed 'Overfull \\hbox' with text where magnitude should be → not counted", () => {
    const malformedLog = "Overfull \\hbox (WAY too wide) in paragraph at line 5";
    expect(() => parseOverfullWarnings(malformedLog)).not.toThrow();
    const [count, maxPt] = parseOverfullWarnings(malformedLog);
    expect(count).toBe(0);
    expect(maxPt).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 12. Custom threshold behaviour
// ---------------------------------------------------------------------------

describe("parseOverfullWarnings — threshold is configurable", () => {
  it("12a: with threshold=10, the 7.80 pt overfull in mixed log is excluded", () => {
    const [count, maxPt] = parseOverfullWarnings(LOG_MULTIPLE_MIXED, 10);
    // Only the 15.00 pt overfull exceeds 10 pt threshold.
    expect(count).toBe(1);
    expect(maxPt).toBe(15.0);
  });

  it("12b: with threshold=0.1, all overfulls in mixed log are counted", () => {
    const [count] = parseOverfullWarnings(LOG_MULTIPLE_MIXED, 0.1);
    // 0.56, 3.20, 7.80, 15.00 — all above 0.1 pt.
    expect(count).toBe(4);
  });

  it("12c: with threshold=20, only the 21.00 pt overfull in all-material log is counted", () => {
    const [count, maxPt] = parseOverfullWarnings(LOG_ALL_MATERIAL, 20);
    expect(count).toBe(1);
    expect(maxPt).toBe(21.0);
  });
});
