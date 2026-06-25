/**
 * lib/tailor/provider.ts — TailorProvider seam and MockTailorProvider (M4/M6).
 *
 * ## Provider seam
 *
 * The TailorProvider interface (defined in lib/types.ts) is the seam between
 * the orchestration layer and the concrete LLM backend. This module:
 *   1. Re-exports TailorProvider for consumers that only need the type.
 *   2. Provides MockTailorProvider — a deterministic, offline provider that
 *      exercises the REAL encode→prompt→parse pipeline so that "mock passes"
 *      proves the pipeline, not just a stub.
 *
 * ## MockTailorProvider behaviour
 *
 * The mock simulates a model that:
 *   - Receives encoded spans (backslashes replaced by BKSL tokens).
 *   - Produces correctly-formed <spans>...</spans> + <keywords>...</keywords>
 *     output, with each span's text transformed deterministically:
 *       "[TAILORED] <original decoded text>"
 *     The mock decodes the encoded text before prefixing, then re-encodes it
 *     in the output — so the pipeline decode() call in the provider restores it
 *     correctly. This exercises the full encode→mock-model→decode path.
 *   - Produces 5 deterministic keywords derived from the job description.
 *
 * For the tier-2 fallback path (resumeBody), the mock wraps the encoded body in
 * <latex>...</latex> with a sentinel prefix comment and the same keyword block.
 *
 * The mock DOES call encode/prompt/parse — it is not a stub that bypasses them.
 * The gate test runs the full pipeline: split → encode → prompt → mock → parse
 * → reassemble and asserts structure-identity outside rewritten spans.
 *
 * ## M6 repair simulation
 *
 * MockTailorProvider accepts optional constructor options to simulate different
 * repair loop scenarios:
 *
 *   `repairSucceedsOnAttempt` (default: 1)
 *     - 0 → never repairs (always fails — tests exhaustion path).
 *     - N → fails on attempts 1..N-1 and succeeds on attempt N.
 *       e.g. 1 means "succeed on the first repair attempt".
 *
 * The mock tracks how many times `repairLatex` has been called via
 * `repairCallCount` (readable in tests for assertion purposes).
 *
 * `repairSentinelCorrupt` (default: false)
 *   - When true, the initial `tailorResume` call produces output with an
 *     orphaned sentinel (simulates the M6 Part B corruption case). The route's
 *     SentinelIntegrityError retry loop is tested with this flag.
 */

import type {
  TailorInput,
  TailorOutput,
  TailorProvider,
  ResumeSpan,
  RepairInput,
  RepairOutput,
  ShortenInput,
  ShortenOutput,
} from "@/lib/types";
import { encode, decode, assertNoOrphanSentinels, SENTINEL } from "@/lib/latex/encode";
import {
  buildSpanPrompt,
  buildLatexPrompt,
  buildRepairPrompt,
  buildShorteningPrompt,
  type EncodedSpan,
  type LengthOptions,
} from "@/lib/tailor/prompt";
import { parseSpans, parseLatex } from "@/lib/latex/parse";

// Re-export the interface for consumers that want a single import point.
export type { TailorProvider };

// ---------------------------------------------------------------------------
// MockTailorProvider options (M6)
// ---------------------------------------------------------------------------

/**
 * MockTailorProviderOptions — constructor options for repair-loop simulation.
 *
 * `repairSucceedsOnAttempt`:
 *   - 0 (or undefined): `repairLatex` always fails (returns a fixed-but-still-
 *     failing output, simulating exhaustion). The mock still follows the real
 *     encode→prompt→parse pipeline for the non-failing parts.
 *   - N ≥ 1: `repairLatex` fails on calls 1..N-1 and succeeds on call N.
 *     "Fails" here means returning output tagged "[REPAIR-FAIL]" instead of
 *     "[REPAIR-OK]" — the test controls whether these are compiled successfully
 *     via the injected compile function, so the mock only controls its own output.
 *     Default: 1 (succeed on first repair attempt).
 *
 * `repairSentinelCorrupt`:
 *   - When true, the first `tailorResume` call produces span/body output that
 *     contains an orphaned sentinel (⟦ not followed by B or E). This causes
 *     `assertNoOrphanSentinels` to throw SentinelIntegrityError in the provider,
 *     which the route catches and bounded-retries (the sentinel retry loop).
 *     After the first call, subsequent calls produce clean output.
 *     Default: false.
 *
 * `captureRepairLog`:
 *   - When provided, the mock appends the compileLog it received to this array
 *     on each `repairLatex` call. Allows tests to assert the log was forwarded.
 *     Default: undefined (no capture).
 */
export interface MockTailorProviderOptions {
  repairSucceedsOnAttempt?: number;
  repairSentinelCorrupt?: boolean;
  captureRepairLog?: string[];
}

// ---------------------------------------------------------------------------
// MockTailorProvider
// ---------------------------------------------------------------------------

/**
 * MockTailorProvider — deterministic, offline provider for testing.
 *
 * Exercises the full encode→prompt→parse pipeline. Does not make any network
 * calls or read from process.env.
 *
 * Usage:
 *   const provider = new MockTailorProvider();
 *   const output = await provider.tailorResume({ resumeSpans, jobDescription });
 *
 *   // Repair simulation (M6):
 *   const p = new MockTailorProvider({ repairSucceedsOnAttempt: 2 });
 *   // p.repairLatex will fail on attempt 1, succeed on attempt 2.
 */
export class MockTailorProvider implements TailorProvider {
  /** Number of times repairLatex has been called (readable in tests). */
  public repairCallCount = 0;
  /** Number of times shortenOverfull has been called (readable in tests). */
  public shortenCallCount = 0;

  private readonly _repairSucceedsOnAttempt: number;
  private readonly _repairSentinelCorrupt: boolean;
  private readonly _captureRepairLog: string[] | undefined;
  /** Tracks how many times tailorResume has been called (for sentinel corruption). */
  private _tailorCallCount = 0;

  constructor(options: MockTailorProviderOptions = {}) {
    // Default: succeed on the first repair attempt.
    this._repairSucceedsOnAttempt = options.repairSucceedsOnAttempt ?? 1;
    this._repairSentinelCorrupt = options.repairSentinelCorrupt ?? false;
    this._captureRepairLog = options.captureRepairLog;
  }

  async tailorResume(input: TailorInput): Promise<TailorOutput> {
    this._tailorCallCount++;

    // Extract optional M4 length-control options.
    const lengthOptions: LengthOptions = {
      sourceIsOnePage: input.sourceIsOnePage,
      targetLength: input.targetLength,
    };

    if (input.resumeSpans !== undefined) {
      return this._handleSpanPath(
        input.resumeSpans,
        input.jobDescription,
        this._shouldEmitCorruptSentinel(),
        lengthOptions,
      );
    }
    // Tier-2 fallback: resumeBody is defined (discriminated union guarantees this).
    // The `as string` cast is safe: if resumeSpans is absent, resumeBody is required.
    return this._handleBodyPath(
      input.resumeBody as string,
      input.jobDescription,
      this._shouldEmitCorruptSentinel(),
      lengthOptions,
    );
  }

  /**
   * repairLatex — M6 repair implementation.
   *
   * Exercises buildRepairPrompt() (the real prompt builder). The mock synthesises
   * a response tagged "[REPAIR-OK]" on the succeeding attempt and "[REPAIR-FAIL]"
   * on failing attempts. The distinction matters only for test assertions — the
   * route's compile function determines whether the attempt actually succeeded.
   */
  async repairLatex(input: RepairInput): Promise<RepairOutput> {
    this.repairCallCount++;

    // Capture the log for test assertions if requested.
    if (this._captureRepairLog !== undefined) {
      this._captureRepairLog.push(input.compileLog);
    }

    // Determine whether this attempt "succeeds" (from the mock's perspective).
    const willSucceed =
      this._repairSucceedsOnAttempt > 0 &&
      this.repairCallCount >= this._repairSucceedsOnAttempt;

    const tag = willSucceed ? "[REPAIR-OK]" : "[REPAIR-FAIL]";

    if (input.path === "span") {
      const spans = input.originalSpans ?? [];

      // Encode spans for the prompt — exercises the real encode pipeline.
      const encodedSpans: EncodedSpan[] = spans.map((s) => ({
        id: s.id,
        encodedText: encode(s.text),
      }));

      // Build the repair prompt (exercises buildRepairPrompt — real call).
      buildRepairPrompt({
        compileLog: input.compileLog,
        previousLatex: encode(input.failedLatex),
        path: "span",
        encodedSpans,
        spanIds: encodedSpans.map((s) => s.id),
      });

      // Synthesise output with the tag prefix.
      const spanEntries = encodedSpans
        .map(({ id, encodedText }) => {
          const decoded = decode(encodedText);
          const rewritten = `${tag} ${decoded}`;
          return `<span id="${id}">${encode(rewritten)}</span>`;
        })
        .join("\n");

      const keywords = this._extractKeywords(input.jobDescription ?? "repair test");
      const mockOutput = `<spans>\n${spanEntries}\n</spans>\n<keywords>${keywords}</keywords>`;

      const expectedIds = encodedSpans.map((s) => s.id);
      const parsed = parseSpans(mockOutput, expectedIds);

      const rewritten: Record<string, string> = {};
      for (const [id, encodedText] of Object.entries(parsed.rewritten)) {
        rewritten[id] = decode(encodedText);
      }
      return { rewritten, keywords: parsed.keywords };
    }

    // Body path repair.
    const encodedBody = encode(input.failedLatex);

    // Build the repair prompt (exercises buildRepairPrompt — real call).
    buildRepairPrompt({
      compileLog: input.compileLog,
      previousLatex: encodedBody,
      path: "body",
      jobDescription: input.jobDescription,
    });

    const rewrittenEncoded = encode(`% ${tag}\n${input.failedLatex}`);
    const keywords = this._extractKeywords(input.jobDescription ?? "repair test");
    const mockOutput = `<latex>\n${rewrittenEncoded}\n</latex>\n<keywords>${keywords}</keywords>`;

    const parsed = parseLatex(mockOutput);
    const decodedBody = decode(parsed.body.trim());

    return {
      rewritten: { body: decodedBody },
      keywords: parsed.keywords,
    };
  }

  /**
   * shortenOverfull — Mock implementation of the overfull shortening pass.
   *
   * Produces the same span/body output as tailorResume but prefixes text with
   * "[SHORTENED]" to distinguish it in tests. Exercises buildShorteningPrompt()
   * and the full encode→parse→decode pipeline.
   */
  async shortenOverfull(input: ShortenInput): Promise<ShortenOutput> {
    this.shortenCallCount++;

    if (input.path === "span") {
      const spans = input.originalSpans ?? [];

      const encodedSpans: EncodedSpan[] = spans.map((s) => ({
        id: s.id,
        encodedText: encode(s.text),
      }));

      // Build the shortening prompt (exercises buildShorteningPrompt — real call).
      buildShorteningPrompt({
        overfullCount: input.overfullCount,
        overfullMaxPt: input.overfullMaxPt,
        path: "span",
        encodedSpans,
        spanIds: encodedSpans.map((s) => s.id),
      });

      // Synthesise output with "[SHORTENED]" tag prefix.
      const spanEntries = encodedSpans
        .map(({ id, encodedText }) => {
          const decoded = decode(encodedText);
          const rewritten = `[SHORTENED] ${decoded}`;
          return `<span id="${id}">${encode(rewritten)}</span>`;
        })
        .join("\n");

      const keywords = this._extractKeywords(input.jobDescription ?? "shorten test");
      const mockOutput = `<spans>\n${spanEntries}\n</spans>\n<keywords>${keywords}</keywords>`;

      const expectedIds = encodedSpans.map((s) => s.id);
      const parsed = parseSpans(mockOutput, expectedIds);

      // Guard before decode.
      for (const [, encodedText] of Object.entries(parsed.rewritten)) {
        assertNoOrphanSentinels(encodedText);
      }

      const rewritten: Record<string, string> = {};
      for (const [id, encodedText] of Object.entries(parsed.rewritten)) {
        rewritten[id] = decode(encodedText);
      }
      return { rewritten, keywords: parsed.keywords };
    }

    // Body path.
    buildShorteningPrompt({
      overfullCount: input.overfullCount,
      overfullMaxPt: input.overfullMaxPt,
      path: "body",
      jobDescription: input.jobDescription,
    });

    // The body path shortening prompt does not embed the failed LaTeX, so
    // we have no body to transform in the mock. Return a minimal valid output.
    const keywords = this._extractKeywords(input.jobDescription ?? "shorten test");
    const mockOutput = `<latex>\n% [SHORTENED]\n</latex>\n<keywords>${keywords}</keywords>`;
    const parsed = parseLatex(mockOutput);
    assertNoOrphanSentinels(parsed.body);
    const decodedBody = decode(parsed.body.trim());
    return {
      rewritten: { body: decodedBody },
      keywords: parsed.keywords,
    };
  }

  /** Returns true if the current tailorResume call should emit a corrupt sentinel. */
  private _shouldEmitCorruptSentinel(): boolean {
    // Only corrupt on the FIRST call; subsequent calls are clean (simulate transient error).
    return this._repairSentinelCorrupt && this._tailorCallCount === 1;
  }

  private _handleSpanPath(
    resumeSpans: ResumeSpan[],
    jobDescription: string,
    corruptSentinel = false,
    lengthOptions?: LengthOptions,
  ): TailorOutput {
    // Step 1: Encode each span's text.
    const encodedSpans: EncodedSpan[] = resumeSpans.map((span) => ({
      id: span.id,
      encodedText: encode(span.text),
    }));

    // Step 2: Build the prompt (exercises the real prompt builder).
    // We don't actually send it anywhere — the mock synthesises the response.
    // Building it ensures prompt.ts is exercised and any errors surface here.
    // M4: length options are threaded through so the prompt-builder is exercised
    // with length instructions when they are present.
    buildSpanPrompt(encodedSpans, jobDescription, lengthOptions);

    // Step 3: Synthesise a model response.
    // The mock "rewrites" each span by prepending "[TAILORED] " to its decoded
    // text, then re-encodes it for the output so that the parse→decode step
    // produces the correct final text.
    const spanEntries = encodedSpans
      .map(({ id, encodedText }) => {
        // Decode to get the readable text, prefix it, then re-encode for output.
        const decodedText = decode(encodedText);
        const rewrittenText = `[TAILORED] ${decodedText}`;
        const reEncodedText = encode(rewrittenText);
        // If simulating sentinel corruption, inject an orphaned sentinel into
        // the first span's output (simulates a model that dropped the 2nd char).
        const finalEncoded =
          corruptSentinel && encodedSpans[0]?.id === id
            ? reEncodedText + SENTINEL + "X" // ⟦X is not ⟦B or ⟦E — orphaned
            : reEncodedText;
        return `<span id="${id}">${finalEncoded}</span>`;
      })
      .join("\n");

    const keywords = this._extractKeywords(jobDescription);
    const mockOutput = `<spans>\n${spanEntries}\n</spans>\n<keywords>${keywords}</keywords>`;

    // Step 4: Parse with the real parser (exercises parse.ts).
    const expectedIds = encodedSpans.map((s) => s.id);
    const parsed = parseSpans(mockOutput, expectedIds);

    // Step 5: Run the orphaned-sentinel integrity guard on the raw span values
    // BEFORE decoding (INVARIANT §5.1 — guard runs on still-encoded output).
    for (const [, encodedText] of Object.entries(parsed.rewritten)) {
      assertNoOrphanSentinels(encodedText);
    }

    // Step 6: Decode each rewritten span.
    const rewritten: Record<string, string> = {};
    for (const [id, encodedText] of Object.entries(parsed.rewritten)) {
      rewritten[id] = decode(encodedText);
    }

    return { rewritten, keywords: parsed.keywords };
  }

  private _handleBodyPath(
    resumeBody: string, // guaranteed non-undefined by discriminated union
    jobDescription: string,
    corruptSentinel = false,
    lengthOptions?: LengthOptions,
  ): TailorOutput {
    // Step 1: Encode the body.
    const encodedBody = encode(resumeBody);

    // Step 2: Build the prompt (exercises the real prompt builder).
    // M4: length options are threaded through so the prompt-builder is exercised.
    buildLatexPrompt(encodedBody, jobDescription, lengthOptions);

    // Step 3: Synthesise a model response — prefix a comment to the body.
    const rewrittenEncoded = encode(`% [TAILORED]\n${resumeBody}`);
    // If simulating sentinel corruption, inject an orphaned sentinel.
    const finalEncoded = corruptSentinel
      ? rewrittenEncoded + SENTINEL + "X"
      : rewrittenEncoded;

    const keywords = this._extractKeywords(jobDescription);
    const mockOutput = `<latex>\n${finalEncoded}\n</latex>\n<keywords>${keywords}</keywords>`;

    // Step 4: Parse with the real parser.
    const parsed = parseLatex(mockOutput);

    // Step 5: Run the orphaned-sentinel integrity guard BEFORE decoding.
    assertNoOrphanSentinels(parsed.body);

    // Step 6: Decode the body.
    const decodedBody = decode(parsed.body.trim());

    return {
      rewritten: { body: decodedBody },
      keywords: parsed.keywords,
    };
  }

  /**
   * _extractKeywords — derive up to 5 deterministic keywords from the JD.
   * Splits on word boundaries, picks words ≥5 chars, deduplicates, takes first 5.
   * This is mock-only logic — the real provider extracts keywords via the model.
   */
  private _extractKeywords(jobDescription: string): string {
    const words = jobDescription
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 5);

    // Deduplicate while preserving order.
    const seen = new Set<string>();
    const unique: string[] = [];
    for (const w of words) {
      if (!seen.has(w)) {
        seen.add(w);
        unique.push(w);
      }
      if (unique.length >= 5) break;
    }

    return unique.join(", ");
  }
}
