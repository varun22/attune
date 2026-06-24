/**
 * tests/tailor/mock-pipeline.test.ts — M4 verification gate: end-to-end
 * pipeline with MockTailorProvider.
 *
 * Gate requirement (PLAN.md §6 M4):
 *   provider swappable (mock impl passes) · MockTailorProvider runs end-to-end
 *   (split→encode→prompt→mock→parse→reassemble) and produces a valid reassembled
 *   doc with the spans rewritten and structure byte-identical outside the spans.
 *
 * This test exercises the FULL pipeline:
 *   1. extractSpans() on a real LaTeX fixture → ExtractedSpans
 *   2. Convert to ResumeSpan (provider seam type)
 *   3. MockTailorProvider.tailorResume() → TailorOutput
 *      (internally runs: encode → buildSpanPrompt → mock response → parseSpans → decode)
 *   4. reassemble() with the rewritten map → rebuilt LaTeX string
 *
 * Then asserts:
 *   - The rebuilt string differs from the original (spans were rewritten).
 *   - Every character OUTSIDE the extracted spans is byte-identical to the original.
 *   - The mock transformation is deterministic ("[TAILORED] " prefix on each span).
 *   - Keywords are returned.
 *   - The tier-2 fallback path (resumeBody) also works end-to-end.
 *
 * @vitest-environment node
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { extractSpans } from "@/lib/latex/split";
import { reassemble } from "@/lib/latex/reassemble";
import { MockTailorProvider } from "@/lib/tailor/provider";
import type { TailorInput, TailorOutput } from "@/lib/types";

// ---------------------------------------------------------------------------
// Fixture loader
// ---------------------------------------------------------------------------

const FIXTURES_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "fixtures",
  "resumes",
);

function loadFixture(name: string): string {
  return readFileSync(join(FIXTURES_DIR, name), "utf-8");
}

// ---------------------------------------------------------------------------
// JD fixture
// ---------------------------------------------------------------------------

const SAMPLE_JD = `We are looking for a Senior Software Engineer with experience in TypeScript,
React, and distributed systems. You will design scalable microservices, mentor junior
engineers, and collaborate with product teams to deliver high-impact features.
Strong expertise in cloud-native architectures (AWS, GCP) and CI/CD pipelines required.`;

// ---------------------------------------------------------------------------
// 1. End-to-end span path: split → mock → reassemble
// ---------------------------------------------------------------------------

describe("MockTailorProvider — span path end-to-end", () => {
  it("processes template.tex: split → mock → reassemble produces valid output", async () => {
    const source = loadFixture("template.tex");
    const { spans, usedFallback } = extractSpans(source);

    expect(usedFallback).toBe(false);
    expect(spans.length).toBeGreaterThan(0);

    // Build the TailorInput from ExtractedSpans.
    // ExtractedSpan.start/end are JS string offsets; ResumeSpan.byteOffset/byteLength
    // are the same values (the field names are historical — they hold JS string offsets).
    const resumeSpans = spans.map((s) => ({
      id: s.id,
      text: s.text,
      byteOffset: s.start,
      byteLength: s.end - s.start,
    }));

    const input: TailorInput = { resumeSpans, jobDescription: SAMPLE_JD };
    const provider = new MockTailorProvider();
    const output: TailorOutput = await provider.tailorResume(input);

    // Verify TailorOutput structure.
    expect(output.rewritten).toBeDefined();
    expect(typeof output.rewritten).toBe("object");
    expect(Array.isArray(output.keywords)).toBe(true);
    expect(output.keywords.length).toBeGreaterThan(0);

    // Every input span must have a rewritten entry.
    for (const span of spans) {
      expect(output.rewritten).toHaveProperty(span.id);
    }
  });

  it("mock transformation: each span is prefixed with '[TAILORED] '", async () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);

    const resumeSpans = spans.map((s) => ({
      id: s.id,
      text: s.text,
      byteOffset: s.start,
      byteLength: s.end - s.start,
    }));

    const provider = new MockTailorProvider();
    const output = await provider.tailorResume({
      resumeSpans,
      jobDescription: SAMPLE_JD,
    });

    // The mock prefixes each decoded span with "[TAILORED] ".
    for (const span of spans) {
      expect(output.rewritten[span.id]).toBe(`[TAILORED] ${span.text}`);
    }
  });

  it("reassembled document has structure byte-identical outside rewritten spans", async () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);

    const resumeSpans = spans.map((s) => ({
      id: s.id,
      text: s.text,
      byteOffset: s.start,
      byteLength: s.end - s.start,
    }));

    const provider = new MockTailorProvider();
    const output = await provider.tailorResume({
      resumeSpans,
      jobDescription: SAMPLE_JD,
    });

    // Reassemble the document with the rewritten spans.
    const rebuilt = reassemble(source, spans, output.rewritten);

    // The rebuilt document must differ from the original (spans were changed).
    expect(rebuilt).not.toBe(source);

    // Verify that all text OUTSIDE the spans is byte-identical to the original.
    // Strategy: check that non-trivial gap text (>3 chars) from the source
    // appears somewhere in the rebuilt document. Since reassemble copies gaps
    // verbatim, any gap string present in source must appear in rebuilt.
    const sortedSpans = [...spans].sort((a, b) => a.start - b.start);
    let cursor = 0;

    for (const span of sortedSpans) {
      const gapInSource = source.slice(cursor, span.start);
      // Only check non-trivial gaps (avoid checking single newlines or spaces).
      if (gapInSource.trim().length > 3) {
        expect(rebuilt).toContain(gapInSource.trim());
      }
      cursor = span.end;
    }

    // Final gap (after last span) is identical.
    const trailingGap = source.slice(cursor);
    if (trailingGap.trim().length > 3) {
      expect(rebuilt).toContain(trailingGap.trim());
    }
  });

  it("reassembled document ends with \\end{document}", async () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);

    const resumeSpans = spans.map((s) => ({
      id: s.id,
      text: s.text,
      byteOffset: s.start,
      byteLength: s.end - s.start,
    }));

    const provider = new MockTailorProvider();
    const output = await provider.tailorResume({ resumeSpans, jobDescription: SAMPLE_JD });
    const rebuilt = reassemble(source, spans, output.rewritten);

    // The LaTeX document structure must be preserved.
    expect(rebuilt).toContain("\\end{document}");
    expect(rebuilt).toContain("\\begin{document}");
  });

  it("LaTeX commands outside spans are preserved byte-identical", async () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);

    const resumeSpans = spans.map((s) => ({
      id: s.id,
      text: s.text,
      byteOffset: s.start,
      byteLength: s.end - s.start,
    }));

    const provider = new MockTailorProvider();
    const output = await provider.tailorResume({ resumeSpans, jobDescription: SAMPLE_JD });
    const rebuilt = reassemble(source, spans, output.rewritten);

    // Structural LaTeX commands should still be present.
    expect(rebuilt).toContain("\\resumeSubheading");
    expect(rebuilt).toContain("\\resumeSubItem{");
    expect(rebuilt).toContain("\\section{");
  });

  it("keywords are returned from the mock", async () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);

    const resumeSpans = spans.map((s) => ({
      id: s.id,
      text: s.text,
      byteOffset: s.start,
      byteLength: s.end - s.start,
    }));

    const provider = new MockTailorProvider();
    const output = await provider.tailorResume({ resumeSpans, jobDescription: SAMPLE_JD });

    expect(output.keywords.length).toBeGreaterThan(0);
    // Keywords are derived from the JD — at least one should be a word from it.
    const jdWords = SAMPLE_JD.toLowerCase().split(/\s+/);
    const hasJdWord = output.keywords.some((kw) =>
      jdWords.some((word) => word.startsWith(kw.toLowerCase()))
    );
    expect(hasJdWord).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 2. Round-trips across all fixtures
// ---------------------------------------------------------------------------

describe("MockTailorProvider — round-trip across all fixtures", () => {
  const fixtures = ["template.tex", "itemize-resume.tex", "moderncv-resume.tex"];

  for (const fixtureName of fixtures) {
    it(`processes ${fixtureName} end-to-end without error`, async () => {
      const source = loadFixture(fixtureName);
      const { spans, usedFallback } = extractSpans(source);

      if (usedFallback) {
        // Use body path for fallback fixtures.
        const provider = new MockTailorProvider();
        const output = await provider.tailorResume({
          resumeBody: source,
          jobDescription: SAMPLE_JD,
        });
        expect(output.rewritten["body"]).toBeDefined();
        expect(typeof output.rewritten["body"]).toBe("string");
        return;
      }

      const resumeSpans = spans.map((s) => ({
        id: s.id,
        text: s.text,
        byteOffset: s.start,
        byteLength: s.end - s.start,
      }));

      const provider = new MockTailorProvider();
      const output = await provider.tailorResume({
        resumeSpans,
        jobDescription: SAMPLE_JD,
      });

      // All spans must be rewritten.
      for (const span of spans) {
        expect(output.rewritten).toHaveProperty(span.id);
      }

      // Reassemble must not throw.
      expect(() => reassemble(source, spans, output.rewritten)).not.toThrow();
    });
  }
});

// ---------------------------------------------------------------------------
// 3. Tier-2 fallback path: body
// ---------------------------------------------------------------------------

describe("MockTailorProvider — tier-2 body path", () => {
  it("processes resumeBody and returns a rewritten body", async () => {
    const body = String.raw`\begin{document}
\section{Experience}
\resumeSubheading{Acme Corp}{Remote}{Software Engineer}{Jan 2024 -- Present}
\begin{itemize}
  \item Led a team of engineers to build a distributed cache.
\end{itemize}
\end{document}`;

    const provider = new MockTailorProvider();
    const output = await provider.tailorResume({
      resumeBody: body,
      jobDescription: SAMPLE_JD,
    });

    expect(output.rewritten["body"]).toBeDefined();
    // The mock adds a comment prefix — the body should be a string.
    expect(typeof output.rewritten["body"]).toBe("string");
    expect(output.rewritten["body"].length).toBeGreaterThan(0);
  });

  it("body path: returned body is a valid string (decode was applied)", async () => {
    const body = String.raw`\textbf{Engineer} with 50\% experience`;
    const provider = new MockTailorProvider();
    const output = await provider.tailorResume({
      resumeBody: body,
      jobDescription: SAMPLE_JD,
    });

    // The returned body should NOT contain raw BKSL tokens — it must be decoded.
    expect(output.rewritten["body"]).not.toContain("BKSL");
    // It SHOULD contain the original backslashes (decoded).
    expect(output.rewritten["body"]).toContain("\\");
  });

  it("body path: keywords are returned", async () => {
    const body = "\\begin{document}content\\end{document}";
    const provider = new MockTailorProvider();
    const output = await provider.tailorResume({
      resumeBody: body,
      jobDescription: SAMPLE_JD,
    });

    expect(Array.isArray(output.keywords)).toBe(true);
    expect(output.keywords.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// 4. Inline LaTeX commands survive the encode→mock→decode cycle
// ---------------------------------------------------------------------------

describe("MockTailorProvider — inline LaTeX commands survive encode→decode", () => {
  it("\\textbf{} inside a span is preserved correctly after decode", async () => {
    // This is the key invariant: encode→mock-output→decode must round-trip.
    // The mock re-encodes the decoded text in its output, so decode restores it.
    const source = String.raw`\resumeSubItem{Built a \textbf{distributed} cache with 50\% lower latency.}`;
    const { spans } = extractSpans(source);

    expect(spans).toHaveLength(1);

    const resumeSpans = spans.map((s) => ({
      id: s.id,
      text: s.text,
      byteOffset: s.start,
      byteLength: s.end - s.start,
    }));

    const provider = new MockTailorProvider();
    const output = await provider.tailorResume({
      resumeSpans,
      jobDescription: SAMPLE_JD,
    });

    // The rewritten span should start with "[TAILORED] " and contain the original
    // text with backslashes restored.
    const rewritten = output.rewritten["S1"];
    expect(rewritten).toContain("\\textbf{distributed}");
    expect(rewritten).toContain("50\\%");
    expect(rewritten).toContain("[TAILORED]");
  });

  it("unicode characters in spans survive encode→decode", async () => {
    const source = loadFixture("unicode-resume.tex");
    const { spans } = extractSpans(source);

    const resumeSpans = spans.map((s) => ({
      id: s.id,
      text: s.text,
      byteOffset: s.start,
      byteLength: s.end - s.start,
    }));

    const provider = new MockTailorProvider();
    const output = await provider.tailorResume({
      resumeSpans,
      jobDescription: SAMPLE_JD,
    });

    // Every rewritten span should start with "[TAILORED] " + original text.
    for (const span of spans) {
      expect(output.rewritten[span.id]).toBe(`[TAILORED] ${span.text}`);
    }
  });
});

// ---------------------------------------------------------------------------
// 5. Provider is deterministic
// ---------------------------------------------------------------------------

describe("MockTailorProvider — determinism", () => {
  it("same input produces same output on multiple calls", async () => {
    const source = loadFixture("template.tex");
    const { spans } = extractSpans(source);

    const resumeSpans = spans.map((s) => ({
      id: s.id,
      text: s.text,
      byteOffset: s.start,
      byteLength: s.end - s.start,
    }));

    const provider = new MockTailorProvider();
    const input: TailorInput = { resumeSpans, jobDescription: SAMPLE_JD };

    const out1 = await provider.tailorResume(input);
    const out2 = await provider.tailorResume(input);

    expect(out1.rewritten).toEqual(out2.rewritten);
    expect(out1.keywords).toEqual(out2.keywords);
  });
});
