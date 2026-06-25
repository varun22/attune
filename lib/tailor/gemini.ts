/**
 * lib/tailor/gemini.ts — Gemini TailorProvider implementation (M4).
 *
 * ## Responsibilities
 *
 * Implements TailorProvider using the @google/generative-ai SDK.
 * Wraps the full encode→prompt→model→parse→decode pipeline for both:
 *   - The primary span-substitution path (D1): encodes each span, builds the
 *     span prompt, calls the model, parses the <spans> output, decodes results.
 *   - The tier-2 full-body fallback path: encodes the body, builds the latex
 *     prompt, calls the model, parses the <latex> output, decodes the result.
 *
 * ## Security
 *
 * GEMINI_API_KEY is read from serverEnv (lib/env.ts) — server-only, never
 * reachable from a "use client" file or the client bundle. This module must
 * never be imported from any "use client" file.
 *
 * ## Model configuration
 *
 * Model: gemini-2.5-flash (current Gemini model — fast, cost-effective,
 *        good instruction-following; change GEMINI_MODEL_ID to swap).
 * Temperature: 0.2 — low for faithfulness and determinism. The structural
 *        encoding and XML schema give the model clear constraints; low
 *        temperature keeps it on the rails.
 *
 * ## Error handling
 *
 * Network or API errors propagate as-is (the caller — app/api/tailor/route.ts
 * — wraps in the repair loop bounded at ≤2 retries per PLAN §5 Invariant 4).
 * ParseError from parse.ts propagates identically — the caller decides retry.
 *
 * ## Tests
 *
 * DO NOT import this module in tests. The network is never called in tests;
 * use MockTailorProvider instead. This file is excluded from the test suite.
 */

import { GoogleGenerativeAI } from "@google/generative-ai";
import { serverEnv } from "@/lib/env";
import type {
  TailorInput,
  TailorOutput,
  TailorProvider,
  RepairInput,
  RepairOutput,
  ShortenInput,
  ShortenOutput,
} from "@/lib/types";
import { encode, decode, assertNoOrphanSentinels } from "@/lib/latex/encode";
import {
  buildSpanPrompt,
  buildLatexPrompt,
  buildRepairPrompt,
  buildShorteningPrompt,
  type EncodedSpan,
  type LengthOptions,
} from "@/lib/tailor/prompt";
import { parseSpans, parseLatex } from "@/lib/latex/parse";

/**
 * The Gemini model id used for tailoring.
 * Centralised here — change this line to swap models across both paths.
 *
 * Current: gemini-2.5-flash — best latency/cost/quality balance for
 * structured-output tasks. (gemini-2.0-flash was retired by the API — its
 * generateContent endpoint now returns 404 NOT_FOUND.)
 */
export const GEMINI_MODEL_ID = "gemini-2.5-flash";

/**
 * Generation temperature — kept low (0.2) for faithfulness.
 * The model has clear structural constraints (XML schema, sentinel tokens);
 * low temperature keeps it on the rails and reduces hallucination risk.
 */
export const GEMINI_TEMPERATURE = 0.2;

/**
 * GeminiTailorProvider — the production TailorProvider backed by Google Gemini.
 *
 * Instantiate once per request (stateless; GoogleGenerativeAI itself is
 * stateless — no connection pooling or session state).
 *
 * The API key is read lazily at construction time so that importing this module
 * does not throw in a test environment where GEMINI_API_KEY is absent — as long
 * as the class is never instantiated in tests.
 */
export class GeminiTailorProvider implements TailorProvider {
  private readonly client: GoogleGenerativeAI;

  constructor() {
    // serverEnv throws at module-load time if GEMINI_API_KEY is missing.
    // That's correct: if the key is absent the server should not start.
    this.client = new GoogleGenerativeAI(serverEnv.GEMINI_API_KEY);
  }

  async tailorResume(input: TailorInput): Promise<TailorOutput> {
    // Extract optional M4 length-control options (present on both union branches).
    const lengthOptions = {
      sourceIsOnePage: input.sourceIsOnePage,
      targetLength: input.targetLength,
    };

    if (input.resumeSpans !== undefined) {
      return this._handleSpanPath(input.resumeSpans, input.jobDescription, lengthOptions);
    }
    // The `as string` cast is safe: discriminated union guarantees resumeBody
    // is required when resumeSpans is absent.
    return this._handleBodyPath(input.resumeBody as string, input.jobDescription, lengthOptions);
  }

  // ---------------------------------------------------------------------------
  // Primary path: span substitution (D1)
  // ---------------------------------------------------------------------------

  private async _handleSpanPath(
    resumeSpans: NonNullable<TailorInput["resumeSpans"]>,
    jobDescription: string,
    lengthOptions?: LengthOptions,
  ): Promise<TailorOutput> {
    // Step 1: Encode each span's text (INVARIANT §5.1).
    const encodedSpans: EncodedSpan[] = resumeSpans.map((span) => ({
      id: span.id,
      encodedText: encode(span.text),
    }));

    // Step 2: Build the prompt (M4: thread length options into the prompt).
    const prompt = buildSpanPrompt(encodedSpans, jobDescription, lengthOptions);

    // Step 3: Call the model.
    const rawOutput = await this._callModel(prompt);

    // Step 4: Parse the model output (INVARIANT §5.2).
    const expectedIds = encodedSpans.map((s) => s.id);
    const parsed = parseSpans(rawOutput, expectedIds);

    // Step 5: Run the orphaned-sentinel integrity guard on each span's encoded
    // text BEFORE calling decode (INVARIANT §5.1 — guard on still-encoded output).
    for (const [, encodedText] of Object.entries(parsed.rewritten)) {
      assertNoOrphanSentinels(encodedText);
    }

    // Step 6: Decode each rewritten span (INVARIANT §5.1 — decode after call).
    const rewritten: Record<string, string> = {};
    for (const [id, encodedText] of Object.entries(parsed.rewritten)) {
      rewritten[id] = decode(encodedText);
    }

    return { rewritten, keywords: parsed.keywords };
  }

  // ---------------------------------------------------------------------------
  // Tier-2 fallback path: full-body rewrite
  // ---------------------------------------------------------------------------

  private async _handleBodyPath(
    resumeBody: string,
    jobDescription: string,
    lengthOptions?: LengthOptions,
  ): Promise<TailorOutput> {
    // Step 1: Encode the body (INVARIANT §5.1).
    const encodedBody = encode(resumeBody);

    // Step 2: Build the prompt (M4: thread length options into the prompt).
    const prompt = buildLatexPrompt(encodedBody, jobDescription, lengthOptions);

    // Step 3: Call the model.
    const rawOutput = await this._callModel(prompt);

    // Step 4: Parse the model output (INVARIANT §5.2).
    const parsed = parseLatex(rawOutput);

    // Step 5: Run the orphaned-sentinel integrity guard on the raw body BEFORE
    // decoding (INVARIANT §5.1 — guard on still-encoded output).
    assertNoOrphanSentinels(parsed.body);

    // Step 6: Decode the body (INVARIANT §5.1).
    const decodedBody = decode(parsed.body);

    return {
      rewritten: { body: decodedBody },
      keywords: parsed.keywords,
    };
  }

  // ---------------------------------------------------------------------------
  // M6 repair path: re-emit after compile failure
  // ---------------------------------------------------------------------------

  /**
   * repairLatex — ask the model to fix a LaTeX compile error.
   *
   * Structurally identical to the initial tailor call — encode before,
   * guard+decode after. The repair prompt carries the compile error log so the
   * model can target the fix.
   *
   * Privacy: the compile log is sent to the model (same trust boundary) but
   * NEVER logged or returned in the HTTP response.
   */
  async repairLatex(input: RepairInput): Promise<RepairOutput> {
    if (input.path === "span") {
      return this._repairSpanPath(input);
    }
    return this._repairBodyPath(input);
  }

  private async _repairSpanPath(input: RepairInput): Promise<RepairOutput> {
    const spans = input.originalSpans ?? [];

    // Step 1: Encode each original span (INVARIANT §5.1).
    const encodedSpans: EncodedSpan[] = spans.map((s) => ({
      id: s.id,
      encodedText: encode(s.text),
    }));

    // Step 2: Encode the failed LaTeX for the prompt.
    const encodedFailedLatex = encode(input.failedLatex);

    // Step 3: Build the repair prompt.
    const prompt = buildRepairPrompt({
      compileLog: input.compileLog,
      previousLatex: encodedFailedLatex,
      path: "span",
      encodedSpans,
      spanIds: encodedSpans.map((s) => s.id),
    });

    // Step 4: Call the model.
    const rawOutput = await this._callModel(prompt);

    // Step 5: Parse the model output (INVARIANT §5.2).
    const expectedIds = encodedSpans.map((s) => s.id);
    const parsed = parseSpans(rawOutput, expectedIds);

    // Step 6: Guard before decode (INVARIANT — orphaned-sentinel check).
    for (const [, encodedText] of Object.entries(parsed.rewritten)) {
      assertNoOrphanSentinels(encodedText);
    }

    // Step 7: Decode (INVARIANT §5.1).
    const rewritten: Record<string, string> = {};
    for (const [id, encodedText] of Object.entries(parsed.rewritten)) {
      rewritten[id] = decode(encodedText);
    }
    return { rewritten, keywords: parsed.keywords };
  }

  private async _repairBodyPath(input: RepairInput): Promise<RepairOutput> {
    // Step 1: Encode the failed LaTeX (INVARIANT §5.1).
    const encodedFailedLatex = encode(input.failedLatex);

    // Step 2: Build the repair prompt.
    const prompt = buildRepairPrompt({
      compileLog: input.compileLog,
      previousLatex: encodedFailedLatex,
      path: "body",
      jobDescription: input.jobDescription,
    });

    // Step 3: Call the model.
    const rawOutput = await this._callModel(prompt);

    // Step 4: Parse (INVARIANT §5.2).
    const parsed = parseLatex(rawOutput);

    // Step 5: Guard before decode.
    assertNoOrphanSentinels(parsed.body);

    // Step 6: Decode (INVARIANT §5.1).
    const decodedBody = decode(parsed.body);

    return {
      rewritten: { body: decodedBody },
      keywords: parsed.keywords,
    };
  }

  // ---------------------------------------------------------------------------
  // Overfull shortening path (one-shot, best-effort)
  // ---------------------------------------------------------------------------

  /**
   * shortenOverfull — ask the model to shorten over-long rewrites after a
   * successful compile that produced material Overfull \hbox warnings.
   *
   * Structurally identical to the initial tailor call — encode before,
   * guard+decode after. The shortening prompt frames the severity (count + pt)
   * for the model without ever embedding the raw compile log.
   *
   * Privacy: the raw compile log is NEVER passed here. Only the parsed numeric
   * summary (overfullCount + overfullMaxPt) is forwarded to the prompt builder.
   */
  async shortenOverfull(input: ShortenInput): Promise<ShortenOutput> {
    if (input.path === "span") {
      return this._shortenSpanPath(input);
    }
    return this._shortenBodyPath(input);
  }

  private async _shortenSpanPath(input: ShortenInput): Promise<ShortenOutput> {
    const spans = input.originalSpans ?? [];

    // Step 1: Encode each original span (INVARIANT §5.1).
    const encodedSpans: EncodedSpan[] = spans.map((s) => ({
      id: s.id,
      encodedText: encode(s.text),
    }));

    // Step 2: Build the shortening prompt.
    const prompt = buildShorteningPrompt({
      overfullCount: input.overfullCount,
      overfullMaxPt: input.overfullMaxPt,
      path: "span",
      encodedSpans,
      spanIds: encodedSpans.map((s) => s.id),
    });

    // Step 3: Call the model.
    const rawOutput = await this._callModel(prompt);

    // Step 4: Parse the model output (INVARIANT §5.2).
    const expectedIds = encodedSpans.map((s) => s.id);
    const parsed = parseSpans(rawOutput, expectedIds);

    // Step 5: Guard before decode (INVARIANT — orphaned-sentinel check).
    for (const [, encodedText] of Object.entries(parsed.rewritten)) {
      assertNoOrphanSentinels(encodedText);
    }

    // Step 6: Decode (INVARIANT §5.1).
    const rewritten: Record<string, string> = {};
    for (const [id, encodedText] of Object.entries(parsed.rewritten)) {
      rewritten[id] = decode(encodedText);
    }
    return { rewritten, keywords: parsed.keywords };
  }

  private async _shortenBodyPath(input: ShortenInput): Promise<ShortenOutput> {
    // Step 1: Build the shortening prompt (no body encoding needed — the prompt
    // does not embed the full body for the shortening pass; it uses the original
    // spans / JD for context only).
    const prompt = buildShorteningPrompt({
      overfullCount: input.overfullCount,
      overfullMaxPt: input.overfullMaxPt,
      path: "body",
      jobDescription: input.jobDescription,
    });

    // Step 2: Call the model.
    const rawOutput = await this._callModel(prompt);

    // Step 3: Parse (INVARIANT §5.2).
    const parsed = parseLatex(rawOutput);

    // Step 4: Guard before decode.
    assertNoOrphanSentinels(parsed.body);

    // Step 5: Decode (INVARIANT §5.1).
    const decodedBody = decode(parsed.body);

    return {
      rewritten: { body: decodedBody },
      keywords: parsed.keywords,
    };
  }

  // ---------------------------------------------------------------------------
  // Model call
  // ---------------------------------------------------------------------------

  /**
   * _callModel — send a prompt to Gemini and return the raw text output.
   *
   * Uses low temperature (GEMINI_TEMPERATURE) for faithfulness.
   * Propagates SDK errors to the caller (which implements the retry loop).
   */
  private async _callModel(prompt: string): Promise<string> {
    const model = this.client.getGenerativeModel({
      model: GEMINI_MODEL_ID,
      generationConfig: {
        temperature: GEMINI_TEMPERATURE,
        // candidateCount defaults to 1 — we only need one candidate.
      },
    });

    const result = await model.generateContent(prompt);
    return result.response.text();
  }
}
