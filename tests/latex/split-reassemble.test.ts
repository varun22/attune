/**
 * tests/latex/split-reassemble.test.ts — M3 verification gate.
 *
 * Gate requirement (PLAN.md §6 M3):
 *   round-trip property test: extract+reinsert(original spans) === original,
 *   byte-for-byte, across all sample resumes.
 *
 * Tests covered:
 *  1. Round-trip identity on all three fixtures (template, itemize, moderncv).
 *  2. Spans never capture a structural command boundary.
 *  3. Escaped specials (\%, \&, \textbar{}, \textless{}) survive byte-for-byte.
 *  4. A span rewritten to different text reinserts at the correct position
 *     without shifting later spans (offset-stability under length change).
 *  5. Missing spans in rewriteMap are left verbatim (safe partial-rewrite).
 *  6. Tier-2 fallback: empty doc (no recognised commands) → usedFallback=true.
 *  7. Targeted structural-immutability checks: \section{}, \href{}, dates, URLs.
 *  8. reassemble throws on overlapping spans (defensive invariant).
 *  9. \resumeSubheading argument extraction: arg1 & arg3 are spans, arg2 & arg4 are not.
 * 10. Skills \item{\small ...} pattern: content after \small is extracted.
 * 11. Non-ASCII round-trip (Fix 2): unicode-resume.tex with accented chars, em-dash,
 *     curly quotes — guards against a future regression to byte-based slicing.
 * 12. Escaped-brace round-trip (Fix 3): \{ and \} inside a span are preserved intact
 *     and do not truncate the brace-depth matcher.
 *
 * @vitest-environment node
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { extractSpans } from "@/lib/latex/split";
import { reassemble } from "@/lib/latex/reassemble";
import type { ExtractedSpan } from "@/lib/types";

// ---------------------------------------------------------------------------
// Fixture loader
// ---------------------------------------------------------------------------

// Use import.meta.url for ESM compatibility with vitest.
const FIXTURES_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "fixtures",
  "resumes"
);

function loadFixture(name: string): string {
  return readFileSync(join(FIXTURES_DIR, name), "utf-8");
}

// ---------------------------------------------------------------------------
// Helper: build identity rewriteMap (every span → its own original text)
// ---------------------------------------------------------------------------

function identityMap(
  source: string,
  spans: ExtractedSpan[]
): Record<string, string> {
  return Object.fromEntries(
    spans.map((s) => [s.id, source.slice(s.start, s.end)])
  );
}

// ---------------------------------------------------------------------------
// 1. Round-trip identity — all three fixtures
// ---------------------------------------------------------------------------

describe("Round-trip identity", () => {
  const fixtures = ["template.tex", "itemize-resume.tex", "moderncv-resume.tex"];

  for (const fixtureName of fixtures) {
    it(`reassemble(extract(original spans)) === original — ${fixtureName}`, () => {
      const source = loadFixture(fixtureName);
      const { spans } = extractSpans(source);

      // Every span's text must equal source.slice(start, end)
      for (const span of spans) {
        expect(source.slice(span.start, span.end)).toBe(span.text);
      }

      // Full round-trip: substituting every span with its original text
      // must reproduce the exact original document.
      const map = identityMap(source, spans);
      const rebuilt = reassemble(source, spans, map);
      expect(rebuilt).toBe(source);
    });
  }
});

// ---------------------------------------------------------------------------
// 2. Span offset contract: source.slice(start, end) === span.text
// ---------------------------------------------------------------------------

describe("Span offset contract", () => {
  it("every span satisfies source.slice(start, end) === text for template.tex", () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);
    expect(spans.length).toBeGreaterThan(0);
    for (const span of spans) {
      expect(source.slice(span.start, span.end)).toBe(span.text);
    }
  });

  it("spans are sorted by start offset", () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);
    for (let i = 1; i < spans.length; i++) {
      expect(spans[i].start).toBeGreaterThanOrEqual(spans[i - 1].end);
    }
  });

  it("no two spans overlap", () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);
    for (let i = 1; i < spans.length; i++) {
      expect(spans[i].start).toBeGreaterThanOrEqual(spans[i - 1].end);
    }
  });

  it("span ids are in reading order (S1, S2, …)", () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);
    spans.forEach((span, i) => {
      expect(span.id).toBe(`S${i + 1}`);
    });
  });
});

// ---------------------------------------------------------------------------
// 3. Escaped specials survive byte-for-byte
// ---------------------------------------------------------------------------

describe("Escaped specials round-trip", () => {
  it("\\% survives in a span (50\\% example)", () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);
    // One bullet mentions "50\%" — the span text must contain "50\\%".
    const bulletWith50 = spans.find((s) => s.text.includes("50\\%"));
    expect(bulletWith50).toBeDefined();
    expect(bulletWith50!.text).toContain("50\\%");
    // Round-trip preserves it.
    const rebuilt = reassemble(source, spans, identityMap(source, spans));
    expect(rebuilt).toBe(source);
  });

  it("\\textbar{} survives in a \resumeSubheading arg1 span", () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);
    // The first Experience subheading arg1 is
    // "CodeLab @ UC Davis \textbar{} Reddit Developer Platform"
    const spanWithBar = spans.find((s) => s.text.includes("\\textbar{}"));
    expect(spanWithBar).toBeDefined();
  });

  it("\\textless{} survives in a bullet span", () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);
    const spanWithLt = spans.find((s) => s.text.includes("\\textless{}"));
    expect(spanWithLt).toBeDefined();
  });

  it("\\textbf{...} inline markup survives in span text", () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);
    const spanWithBf = spans.find((s) => s.text.includes("\\textbf{"));
    expect(spanWithBf).toBeDefined();
    // The inline markup must be intact — a partial match like \textbf would
    // be a structural corruption.
    expect(spanWithBf!.text).toMatch(/\\textbf\{[^}]+\}/);
  });
});

// ---------------------------------------------------------------------------
// 4. Length-change reinsertion — later spans unaffected
// ---------------------------------------------------------------------------

describe("Offset stability under length change", () => {
  it("rewriting one span does not shift later spans", () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);
    expect(spans.length).toBeGreaterThanOrEqual(2);

    // Rewrite span S1 to a shorter/different text.
    const firstSpan = spans[0];
    const shortReplacement = "X";

    const map: Record<string, string> = {};
    for (const s of spans) {
      map[s.id] = s.id === firstSpan.id ? shortReplacement : s.text;
    }

    const rebuilt = reassemble(source, spans, map);

    // The rebuilt doc must differ from source (S1 was changed).
    expect(rebuilt).not.toBe(source);

    // Every OTHER span's content must appear verbatim in the rebuilt doc.
    // We verify this by checking that source.slice(span.start, span.end)
    // appears in the rebuilt string for all spans except firstSpan.
    for (const s of spans) {
      if (s.id === firstSpan.id) continue;
      expect(rebuilt).toContain(s.text);
    }
  });

  it("expanding a span (longer replacement) does not corrupt later spans", () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);
    expect(spans.length).toBeGreaterThanOrEqual(3);

    const targetSpan = spans[0];
    const longReplacement =
      "A much longer replacement text that definitely exceeds the original span length by a substantial margin";

    const map: Record<string, string> = {};
    for (const s of spans) {
      map[s.id] = s.id === targetSpan.id ? longReplacement : s.text;
    }

    const rebuilt = reassemble(source, spans, map);
    // The long replacement must appear in the output.
    expect(rebuilt).toContain(longReplacement);
    // All other spans must appear verbatim.
    for (const s of spans) {
      if (s.id === targetSpan.id) continue;
      expect(rebuilt).toContain(s.text);
    }
  });

  it("reassemble with all original texts produces exact original (offset-stability sanity)", () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);
    // This is the core round-trip property, tested again explicitly here.
    const map: Record<string, string> = {};
    for (const s of spans) map[s.id] = s.text;
    expect(reassemble(source, spans, map)).toBe(source);
  });
});

// ---------------------------------------------------------------------------
// 5. Partial rewrite — missing spans use original text
// ---------------------------------------------------------------------------

describe("Partial rewrite (missing span ids use original text)", () => {
  it("empty rewriteMap produces exact original", () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);
    const rebuilt = reassemble(source, spans, {});
    expect(rebuilt).toBe(source);
  });

  it("rewriteMap with only one entry rewrites that span only", () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);
    if (spans.length === 0) return;

    const target = spans[0];
    const rebuilt = reassemble(source, spans, { [target.id]: "REPLACED" });

    // The replaced text appears.
    expect(rebuilt).toContain("REPLACED");
    // The original text of that span no longer appears at its exact location.
    // (We can't say it doesn't appear anywhere — it might be elsewhere — but
    // the rebuilt string must be different from source.)
    expect(rebuilt).not.toBe(source);
    // The rest of source is unchanged — verify by checking surrounding context.
    const prefix = source.slice(0, target.start);
    const suffix = source.slice(target.end);
    expect(rebuilt.startsWith(prefix)).toBe(true);
    expect(rebuilt.endsWith(suffix)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 6. Tier-2 fallback seam
// ---------------------------------------------------------------------------

describe("Tier-2 fallback seam", () => {
  it("returns usedFallback:true and empty spans for a doc with no recognised commands", () => {
    const minimalDoc = String.raw`
\documentclass{article}
\begin{document}
Hello, world.
\end{document}
`;
    const result = extractSpans(minimalDoc);
    expect(result.usedFallback).toBe(true);
    expect(result.spans).toHaveLength(0);
  });

  it("returns usedFallback:false when spans are found", () => {
    const source = loadFixture("template.tex");
    const result = extractSpans(source);
    expect(result.usedFallback).toBe(false);
    expect(result.spans.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// 7. Structural immutability — things that must NOT become spans
// ---------------------------------------------------------------------------

describe("Structural immutability — commands that must not become spans", () => {
  it("\\section{Education} heading text is not a span", () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);
    const sectionSpan = spans.find((s) => s.text.trim() === "Education");
    expect(sectionSpan).toBeUndefined();
  });

  it("\\section{Experience} heading text is not a span", () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);
    const sectionSpan = spans.find((s) => s.text.trim() === "Experience");
    expect(sectionSpan).toBeUndefined();
  });

  it("date arguments of \\resumeSubheading are not spans", () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);
    // Date ranges like "Oct 2025 -- Jan 2026" must not appear as spans.
    const dateSpan = spans.find(
      (s) =>
        /^[A-Z][a-z]+ \d{4} -- [A-Z][a-z]+ \d{4}$/.test(s.text.trim()) ||
        /^Month Year -- Month Year$/.test(s.text.trim())
    );
    expect(dateSpan).toBeUndefined();
  });

  it("location arguments of \\resumeSubheading are not spans", () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);
    // Locations: "Remote", "India", "City, State"
    const locationSpan = spans.find(
      (s) =>
        s.text.trim() === "Remote" ||
        s.text.trim() === "India" ||
        s.text.trim() === "City, State"
    );
    expect(locationSpan).toBeUndefined();
  });

  it("URL arguments of \\href are not spans", () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);
    const urlSpan = spans.find(
      (s) => s.text.startsWith("https://") || s.text.startsWith("http://")
    );
    expect(urlSpan).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// 8. reassemble throws on overlapping spans
// ---------------------------------------------------------------------------

describe("reassemble overlap detection", () => {
  it("throws RangeError when spans overlap", () => {
    const source = "Hello world and more text here";
    const overlappingSpans: ExtractedSpan[] = [
      { id: "S1", text: "Hello world", start: 0, end: 11 },
      { id: "S2", text: "world and", start: 6, end: 15 }, // overlaps S1
    ];
    expect(() => reassemble(source, overlappingSpans, {})).toThrow(RangeError);
  });
});

// ---------------------------------------------------------------------------
// 9. \\resumeSubheading argument extraction details
// ---------------------------------------------------------------------------

describe("\\resumeSubheading argument extraction", () => {
  it("arg1 (org name) is a span", () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);
    // "Solidigm" appears as arg1 in an Experience entry.
    const solidigm = spans.find((s) => s.text.includes("Solidigm"));
    expect(solidigm).toBeDefined();
  });

  it("arg3 (role) is a span", () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);
    // "Software Engineer" appears as arg3.
    const roleSpan = spans.find((s) => s.text.trim() === "Software Engineer");
    expect(roleSpan).toBeDefined();
  });

  it("arg2 (location) is NOT a span", () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);
    const remoteSpan = spans.find((s) => s.text.trim() === "Remote");
    expect(remoteSpan).toBeUndefined();
  });

  it("arg4 (date range) is NOT a span", () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);
    const dateSpan = spans.find((s) =>
      s.text.includes("Apr 2025 -- Jun 2025")
    );
    expect(dateSpan).toBeUndefined();
  });

  it("inline \\textbf{} inside arg1 is preserved verbatim", () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);
    // "CodeLab @ UC Davis \textbar{} Reddit Developer Platform" is arg1.
    const codelab = spans.find(
      (s) =>
        s.text.includes("CodeLab") &&
        s.text.includes("Reddit Developer Platform")
    );
    expect(codelab).toBeDefined();
    // Verify the inline \textbar{} is intact in the span text.
    expect(codelab!.text).toContain("\\textbar{}");
  });
});

// ---------------------------------------------------------------------------
// 10. Skills \\item{\small ...} pattern
// ---------------------------------------------------------------------------

describe("Skills \\item{\\small ...} pattern", () => {
  it("extracts content from \\item{\\small ...} spans", () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);
    // The skills section has entries like:
    //   \item{\small \textbf{Languages:} Python, TypeScript, ...}
    // The span should contain the text content (possibly including \textbf{}).
    const langSpan = spans.find((s) => s.text.includes("Languages"));
    expect(langSpan).toBeDefined();
  });

  it("skills spans contain \\textbf{} category labels", () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);
    const langSpan = spans.find(
      (s) => s.text.includes("Languages") && s.text.includes("Python")
    );
    expect(langSpan).toBeDefined();
    // The \textbf{Languages:} part must be intact.
    expect(langSpan!.text).toContain("\\textbf{Languages:}");
  });

  it("skills round-trip identity", () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);
    const rebuilt = reassemble(source, spans, identityMap(source, spans));
    expect(rebuilt).toBe(source);
  });
});

// ---------------------------------------------------------------------------
// 11. moderncv fixture — \cventry and \cvitem patterns
// ---------------------------------------------------------------------------

describe("moderncv fixture (\\cventry, \\cvitem, plain itemize)", () => {
  it("round-trip identity on moderncv-resume.tex", () => {
    const source = loadFixture("moderncv-resume.tex");
    const { spans } = extractSpans(source);
    const rebuilt = reassemble(source, spans, identityMap(source, spans));
    expect(rebuilt).toBe(source);
  });

  it("extracts spans from plain \\item inside cventry environments", () => {
    const source = loadFixture("moderncv-resume.tex");
    const { spans } = extractSpans(source);
    // The moderncv fixture has plain \item bullets inside cventry.
    // At least one bullet from the Experience section should be extracted.
    // We check by looking for text that appears in the fixture bullets.
    const hasBullet = spans.some(
      (s) =>
        s.text.includes("microservices") ||
        s.text.includes("LRU cache") ||
        s.text.includes("OpenTelemetry")
    );
    expect(hasBullet).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 12. itemize-resume.tex fixture
// ---------------------------------------------------------------------------

describe("itemize-resume fixture", () => {
  it("round-trip identity on itemize-resume.tex", () => {
    const source = loadFixture("itemize-resume.tex");
    const { spans } = extractSpans(source);
    const rebuilt = reassemble(source, spans, identityMap(source, spans));
    expect(rebuilt).toBe(source);
  });

  it("extracts plain \\item prose from itemize environments", () => {
    const source = loadFixture("itemize-resume.tex");
    const { spans } = extractSpans(source);
    // At least one bullet from the itemize-resume should be extracted.
    const hasBullet = spans.some(
      (s) =>
        s.text.includes("distributed task queue") ||
        s.text.includes("authentication service") ||
        s.text.includes("React")
    );
    expect(hasBullet).toBe(true);
  });

  it("\\% escape in itemize bullet survives round-trip", () => {
    const source = loadFixture("itemize-resume.tex");
    const { spans } = extractSpans(source);
    const rebuilt = reassemble(source, spans, identityMap(source, spans));
    expect(rebuilt).toBe(source);
    // Verify the \% appears in some span.
    const spanWith80 = spans.find((s) => s.text.includes("80\\%"));
    expect(spanWith80).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// 13. Minimal synthetic tests for edge cases
// ---------------------------------------------------------------------------

describe("Synthetic edge cases", () => {
  it("empty string → usedFallback:true, no spans", () => {
    const result = extractSpans("");
    expect(result.usedFallback).toBe(true);
    expect(result.spans).toHaveLength(0);
  });

  it("\\resumeSubItem with empty argument → not extracted as span", () => {
    const source = String.raw`\resumeSubItem{}`;
    const { spans } = extractSpans(source);
    expect(spans).toHaveLength(0);
  });

  it("\\resumeSubItem with nested braces extracts correct content", () => {
    const source = String.raw`\resumeSubItem{Used \textbf{Go} and \textit{Rust} together.}`;
    const { spans } = extractSpans(source);
    expect(spans).toHaveLength(1);
    expect(spans[0].text).toBe(
      String.raw`Used \textbf{Go} and \textit{Rust} together.`
    );
    // Offset contract.
    expect(source.slice(spans[0].start, spans[0].end)).toBe(spans[0].text);
  });

  it("\\resumeSubItem round-trip with inline \\textbf", () => {
    const source = String.raw`\resumeSubItem{Built a \textbf{distributed} cache with 50\% lower latency.}`;
    const { spans } = extractSpans(source);
    const rebuilt = reassemble(source, spans, identityMap(source, spans));
    expect(rebuilt).toBe(source);
  });

  it("reassemble with no spans returns original unchanged", () => {
    const source = String.raw`\documentclass{article}\begin{document}Hello\end{document}`;
    expect(reassemble(source, [], {})).toBe(source);
  });

  it("two non-overlapping rewrites both apply correctly", () => {
    // Synthetic: two \resumeSubItem commands side by side.
    const source = String.raw`\resumeSubItem{First bullet text.} \resumeSubItem{Second bullet text.}`;
    const { spans } = extractSpans(source);
    expect(spans).toHaveLength(2);

    const map: Record<string, string> = {
      [spans[0].id]: "Rewritten first.",
      [spans[1].id]: "Rewritten second.",
    };
    const rebuilt = reassemble(source, spans, map);
    expect(rebuilt).toContain("Rewritten first.");
    expect(rebuilt).toContain("Rewritten second.");
    // The \resumeSubItem{ wrappers must still be there.
    expect(rebuilt).toContain("\\resumeSubItem{");
    // Count: should be exactly two occurrences.
    const matches = rebuilt.match(/\\resumeSubItem\{/g);
    expect(matches).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// 14. Non-ASCII round-trip — Fix 2 (guards against byte-based slicing regression)
// ---------------------------------------------------------------------------

describe("Non-ASCII round-trip (unicode-resume.tex)", () => {
  /**
   * Why this test matters for M4:
   *
   * The ExtractedSpan.start/end offsets are JS string (UTF-16 code-unit) indices,
   * NOT UTF-8 byte offsets. For ASCII-only text the numbers happen to coincide,
   * so a regression to Buffer/byte-based slicing would be invisible on the other
   * fixtures. This fixture contains multi-byte UTF-8 characters (é, ê, ü, Â, …)
   * whose UTF-8 byte indices diverge from their JS string indices. If anyone
   * accidentally switches to Buffer.from(source,'utf8').slice(start,end) the
   * round-trip will fail here with a garbled or shifted result.
   */
  it("reassemble(extract(original spans)) === original for unicode-resume.tex", () => {
    const source = loadFixture("unicode-resume.tex");
    const { spans, usedFallback } = extractSpans(source);

    // The fixture has \resumeSubItem and \resumeSubheading commands — we expect
    // spans to be found (not the tier-2 fallback path).
    expect(usedFallback).toBe(false);
    expect(spans.length).toBeGreaterThan(0);

    // Offset contract: every span's text equals source.slice(start, end).
    // Under JS-string slicing this is trivially true by construction; it would
    // FAIL if the extractor ever used Buffer byte offsets instead.
    for (const span of spans) {
      expect(source.slice(span.start, span.end)).toBe(span.text);
    }

    // Full round-trip: identity-map every span back to its original text and
    // verify the entire document is reproduced byte-for-byte.
    const map = identityMap(source, spans);
    const rebuilt = reassemble(source, spans, map);
    expect(rebuilt).toBe(source);
  });

  it("accented chars appear inside extracted spans (not skipped by the extractor)", () => {
    const source = loadFixture("unicode-resume.tex");
    const { spans } = extractSpans(source);

    // The fixture has bullets with "Montréal", "déploiement", "système", etc.
    // At least one span should contain an accented character.
    const hasAccented = spans.some(
      (s) =>
        s.text.includes("é") ||
        s.text.includes("ê") ||
        s.text.includes("è") ||
        s.text.includes("ü") ||
        s.text.includes("ô")
    );
    expect(hasAccented).toBe(true);
  });

  it("em-dash (—) inside a span survives round-trip intact", () => {
    const source = loadFixture("unicode-resume.tex");
    const { spans } = extractSpans(source);

    // A bullet contains " — reduced déploiement time …"
    const spanWithEmDash = spans.find((s) => s.text.includes("—"));
    expect(spanWithEmDash).toBeDefined();

    // The span's text must equal the exact source slice at those JS offsets.
    expect(
      source.slice(spanWithEmDash!.start, spanWithEmDash!.end)
    ).toBe(spanWithEmDash!.text);
  });

  it("\\textbf{} containing an accented char is extracted intact", () => {
    const source = loadFixture("unicode-resume.tex");
    const { spans } = extractSpans(source);

    // A bullet contains \textbf{Héloïse Dupont} and another \textbf{Ångström}.
    const spanWithAccentedBf = spans.find(
      (s) =>
        (s.text.includes("\\textbf{") && s.text.includes("loïse")) ||
        (s.text.includes("\\textbf{") && s.text.includes("ngström"))
    );
    expect(spanWithAccentedBf).toBeDefined();
    // The \textbf{ wrapper and accented content must be intact inside the span.
    expect(spanWithAccentedBf!.text).toMatch(/\\textbf\{[^}]+\}/);
  });
});

// ---------------------------------------------------------------------------
// 15. Escaped-brace round-trip — Fix 3
//     Exercises the backslash-escaped-brace path in findMatchingBrace that
//     previously had no coverage. Guards that \{ and \} do not confuse the
//     brace-depth counter and silently truncate the span.
// ---------------------------------------------------------------------------

describe("Escaped-brace round-trip (\\{ and \\} inside span text)", () => {
  it("\\resumeSubItem with \\{ and \\} in content: span text is intact", () => {
    // The brace-depth scanner must skip \{ and \} (they are not real braces).
    // If it counts them as depth changes it will close at the wrong } and the
    // span text will be truncated — this test catches that regression.
    const source = String.raw`\resumeSubItem{Solved set membership \{a, b, c\} in O(1) time.}`;
    const { spans } = extractSpans(source);

    expect(spans).toHaveLength(1);
    // The full content between the outer braces must be captured.
    expect(spans[0].text).toBe(
      String.raw`Solved set membership \{a, b, c\} in O(1) time.`
    );
    // Offset contract.
    expect(source.slice(spans[0].start, spans[0].end)).toBe(spans[0].text);
    // Escaped braces must be present and intact.
    expect(spans[0].text).toContain(String.raw`\{`);
    expect(spans[0].text).toContain(String.raw`\}`);
  });

  it("escaped-brace span round-trips exactly", () => {
    const source = String.raw`\resumeSubItem{Solved set membership \{a, b, c\} in O(1) time.}`;
    const { spans } = extractSpans(source);
    const rebuilt = reassemble(source, spans, identityMap(source, spans));
    expect(rebuilt).toBe(source);
  });

  it("multiple escaped braces in one span do not confuse the depth counter", () => {
    // Three pairs of escaped braces — the outer closing } must still be found.
    const source = String.raw`\resumeSubItem{Sets: \{1\}, \{2\}, \{3\} — all handled correctly.}`;
    const { spans } = extractSpans(source);
    expect(spans).toHaveLength(1);
    expect(spans[0].text).toBe(
      String.raw`Sets: \{1\}, \{2\}, \{3\} — all handled correctly.`
    );
    expect(source.slice(spans[0].start, spans[0].end)).toBe(spans[0].text);
  });

  it("escaped braces adjacent to nested real braces are handled correctly", () => {
    // Mix of real nesting (\textbf{X}) and escaped braces (\{Y\}).
    const source = String.raw`\resumeSubItem{Used \textbf{set} theory: \{a, b\} \cup \{c\}.}`;
    const { spans } = extractSpans(source);
    expect(spans).toHaveLength(1);
    expect(spans[0].text).toBe(
      String.raw`Used \textbf{set} theory: \{a, b\} \cup \{c\}.`
    );
    // Round-trip.
    const rebuilt = reassemble(source, spans, identityMap(source, spans));
    expect(rebuilt).toBe(source);
  });
});
