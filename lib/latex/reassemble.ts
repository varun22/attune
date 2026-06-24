/**
 * lib/latex/reassemble.ts — M3: Splice rewritten spans back into the original
 * LaTeX source at their recorded character positions.
 *
 * ## Algorithm
 *
 * Given the original source string, the spans produced by extractSpans(), and
 * a map of { spanId → newText }, this function:
 *
 *  1. Sorts the spans by `start` offset (they should already be sorted, but we
 *     sort defensively to guarantee correctness regardless of input order).
 *  2. Iterates through the spans in order, copying the original source verbatim
 *     between spans (the "gaps") and substituting `newText` in place of each
 *     span's original text.
 *  3. Returns the reconstructed string.
 *
 * Critically, edits are applied against ORIGINAL positions — we never re-scan
 * a partially mutated string. This ensures that substituting a span with
 * different-length text does not shift the offsets of later spans.
 *
 * ## Round-trip identity guarantee
 *
 * If every span id maps to its own `span.text` (i.e. rewriteMap contains the
 * original text for every span), reassemble MUST return the original source
 * byte-for-byte. This is enforced by:
 *  - Using exact `start`/`end` offsets from the span objects.
 *  - Never transforming gap text.
 *  - Substituting newText verbatim (no escaping or post-processing).
 *
 * Spans whose ids are absent from `rewriteMap` are left unchanged (original
 * text is used). This is the safe default — partial rewrites are valid.
 *
 * Pure function — no I/O, no side effects.
 */

import type { ExtractedSpan } from "@/lib/types";

/**
 * reassemble — splice new text into the original LaTeX source.
 *
 * @param source      The original LaTeX source string (unmodified).
 * @param spans       The spans returned by extractSpans() for this source.
 * @param rewriteMap  Map of span id → replacement text. Spans absent from the
 *                    map are copied verbatim from the original source.
 * @returns           The rebuilt LaTeX source string.
 *
 * @throws {RangeError} If any span has start > end, or if spans overlap after
 *                      sorting (which would indicate a bug in extractSpans).
 */
export function reassemble(
  source: string,
  spans: ExtractedSpan[],
  rewriteMap: Record<string, string>
): string {
  if (spans.length === 0) {
    // Nothing to rewrite — return original verbatim.
    return source;
  }

  // Sort by start offset (defensive; extractSpans already sorts, but callers
  // might pass spans in any order).
  const sorted = [...spans].sort((a, b) => a.start - b.start);

  // Validate: no overlapping spans.
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    if (curr.start < prev.end) {
      throw new RangeError(
        `Spans ${prev.id} [${prev.start},${prev.end}) and ${curr.id} [${curr.start},${curr.end}) overlap — extractSpans produced invalid output`
      );
    }
  }

  const parts: string[] = [];
  let cursor = 0;

  for (const span of sorted) {
    if (span.start < cursor) {
      // Should not happen after overlap check, but guard anyway.
      throw new RangeError(
        `Span ${span.id} starts at ${span.start} which is before current cursor ${cursor}`
      );
    }

    // Copy the gap between the previous span (or start) and this span verbatim.
    if (span.start > cursor) {
      parts.push(source.slice(cursor, span.start));
    }

    // Substitute: use rewriteMap entry if present, otherwise original text.
    const replacement =
      Object.prototype.hasOwnProperty.call(rewriteMap, span.id)
        ? rewriteMap[span.id]
        : source.slice(span.start, span.end);

    parts.push(replacement);
    cursor = span.end;
  }

  // Copy any trailing source after the last span.
  if (cursor < source.length) {
    parts.push(source.slice(cursor));
  }

  return parts.join("");
}
